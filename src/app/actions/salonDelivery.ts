'use server';

/**
 * Salón deliveries (admin only): drinks or supplies that arrived and were put
 * away without a new count. Each quantity is added on top of the current
 * count, so live stock and the next audit's "expected" include it. Every
 * entry is kept in SalonRestock (Bodega unchanged, marked "Entrada").
 */

import prisma from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { isAdminSession } from '@/lib/adminGuard';
import type { SalonDeliveryErrorCode } from '@/lib/salon/auditTypes';

const isQty = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 100000;

export async function addSalonDeliveries(
    lines: { ingredientId: string; quantity: number }[]
): Promise<{ success: true; count: number } | { success: false; code: SalonDeliveryErrorCode }> {
    if (!(await isAdminSession())) return { success: false, code: 'NOT_ADMIN' };
    if (!Array.isArray(lines) || lines.length === 0) return { success: false, code: 'EMPTY' };
    if (lines.some(l => !l?.ingredientId || !isQty(l.quantity))) return { success: false, code: 'BAD_QTY' };

    try {
        // All lines land together or none do.
        await prisma.$transaction(async tx => {
            for (const l of lines) {
                const stock = await tx.salonStock.findUnique({
                    where: { ingredientId: l.ingredientId },
                    select: { qtyFront: true, qtyBodega: true }
                });
                if (!stock) throw new Error(`No stock row for ${l.ingredientId}`);
                await tx.salonStock.update({
                    where: { ingredientId: l.ingredientId },
                    data: { qtyFront: { increment: l.quantity } }
                });
                await tx.salonRestock.create({
                    data: {
                        ingredientId: l.ingredientId,
                        quantity: l.quantity,
                        qtyFrontBefore: stock.qtyFront,
                        qtyFrontAfter: stock.qtyFront + l.quantity,
                        qtyBodegaBefore: stock.qtyBodega,
                        qtyBodegaAfter: stock.qtyBodega,
                        employeeName: 'Entrada'
                    }
                });
            }
        });
    } catch (e) {
        console.error('Salón delivery failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }

    revalidatePath('/[locale]/inventory-salon', 'page');
    return { success: true, count: lines.length };
}
