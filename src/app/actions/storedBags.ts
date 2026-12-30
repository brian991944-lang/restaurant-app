'use server';

import prisma from '@/lib/prisma';
import { unstable_noStore as noStore } from 'next/cache';
import { getBusinessDate, getScheduleAnchorUtc, getScheduleWindowUtc } from '@/lib/businessDay';

// Guardar sobras: leftovers (corazón de cebolla, sobras de tomate…) kept in
// bags, each bag with its own weight. Every save adds bags; a bag leaves the
// list only when a cook marks it used or thrown out. The day's PrepAssignment
// keeps the grams and the cooks, so it shows in Completados like any task.

// A save whose answer never reached the tablet can be sent again; inside this window it counts once.
const RETRY_WINDOW_MS = 3 * 60 * 1000;

export type BagLocation = 'FRIDGE' | 'FREEZER';

export interface StoredBagRow {
    id: string;
    weightG: number;
    location: BagLocation;
    storedAt: string; // ISO
    storedByName: string | null;
    storedToday: boolean;
}

export interface BagStorageTask {
    ingredientId: string;
    name: string;
    fridgeDays: number | null;
    freezerDays: number | null;
    lastLocation: BagLocation;
    bags: StoredBagRow[];
}

type Fail = { success: false; code: 'NO_COOKS' | 'NO_BAGS' | 'BAD_WEIGHT' | 'TOO_MANY' | 'NOT_FOUND' | 'NOT_TODAY' | 'FAILED' };

const MAX_BAGS_PER_SAVE = 30;
const MAX_BAG_G = 50000;

const asLocation = (v: unknown): BagLocation => (v === 'FREEZER' ? 'FREEZER' : 'FRIDGE');

/** The storage tasks and the bags each one has stored right now, oldest first. */
export async function getBagStorage(): Promise<BagStorageTask[]> {
    noStore();
    try {
        const { start } = getScheduleWindowUtc(getBusinessDate(new Date()));
        const items = await prisma.ingredient.findMany({
            where: { storesBags: true, isActive: true },
            select: {
                id: true, name: true, nameEs: true, shelfLifeFridgeDays: true, shelfLifeFreezerDays: true,
                storedBags: { where: { status: 'STORED' }, orderBy: { storedAt: 'asc' } },
            },
            orderBy: { name: 'asc' },
        });
        const last = await prisma.storedBag.findMany({
            where: { ingredientId: { in: items.map(i => i.id) } },
            orderBy: { storedAt: 'desc' },
            distinct: ['ingredientId'],
            select: { ingredientId: true, location: true },
        });
        const lastBy = new Map(last.map(l => [l.ingredientId, asLocation(l.location)]));
        return items.map(i => ({
            ingredientId: i.id,
            name: i.nameEs || i.name,
            fridgeDays: i.shelfLifeFridgeDays,
            freezerDays: i.shelfLifeFreezerDays,
            lastLocation: lastBy.get(i.id) ?? 'FRIDGE',
            bags: i.storedBags.map(b => ({
                id: b.id,
                weightG: b.weightG,
                location: asLocation(b.location),
                storedAt: b.storedAt.toISOString(),
                storedByName: b.storedByName,
                storedToday: b.storedAt >= start,
            })),
        }));
    } catch (e) {
        console.error('getBagStorage failed:', e instanceof Error ? e.message : e);
        return [];
    }
}

/**
 * Store one or more bags, each with its own weight in grams. Adds to what is
 * already stored and to today's task (grams and cooks), never replaces them.
 */
