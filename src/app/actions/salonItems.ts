'use server';

/**
 * Salón items added by hand (admin only): supplies and anything else kept in
 * the dining room that Toast does not sell — napkins, straws, gloves saved for
 * the kitchen. They have no Toast link, so their stock is simply the last
 * count; the audit sheet counts them like everything else.
 */

import prisma from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { isAdminSession } from '@/lib/adminGuard';
import { logSalonCount } from '@/lib/salon/dailyDeduct';
import type { SalonItemErrorCode } from '@/lib/salon/auditTypes';

const CATEGORY_NAME = 'Suministros Salón';

const isQty = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 100000;

export async function createSalonItem(input: {
    name: string;
    salonGroup: string;
    qtyFront: number;
    qtyBodega: number;
}): Promise<{ success: true } | { success: false; code: SalonItemErrorCode }> {
    if (!(await isAdminSession())) return { success: false, code: 'NOT_ADMIN' };
    const name = (input?.name ?? '').trim();
    const salonGroup = (input?.salonGroup ?? '').trim();
    if (!name || name.length > 80) return { success: false, code: 'BAD_NAME' };
    if (!salonGroup || salonGroup.length > 40) return { success: false, code: 'BAD_GROUP' };
    if (!isQty(input.qtyFront) || !isQty(input.qtyBodega)) return { success: false, code: 'BAD_QTY' };

    try {
        const existingCategory = await prisma.category.findFirst({ where: { name: CATEGORY_NAME, type: 'INGREDIENT' }, select: { id: true } });
        const categoryId = existingCategory
            ? existingCategory.id
            : (await prisma.category.create({
                data: { name: CATEGORY_NAME, nameEs: CATEGORY_NAME, type: 'INGREDIENT', department: 'FOOD' },
                select: { id: true }
            })).id;

        const now = new Date();
        await prisma.$transaction(async tx => {
            const group = await tx.salonGroup.findUnique({ where: { name: salonGroup }, select: { id: true } });
            if (!group) await tx.salonGroup.create({ data: { name: salonGroup } });
            const ingredient = await tx.ingredient.create({
                data: {
                    name, categoryId, type: 'RAW', metric: 'units', parentId: null,
                    isSalonItem: true, showInKitchen: false, isActive: true
                },
                select: { id: true }
            });
            await tx.salonStock.create({
                data: {
                    ingredientId: ingredient.id,
                    qtyFront: input.qtyFront,
                    qtyBodega: input.qtyBodega,
                    parFront: 0,
                    unitsPerPack: 1,
                    salePrice: 0,
                    salonGroup,
                    autoManage: false,
                    countedAt: now
                }
            });
            await logSalonCount(tx, {
                ingredientId: ingredient.id, at: now, frontBefore: 0, bodegaBefore: 0,
                front: input.qtyFront, bodega: input.qtyBodega
            });
        });

        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true };
    } catch (e: any) {
        if (e?.code === 'P2002') return { success: false, code: 'DUPLICATE' };
        console.error('Salón item create failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}
