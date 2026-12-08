'use server';

import prisma from '@/lib/prisma';
import { unstable_noStore as noStore } from 'next/cache';
import { getBusinessDate, getNextBusinessDate, getScheduleWindowUtc } from '@/lib/businessDay';
import { completePrepTask, undoPrepTask } from '@/app/actions/prepSchedule';
import { assignNightShiftTasks } from '@/app/actions/nightShift';
import { isDeepCleanCategory } from '@/lib/deepClean';

// Limpieza Profunda: TASK items in the "Limpieza Profunda" category. They are
// assigned and completed like any prep task, but completing one asks for photo
// proof (after required, before optional), prints no label and never touches
// inventory. Photos are uploaded from the tablet to the restaurant-assets bucket;
// only their URLs come here.

export interface DeepCleanPhotoUrls {
    beforeUrl?: string | null;
    beforeThumbUrl?: string | null;
    afterUrl: string;
    afterThumbUrl?: string | null;
}

export interface DeepCleanHistoryEntry {
    assignmentId: string;
    ingredientId: string;
    taskName: string;
    completedAt: string | null;
    cookNames: string[];
    beforeUrl: string | null;
    beforeThumbUrl: string | null;
    afterUrl: string | null;
    afterThumbUrl: string | null;
}

export interface DeepCleanDayAssignment {
    assignmentId: string;
    completed: boolean;
    /** Assigned cook; null = any cook. */
    cookName: string | null;
}

export interface DeepCleanOverview {
    tasks: Array<{
        ingredientId: string;
        name: string;
        /** Today's assignment, if it was assigned for today. */
        todayAssignmentId: string | null;
        todayDone: boolean;
        today: DeepCleanDayAssignment | null;
        tomorrow: DeepCleanDayAssignment | null;
        last: DeepCleanHistoryEntry | null;
    }>;
    history: DeepCleanHistoryEntry[];
    /** false until the PrepTaskPhoto table exists in the database. */
    photosReady: boolean;
}

const ok = (v: string | null | undefined) => typeof v === 'string' && /^https:\/\//.test(v);

async function deepCleanTasks() {
    const tasks = await prisma.ingredient.findMany({
        where: { type: 'TASK', isActive: true },
        select: { id: true, name: true, nameEs: true, category: { select: { name: true, nameEs: true } } },
        orderBy: { name: 'asc' },
    });
    return tasks.filter(t => isDeepCleanCategory(t.category?.nameEs) || isDeepCleanCategory(t.category?.name));
}

/** Completes a Limpieza Profunda task with its photos. No label, no inventory. */
export async function completeDeepCleanTask(
    ingredientId: string,
    userIds: string[],
    photos: DeepCleanPhotoUrls,
    assignmentId?: string,
) {
    try {
        if (!userIds?.length) return { success: false, error: 'NO_COOKS' };
        if (!ok(photos?.afterUrl)) return { success: false, error: 'NO_AFTER_PHOTO' };

        const task = await prisma.ingredient.findUnique({
            where: { id: ingredientId },
            select: { id: true, category: { select: { name: true, nameEs: true } } },
        });
        if (!task || !(isDeepCleanCategory(task.category?.nameEs) || isDeepCleanCategory(task.category?.name))) {
            return { success: false, error: 'NOT_DEEP_CLEAN' };
        }

        // The photo table must exist before anything is marked done.
        try {
            await prisma.prepTaskPhoto.findFirst({ select: { id: true } });
        } catch {
            return { success: false, error: 'PHOTOS_NOT_READY' };
        }

        // Reuse today's open assignment when the task was put on today's list.
        let targetId = assignmentId;
        if (!targetId) {
            const { start, end } = getScheduleWindowUtc(getBusinessDate(new Date()));
            const open = await prisma.prepAssignment.findFirst({
                where: { ingredientId, completed: false, schedule: { date: { gte: start, lte: end } } },
                select: { id: true },
            });
            targetId = open?.id;
        }

        const before = new Date();
        const res = await completePrepTask(ingredientId, 1, userIds, targetId, 'Limpieza profunda (con fotos)');
        if (!res.success) return res;

        if (!targetId) {
            const created = await prisma.prepAssignment.findFirst({
                where: { ingredientId, completed: true, completedAt: { gte: before } },
                orderBy: { completedAt: 'desc' },
                select: { id: true },
            });
            targetId = created?.id;
        }
        if (!targetId) return { success: false, error: 'NO_ASSIGNMENT' };

        const data = {
            ingredientId,
            beforeUrl: ok(photos.beforeUrl) ? photos.beforeUrl! : null,
            beforeThumbUrl: ok(photos.beforeThumbUrl) ? photos.beforeThumbUrl! : null,
            afterUrl: photos.afterUrl,
            afterThumbUrl: ok(photos.afterThumbUrl) ? photos.afterThumbUrl! : null,
        };
        await prisma.prepTaskPhoto.upsert({
            where: { assignmentId: targetId },
            create: { assignmentId: targetId, ...data },
            update: data,
        });
        return { success: true, assignmentId: targetId };
    } catch (error) {
        console.error('Failed to complete deep clean task:', error);
        return { success: false, error: 'Database error' };
    }
}

/** Reopens a Limpieza Profunda task and drops its photo record. */
export async function undoDeepCleanTask(ingredientId: string, assignmentId: string) {
    try {
        const res = await undoPrepTask(ingredientId, 1, assignmentId);
        if (!res.success) return res;
        await prisma.prepTaskPhoto.deleteMany({ where: { assignmentId } }).catch(() => undefined);
        return { success: true };
    } catch (error) {
        console.error('Failed to undo deep clean task:', error);
        return { success: false, error: 'Database error' };
    }
}

