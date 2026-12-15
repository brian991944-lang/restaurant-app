'use server';

import prisma from '@/lib/prisma';
import { isAdminSession } from '@/lib/adminGuard';

// Etiquetas — what the label modal and the Etiquetas screen read. Every
// kitchen product that is not a raw purchase can get a label; how long it
// lasts in the fridge and in the freezer lives on the Ingredient row.

export interface LabelProduct {
    id: string;
    name: string;
    nameEs: string | null;
    category: string;
    fridgeDays: number | null;
    freezerDays: number | null;
}

const toProduct = (i: {
    id: string; name: string; nameEs: string | null;
    shelfLifeFridgeDays: number | null; shelfLifeFreezerDays: number | null;
    category: { name: string } | null;
}): LabelProduct => ({
    id: i.id,
    name: i.name,
    nameEs: i.nameEs,
    category: i.category?.name ?? '',
    fridgeDays: i.shelfLifeFridgeDays,
    freezerDays: i.shelfLifeFreezerDays,
});

const SELECT = {
    id: true, name: true, nameEs: true,
    shelfLifeFridgeDays: true, shelfLifeFreezerDays: true,
    category: { select: { name: true } },
} as const;

export async function getLabelProducts(): Promise<{ success: boolean; products: LabelProduct[] }> {
    try {
        const rows = await prisma.ingredient.findMany({
            where: { isActive: true, isSalonItem: false, type: { not: 'RAW' } },
            select: SELECT,
            orderBy: { name: 'asc' },
        });
        return { success: true, products: rows.map(toProduct) };
    } catch (e) {
        console.error('getLabelProducts failed', e);
        return { success: false, products: [] };
    }
}

export async function getLabelProduct(ingredientId: string): Promise<{ success: boolean; product: LabelProduct | null }> {
    try {
        const row = await prisma.ingredient.findUnique({ where: { id: ingredientId }, select: SELECT });
        return { success: !!row, product: row ? toProduct(row) : null };
    } catch (e) {
        console.error('getLabelProduct failed', e);
        return { success: false, product: null };
    }
}

const cleanDays = (v: number | null): number | null => {
    if (v === null || !Number.isFinite(v)) return null;
    const n = Math.round(v);
    return n >= 1 && n <= 730 ? n : null;
};

/** Admin only. Null clears the value, which puts the product back on the default. */
export async function updateShelfLife(
    ingredientId: string,
    fridgeDays: number | null,
    freezerDays: number | null,
): Promise<{ success: boolean; code?: 'NOT_ADMIN' | 'FAILED'; product?: LabelProduct }> {
    if (!(await isAdminSession())) return { success: false, code: 'NOT_ADMIN' };
    try {
        const row = await prisma.ingredient.update({
            where: { id: ingredientId },
            data: { shelfLifeFridgeDays: cleanDays(fridgeDays), shelfLifeFreezerDays: cleanDays(freezerDays) },
            select: SELECT,
        });
        return { success: true, product: toProduct(row) };
    } catch (e) {
        console.error('updateShelfLife failed', e);
        return { success: false, code: 'FAILED' };
    }
}

const NY_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * Thaw label: the day the thawed portions were made, for "Fecha en que se hizo".
 * Frozen stock is one number with no batches, so the batches are the completed
 * prep tasks that put portions on the same product (siblings of the Descongelar
 * task: same parent, not a thaw, not subtractFromInventory). The freezer is
 * taken as first in, first out: what is still frozen is the newest batches, and
 * what was just thawed sits right behind it. The date returned is the batch of
 * the oldest thawed portion (with no thawed amount: the oldest still frozen).
 * When the recorded batches don't reach that far back, nothing is returned and
 * the cook types the date, rather than the app guessing.
 */
export async function getThawMadeDate(thawTaskId: string, thawedQty?: number): Promise<{ date: string | null }> {
    try {
        const task = await prisma.ingredient.findUnique({ where: { id: thawTaskId }, select: { parentId: true } });
        if (!task?.parentId) return { date: null };
        const inv = await prisma.inventory.findUnique({ where: { ingredientId: task.parentId }, select: { frozenQty: true } });
        const frozen = Math.max(0, inv?.frozenQty ?? 0);
        const thawed = thawedQty && Number.isFinite(thawedQty) && thawedQty > 0 ? thawedQty : 0;
        // Position (counted from the newest portion) of the portion whose date we want.
        const target = frozen + thawed;
        if (target <= 0) return { date: null };

        const makers = await prisma.ingredient.findMany({
            where: { parentId: task.parentId, id: { not: thawTaskId }, subtractFromInventory: false },
            select: { id: true, name: true, category: { select: { name: true } } },
        });
        const makerIds = makers
            .filter(m => !(m.name || '').toLowerCase().includes('descongelar')
                && !(m.category?.name || '').toLowerCase().includes('descongelar'))
            .map(m => m.id);
        if (makerIds.length === 0) return { date: null };

        const batches = await prisma.prepAssignment.findMany({
            where: { ingredientId: { in: makerIds }, completed: true, completedAt: { not: null, lte: new Date() }, portionsActual: { gt: 0 } },
            select: { completedAt: true, portionsActual: true },
            orderBy: { completedAt: 'desc' },
            take: 200,
        });
        let covered = 0;
        for (const b of batches) {
            covered += b.portionsActual ?? 0;
            // A tiny tolerance so 30 + 2.0000001 style sums still land on the right batch.
            if (covered + 1e-6 >= target) return { date: NY_DAY.format(b.completedAt!) };
        }
        return { date: null };
    } catch (e) {
        console.error('getThawMadeDate failed', e);
        return { date: null };
    }
}
