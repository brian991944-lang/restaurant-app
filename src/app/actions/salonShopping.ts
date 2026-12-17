'use server';

import prisma from '@/lib/prisma';
import { isShoppingSection, SHOPPING_SECTIONS, type ShoppingItem } from '@/lib/salon/shopping';

type Result = { success: true } | { success: false; code: 'BAD_NAME' | 'BAD_QTY' | 'NOT_FOUND' | 'FAILED' };

const cleanName = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
const cleanQty = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

/** The whole list, by section, then the order it was added in. Open to staff. */
export async function getShoppingList(): Promise<ShoppingItem[]> {
    const rows = await prisma.salonShoppingItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    const rank = (section: string) => {
        const i = SHOPPING_SECTIONS.indexOf(isShoppingSection(section) ? section : 'other');
        return i;
    };
    return rows
        .map(r => ({
            id: r.id,
            name: r.name,
            section: isShoppingSection(r.section) ? r.section : 'other' as const,
            qty: r.qty,
            checked: r.checked,
            sortOrder: r.sortOrder,
            ingredientId: r.ingredientId
        }))
        .sort((a, b) => rank(a.section) - rank(b.section) || a.sortOrder - b.sortOrder);
}

export async function addShoppingItem(input: { name: string; section: string; qty?: string }): Promise<Result> {
    const name = cleanName(input?.name);
    if (!name || name.length > 80) return { success: false, code: 'BAD_NAME' };
    const qty = cleanQty(input?.qty);
    if (qty.length > 40) return { success: false, code: 'BAD_QTY' };
    const section = isShoppingSection(input?.section ?? '') ? input.section : 'other';
    try {
        const last = await prisma.salonShoppingItem.aggregate({ _max: { sortOrder: true } });
        await prisma.salonShoppingItem.create({
            data: { name, section, qty: qty || null, sortOrder: (last._max.sortOrder ?? 0) + 1 }
        });
        return { success: true };
    } catch (e) {
        console.error('addShoppingItem failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}

/** Tick or untick an item, or change how many to buy. Fields left out stay as they are. */
export async function updateShoppingItem(id: string, data: { checked?: boolean; qty?: string }): Promise<Result> {
    const patch: { checked?: boolean; qty?: string | null } = {};
    if (typeof data?.checked === 'boolean') patch.checked = data.checked;
    if (data?.qty !== undefined) {
        const qty = cleanQty(data.qty);
        if (qty.length > 40) return { success: false, code: 'BAD_QTY' };
        patch.qty = qty || null;
    }
    try {
        const { count } = await prisma.salonShoppingItem.updateMany({ where: { id }, data: patch });
        return count ? { success: true } : { success: false, code: 'NOT_FOUND' };
    } catch (e) {
        console.error('updateShoppingItem failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}

export async function deleteShoppingItem(id: string): Promise<Result> {
    try {
        await prisma.salonShoppingItem.deleteMany({ where: { id } });
        return { success: true };
    } catch (e) {
        console.error('deleteShoppingItem failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}

/** New shopping trip: untick everything; the items and amounts stay. */
export async function resetShoppingList(): Promise<Result> {
    try {
        await prisma.salonShoppingItem.updateMany({ data: { checked: false } });
        return { success: true };
    } catch (e) {
        console.error('resetShoppingList failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}