/** Photos for a set of assignments (today's list). Empty if the table is not there yet. */
export async function getDeepCleanPhotos(assignmentIds: string[]) {
    noStore();
    if (assignmentIds.length === 0) return {} as Record<string, DeepCleanPhotoUrls>;
    try {
        const rows = await prisma.prepTaskPhoto.findMany({ where: { assignmentId: { in: assignmentIds } } });
        const out: Record<string, DeepCleanPhotoUrls> = {};
        for (const r of rows) out[r.assignmentId] = r;
        return out;
    } catch {
        return {} as Record<string, DeepCleanPhotoUrls>;
    }
}

/** The Limpieza Profunda tab: every task with its last cleaning, and recent history with photos. */
export async function getDeepCleanOverview(): Promise<DeepCleanOverview> {
    noStore();
    try {
        const tasks = await deepCleanTasks();
        const ids = tasks.map(t => t.id);
        const { start, end } = getScheduleWindowUtc(getBusinessDate(new Date()));
        const { start: tStart, end: tEnd } = getScheduleWindowUtc(getNextBusinessDate());

        const [completed, today, tomorrow] = await Promise.all([
            prisma.prepAssignment.findMany({
                where: { ingredientId: { in: ids }, completed: true, completedAt: { not: null } },
                orderBy: { completedAt: 'desc' },
                take: 60,
                select: {
                    id: true, ingredientId: true, completedAt: true,
                    completedByCooks: { select: { user: { select: { name: true } } } },
                    user: { select: { name: true } },
                },
            }),
            prisma.prepAssignment.findMany({
                where: { ingredientId: { in: ids }, schedule: { date: { gte: start, lte: end } } },
                select: { id: true, ingredientId: true, completed: true, user: { select: { name: true } } },
            }),
            prisma.prepAssignment.findMany({
                where: { ingredientId: { in: ids }, schedule: { date: { gte: tStart, lte: tEnd } } },
                select: { id: true, ingredientId: true, completed: true, user: { select: { name: true } } },
            }),
        ]);
        const dayView = (rows: typeof today, id: string): DeepCleanDayAssignment | null => {
            const mine = rows.filter(r => r.ingredientId === id);
            const pick = mine.find(r => r.completed) ?? mine[0];
            if (!pick) return null;
            const cook = pick.user?.name && pick.user.name !== 'Any Cook' ? pick.user.name : null;
            return { assignmentId: pick.id, completed: pick.completed, cookName: cook };
        };

        let photosReady = true;
        const photoByAssignment = new Map<string, Awaited<ReturnType<typeof prisma.prepTaskPhoto.findMany>>[number]>();
        try {
            const photos = await prisma.prepTaskPhoto.findMany({ where: { assignmentId: { in: completed.map(c => c.id) } } });
            for (const p of photos) photoByAssignment.set(p.assignmentId, p);
        } catch {
            photosReady = false;
        }

        const nameById = new Map(tasks.map(t => [t.id, t.nameEs || t.name]));
        const history: DeepCleanHistoryEntry[] = completed.map(a => {
            const p = photoByAssignment.get(a.id);
            const cooks = a.completedByCooks.map(c => c.user?.name).filter((n): n is string => !!n);
            return {
                assignmentId: a.id,
                ingredientId: a.ingredientId,
                taskName: nameById.get(a.ingredientId) ?? '',
                completedAt: a.completedAt ? a.completedAt.toISOString() : null,
                cookNames: cooks.length ? cooks : (a.user?.name && a.user.name !== 'Any Cook' ? [a.user.name] : []),
                beforeUrl: p?.beforeUrl ?? null,
                beforeThumbUrl: p?.beforeThumbUrl ?? null,
                afterUrl: p?.afterUrl ?? null,
                afterThumbUrl: p?.afterThumbUrl ?? null,
            };
        });

        return {
            tasks: tasks.map(t => {
                const todays = today.filter(a => a.ingredientId === t.id);
                return {
                    ingredientId: t.id,
                    name: t.nameEs || t.name,
                    todayAssignmentId: todays.find(a => !a.completed)?.id ?? todays[0]?.id ?? null,
                    todayDone: todays.some(a => a.completed),
                    today: dayView(today, t.id),
                    tomorrow: dayView(tomorrow, t.id),
                    last: history.find(h => h.ingredientId === t.id) ?? null,
                };
            }),
            history,
            photosReady,
        };
    } catch (error) {
        console.error('Failed to load deep clean overview:', error);
        return { tasks: [], history: [], photosReady: false };
    }
}

/** Assigns one Limpieza Profunda task for today or tomorrow (optionally to one cook). */
export async function assignDeepCleanTask(ingredientId: string, day: 'hoy' | 'manana', userId?: string) {
    const date = day === 'hoy' ? getBusinessDate(new Date()) : getNextBusinessDate();
    return assignNightShiftTasks([{ ingredientId, qty: 0, userId: userId || undefined, urgent: false }], date);
}

/** Takes an open (not completed) Limpieza Profunda assignment off its day. */
export async function removeDeepCleanAssignment(assignmentId: string) {
    try {
        const a = await prisma.prepAssignment.findUnique({
            where: { id: assignmentId },
            select: { completed: true, ingredient: { select: { category: { select: { name: true, nameEs: true } } } }, _count: { select: { completedByCooks: true } } },
        });
        if (!a) return { success: true };
        const deep = isDeepCleanCategory(a.ingredient.category?.nameEs) || isDeepCleanCategory(a.ingredient.category?.name);
        if (!deep || a.completed || a._count.completedByCooks > 0) return { success: false, error: 'NOT_REMOVABLE' };
        await prisma.prepAssignment.delete({ where: { id: assignmentId } });
        return { success: true };
    } catch (error) {
        console.error('Failed to remove deep clean assignment:', error);
        return { success: false, error: 'Database error' };
    }
}
