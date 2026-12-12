'use server';

import prisma from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { isAdminSession } from '@/lib/adminGuard';
import { getBusinessDate, businessDateToUtcDate } from '@/lib/businessDay';

// Conteo físico (auditoría). A fridge or freezer is only a label: each counted
// ingredient has ONE home (Ingredient.auditEquipmentId) and the sheet lists the
// items under their home, in walking order. Cooks and admins can both count.
//
// Capture only: saving a count writes AuditCount / AuditCountLine and nothing
// else. It never touches Inventory or InventoryTransaction. The comparison
// against prep and sales (and resetting stock to the count) comes later.

type Fail = { success: false; error: string };
const fail = (error: string): Fail => ({ success: false, error });

const TIMINGS = ['ANTES_DE_ABRIR', 'AL_CIERRE'] as const;
export type AuditTiming = (typeof TIMINGS)[number];

export type AuditSheetItem = {
    id: string;
    name: string;
    nameEs: string | null;
    metric: string;
    parentName: string | null;
    parentNameEs: string | null;
    categoryName: string | null;
    categoryNameEs: string | null;
    lastQty: number | null;
    /** Live stock right now: Inventory.frozenQty + thawingQty (what Sales today shows). Can be negative. */
    stock: number;
    /** Item kept frozen and thawed in the fridge (Ingredient.trackFreezerStatus): the row shows both parts. */
    trackFreezer: boolean;
    frozen: number;
    fridge: number;
};

export type AuditSheetEquipment = {
    id: string;
    nameEs: string;
    nameEn: string;
    zone: string;
    isFreezer: boolean;
    items: AuditSheetItem[];
};

export type AuditSheet = {
    equipment: AuditSheetEquipment[];
    lastCount: { countedByName: string; timing: string; createdAt: string; lines: number } | null;
};

export async function getAuditSheet(): Promise<{ success: true; sheet: AuditSheet } | Fail> {
    try {
        const equipment = await prisma.auditEquipment.findMany({
            where: { isActive: true },
            orderBy: { sortOrder: 'asc' },
            select: {
                id: true, nameEs: true, nameEn: true, zone: true, isFreezer: true,
                ingredients: {
                    where: { isActive: true },
                    orderBy: { name: 'asc' },
                    select: {
                        id: true, name: true, nameEs: true, metric: true, trackFreezerStatus: true,
                        parent: { select: { name: true, nameEs: true } },
                        category: { select: { name: true, nameEs: true } },
                        inventory: { select: { frozenQty: true, thawingQty: true } },
                    },
                },
            },
        });

        const last = await prisma.auditCount.findFirst({
            orderBy: { createdAt: 'desc' },
            select: { countedByName: true, timing: true, createdAt: true, _count: { select: { lines: true } } },
        });

        // Each item's most recent counted quantity, whichever count it came from.
        const ids = equipment.flatMap(e => e.ingredients.map(i => i.id));
        const lastQty = new Map<string, number>();
        if (ids.length > 0) {
            const lines = await prisma.auditCountLine.findMany({
                where: { ingredientId: { in: ids } },
                orderBy: { count: { createdAt: 'desc' } },
                select: { ingredientId: true, qty: true },
                take: 5000,
            });
            for (const l of lines) if (!lastQty.has(l.ingredientId)) lastQty.set(l.ingredientId, l.qty);
        }

        return {
            success: true,
            sheet: {
                equipment: equipment.map(e => ({
                    id: e.id, nameEs: e.nameEs, nameEn: e.nameEn, zone: e.zone, isFreezer: e.isFreezer,
                    items: e.ingredients.map(i => ({
                        id: i.id, name: i.name, nameEs: i.nameEs, metric: i.metric,
                        parentName: i.parent?.name ?? null, parentNameEs: i.parent?.nameEs ?? null,
                        categoryName: i.category?.name ?? null, categoryNameEs: i.category?.nameEs ?? null,
                        lastQty: lastQty.get(i.id) ?? null,
                        stock: (i.inventory?.frozenQty ?? 0) + (i.inventory?.thawingQty ?? 0),
                        trackFreezer: i.trackFreezerStatus,
                        frozen: i.inventory?.frozenQty ?? 0,
                        fridge: i.inventory?.thawingQty ?? 0,
                    })),
                })),
                lastCount: last
                    ? { countedByName: last.countedByName, timing: last.timing, createdAt: last.createdAt.toISOString(), lines: last._count.lines }
                    : null,
            },
        };
    } catch (e: any) {
        console.error('Error loading audit sheet:', e);
        return fail(e.message);
    }
}