export async function storeBags(input: { ingredientId: string; weightsG: number[]; location: string; userIds: string[] }):
    Promise<{ success: true; bags: StoredBagRow[]; cookNames: string } | Fail> {
    const userIds = Array.isArray(input?.userIds) ? input.userIds.filter(id => typeof id === 'string' && id) : [];
    if (userIds.length === 0) return { success: false, code: 'NO_COOKS' };
    const weights = Array.isArray(input?.weightsG) ? input.weightsG.map(Number) : [];
    if (weights.length === 0) return { success: false, code: 'NO_BAGS' };
    if (weights.length > MAX_BAGS_PER_SAVE) return { success: false, code: 'TOO_MANY' };
    if (weights.some(w => !Number.isFinite(w) || w <= 0 || w > MAX_BAG_G)) return { success: false, code: 'BAD_WEIGHT' };
    const location = asLocation(input?.location);

    try {
        const item = await prisma.ingredient.findFirst({ where: { id: input.ingredientId, storesBags: true }, select: { id: true } });
        if (!item) return { success: false, code: 'NOT_FOUND' };

        const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
        if (users.length === 0) return { success: false, code: 'NO_COOKS' };
        const cookNames = users.map(u => u.name).filter(Boolean).join(', ');
        const totalG = Math.round(weights.reduce((s, w) => s + w, 0) * 10) / 10;

        const now = new Date();
        const businessDate = getBusinessDate(now);
        const { start, end } = getScheduleWindowUtc(businessDate);

        // The cook pressed Guardar again after a save whose answer was lost: the same
        // bags were stored moments ago, in one save. Hand those back instead of doubling them.
        const roundG = (w: number) => Math.round(w * 10) / 10;
        const recent = await prisma.storedBag.findMany({
            where: { ingredientId: item.id, location, storedAt: { gte: new Date(now.getTime() - RETRY_WINDOW_MS) } },
            orderBy: { storedAt: 'desc' },
        });
        if (recent.length > 0) {
            const lastSave = recent.filter(b => b.storedAt.getTime() === recent[0].storedAt.getTime());
            const key = (ws: number[]) => ws.map(roundG).sort((a, b) => a - b).join('|');
            if (key(lastSave.map(b => b.weightG)) === key(weights)) {
                return {
                    success: true,
                    cookNames,
                    bags: lastSave.map(b => ({
                        id: b.id, weightG: b.weightG, location: asLocation(b.location), storedAt: b.storedAt.toISOString(),
                        storedByName: b.storedByName, storedToday: true,
                    })),
                };
            }
        }

        // One transaction: a save cut off halfway leaves nothing behind.
        const created = await prisma.$transaction(async tx => {
        // Today's task row for this item: add the grams to it, or open one.
        let assignment = await tx.prepAssignment.findFirst({
            where: { ingredientId: item.id, schedule: { date: { gte: start, lte: end } } },
            orderBy: { completedAt: 'desc' },
        });
        if (assignment) {
            assignment = await tx.prepAssignment.update({
                where: { id: assignment.id },
                data: { portionsActual: (assignment.portionsActual ?? 0) + totalG, completed: true, completedAt: now },
            });
        } else {
            let schedule = await tx.schedule.findFirst({ where: { date: { gte: start, lte: end } } });
            if (!schedule) {
                schedule = await tx.schedule.create({
                    data: { date: getScheduleAnchorUtc(businessDate), createdBy: 'System (Guardar sobras)', assignedTo: 'MorningCrew' },
                });
            }
            const anyCook = await tx.user.findFirst({ where: { email: 'anycook@system.local' }, select: { id: true } });
            assignment = await tx.prepAssignment.create({
                data: {
                    scheduleId: schedule.id,
                    userId: anyCook?.id ?? users[0].id,
                    ingredientId: item.id,
                    portionsAssigned: 0,
                    portionsActual: totalG,
                    completed: true,
                    completedAt: now,
                },
            });
        }
        await tx.prepAssignmentCompletedBy.createMany({
            data: users.map(u => ({ assignmentId: assignment!.id, userId: u.id })),
            skipDuplicates: true,
        });

        return tx.storedBag.createManyAndReturn({
            data: weights.map(w => ({
                ingredientId: item.id, weightG: roundG(w), location,
                assignmentId: assignment!.id, storedByName: cookNames || null, storedAt: now,
            })),
        });
        });

        return {
            success: true,
            cookNames,
            bags: created.map(b => ({
                id: b.id, weightG: b.weightG, location: asLocation(b.location), storedAt: b.storedAt.toISOString(),
                storedByName: b.storedByName, storedToday: true,
            })),
        };
    } catch (e) {
        console.error('storeBags failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}

/** A cook used a bag, or threw it out. Only that bag changes. */
export async function closeStoredBag(bagId: string, status: 'USED' | 'DISCARDED', byName?: string): Promise<{ success: true } | Fail> {
    const next = status === 'DISCARDED' ? 'DISCARDED' : 'USED';
    try {
        const { count } = await prisma.storedBag.updateMany({
            where: { id: bagId, status: 'STORED' },
            data: { status: next, closedAt: new Date(), closedByName: byName?.trim().slice(0, 80) || null },
        });
        return count ? { success: true } : { success: false, code: 'NOT_FOUND' };
    } catch (e) {
        console.error('closeStoredBag failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}

/**
 * Logged by mistake: remove a bag stored today and take its grams off today's
 * task (the task row goes too once no bags are left on it).
 */
export async function deleteStoredBag(bagId: string): Promise<{ success: true } | Fail> {
    try {
        const bag = await prisma.storedBag.findUnique({ where: { id: bagId } });
        if (!bag || bag.status !== 'STORED') return { success: false, code: 'NOT_FOUND' };
        const { start } = getScheduleWindowUtc(getBusinessDate(new Date()));
        if (bag.storedAt < start) return { success: false, code: 'NOT_TODAY' };

        // One transaction: the bag and its grams on the task go together or not at all.
        await prisma.$transaction(async tx => {
            const { count } = await tx.storedBag.deleteMany({ where: { id: bag.id, status: 'STORED' } });
            if (count === 0 || !bag.assignmentId) return; // already removed by an earlier tap
            const left = await tx.storedBag.count({ where: { assignmentId: bag.assignmentId } });
            const assignment = await tx.prepAssignment.findUnique({ where: { id: bag.assignmentId } });
            if (assignment && left === 0 && assignment.portionsAssigned === 0) {
                await tx.prepAssignment.delete({ where: { id: assignment.id } }); // its cooks go with it (cascade)
            } else if (assignment) {
                const grams = Math.max(0, Math.round(((assignment.portionsActual ?? 0) - bag.weightG) * 10) / 10);
                await tx.prepAssignment.update({
                    where: { id: assignment.id },
                    data: left === 0 ? { portionsActual: null, completed: false, completedAt: null } : { portionsActual: grams },
                });
            }
        });
        return { success: true };
    } catch (e) {
        console.error('deleteStoredBag failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}