export async function saveAuditCount(input: {
    countedByName: string;
    timing: string;
    lines: { ingredientId: string; qty: number }[];
}): Promise<{ success: true; countId: string; saved: number } | Fail> {
    try {
        const countedByName = (input.countedByName ?? '').trim();
        if (!countedByName) return fail('Elige quién está contando.');
        if (!TIMINGS.includes(input.timing as AuditTiming)) return fail('Elige si es antes de abrir o al cierre.');

        // Blank is not zero: only rows the counter actually filled arrive here.
        const seen = new Set<string>();
        const lines = (input.lines ?? []).filter(l => {
            if (!l || typeof l.ingredientId !== 'string' || seen.has(l.ingredientId)) return false;
            if (!Number.isFinite(l.qty) || l.qty < 0) return false;
            seen.add(l.ingredientId);
            return true;
        });
        if (lines.length === 0) return fail('Escribe al menos un conteo.');

        const valid = await prisma.ingredient.findMany({
            where: { id: { in: lines.map(l => l.ingredientId) }, auditEquipmentId: { not: null } },
            select: { id: true },
        });
        const validIds = new Set(valid.map(v => v.id));
        const clean = lines.filter(l => validIds.has(l.ingredientId));
        if (clean.length === 0) return fail('Ninguno de esos artículos está en la lista de conteo.');

        const count = await prisma.auditCount.create({
            data: {
                countedByName,
                timing: input.timing,
                businessDate: businessDateToUtcDate(getBusinessDate()),
                lines: { create: clean.map(l => ({ ingredientId: l.ingredientId, qty: l.qty })) },
            },
            select: { id: true },
        });

        revalidatePath('/[locale]/inventory', 'page');
        return { success: true, countId: count.id, saved: clean.length };
    } catch (e: any) {
        console.error('Error saving audit count:', e);
        return fail(e.message);
    }
}

/** Admin: ingredients that are not on the count sheet yet, for the "add" picker. */
export async function getAuditUnassigned(): Promise<{ success: true; options: { id: string; name: string; nameEs: string | null }[] } | Fail> {
    try {
        if (!(await isAdminSession())) return fail('Solo administración.');
        const options = await prisma.ingredient.findMany({
            where: { isActive: true, auditEquipmentId: null },
            orderBy: { name: 'asc' },
            select: { id: true, name: true, nameEs: true },
        });
        return { success: true, options };
    } catch (e: any) {
        console.error('Error loading unassigned ingredients:', e);
        return fail(e.message);
    }
}

/** Admin: set (or clear, with null) the one place an ingredient is counted under. */
export async function setAuditEquipment(ingredientId: string, equipmentId: string | null): Promise<{ success: true } | Fail> {
    try {
        if (!(await isAdminSession())) return fail('Solo administración.');
        if (equipmentId) {
            const eq = await prisma.auditEquipment.findUnique({ where: { id: equipmentId }, select: { id: true } });
            if (!eq) return fail('Ese equipo no existe.');
        }
        await prisma.ingredient.update({ where: { id: ingredientId }, data: { auditEquipmentId: equipmentId } });
        revalidatePath('/[locale]/inventory', 'page');
        return { success: true };
    } catch (e: any) {
        console.error('Error setting audit equipment:', e);
        return fail(e.message);
    }
}
