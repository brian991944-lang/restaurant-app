'use server';

/**
 * Salón inventory audit and count. Someone counts the shelf; the app keeps
 * what it expected next to what was counted, and the counted numbers become
 * the new count the live stock runs from. Management saves it as an audit
 * (with the history); salón staff save the same thing from the count button.
 */

import prisma from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { isAdminSession } from '@/lib/adminGuard';
import { computeSalonLive, countBaseQtyNow } from '@/lib/salon/liveStock';
import { logSalonCount } from '@/lib/salon/dailyDeduct';
import { snapshotToastDailySalesCore } from '@/lib/pos/toastDailySales';
import { lastToastBusinessDates } from '@/lib/pos/toastBusinessDate';
import type { SalonAuditErrorCode, SalonAuditLineView, SalonAuditView } from '@/lib/salon/auditTypes';

const HISTORY_LIMIT = 10;

const isQty = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 100000;

/**
 * Save an audit of the drinks in `lines` (a drink left out is not touched).
 * Today's Toast sales are re-read first so "expected" is as of this moment;
 * if Toast cannot be read nothing is saved.
 */
export async function saveSalonAudit(
    lines: { ingredientId: string; qtyFront: number; qtyBodega: number }[]
): Promise<{ success: true; audit: SalonAuditView } | { success: false; code: SalonAuditErrorCode }> {
    if (!(await isAdminSession())) return { success: false, code: 'NOT_ADMIN' };
    return saveCount(lines);
}

/**
 * The salón count button (open to staff, no admin needed): the same save as
 * an audit, so management sees it in the audit history with what was missing
 * or extra.
 */
export async function saveSalonCount(
    lines: { ingredientId: string; qtyFront: number; qtyBodega: number }[]
): Promise<{ success: true; audit: SalonAuditView } | { success: false; code: SalonAuditErrorCode }> {
    return saveCount(lines);
}

async function saveCount(
    lines: { ingredientId: string; qtyFront: number; qtyBodega: number }[]
): Promise<{ success: true; audit: SalonAuditView } | { success: false; code: SalonAuditErrorCode }> {
    if (!Array.isArray(lines) || lines.length === 0) return { success: false, code: 'EMPTY' };
    if (lines.some(l => !l?.ingredientId || !isQty(l.qtyFront) || !isQty(l.qtyBodega))) return { success: false, code: 'BAD_QTY' };

    const counted = new Map(lines.map(l => [l.ingredientId, l]));
    try {
        const now = new Date();
        const today = lastToastBusinessDates(1, now)[0];
        const reports = await snapshotToastDailySalesCore([today]);
        if (reports.some(r => r.skipped)) return { success: false, code: 'COUNT_TOAST' };

        const stocks = await prisma.salonStock.findMany({
            where: { ingredientId: { in: [...counted.keys()] } },
            select: {
                ingredientId: true, qtyFront: true, qtyBodega: true, countedAt: true, countBaseQty: true, cloverItemId: true,
                ingredient: { select: { name: true } }
            }
        });
        if (stocks.length === 0) return { success: false, code: 'EMPTY' };

        const [live, bases] = await Promise.all([computeSalonLive(stocks), countBaseQtyNow(stocks, now)]);

        const auditLines: SalonAuditLineView[] = stocks.map(s => {
            const c = counted.get(s.ingredientId)!;
            const expected = live.get(s.ingredientId);
            return {
                ingredientId: s.ingredientId,
                name: s.ingredient.name,
                expectedFront: expected?.front ?? s.qtyFront,
                expectedBodega: expected?.bodega ?? s.qtyBodega,
                countedFront: c.qtyFront,
                countedBodega: c.qtyBodega
            };
        });

        // The audit record and every new count land together or not at all.
        const auditId = await prisma.$transaction(async tx => {
            const audit = await tx.salonAudit.create({
                data: { auditedAt: now, lines: { create: auditLines } },
                select: { id: true }
            });
            for (const s of stocks) {
                const c = counted.get(s.ingredientId)!;
                await tx.salonStock.update({
                    where: { ingredientId: s.ingredientId },
                    data: { qtyFront: c.qtyFront, qtyBodega: c.qtyBodega, countedAt: now, countBaseQty: bases.get(s.ingredientId) ?? 0 }
                });
                const before = live.get(s.ingredientId);
                await logSalonCount(tx, {
                    ingredientId: s.ingredientId, at: now,
                    frontBefore: before?.front ?? s.qtyFront, bodegaBefore: before?.bodega ?? s.qtyBodega,
                    front: c.qtyFront, bodega: c.qtyBodega
                });
            }
            return audit.id;
        });

        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true, audit: { id: auditId, auditedAt: now.toISOString(), lines: auditLines } };
    } catch (e) {
        console.error('Salón audit failed:', e instanceof Error ? e.message : e);
        return { success: false, code: 'FAILED' };
    }
}

/** The most recent audits, newest first. Empty for a non-admin. */
export async function getSalonAudits(): Promise<SalonAuditView[]> {
    if (!(await isAdminSession())) return [];
    const audits = await prisma.salonAudit.findMany({
        orderBy: { auditedAt: 'desc' },
        take: HISTORY_LIMIT,
        select: {
            id: true, auditedAt: true,
            lines: {
                orderBy: { name: 'asc' },
                select: { ingredientId: true, name: true, expectedFront: true, expectedBodega: true, countedFront: true, countedBodega: true }
            }
        }
    });
    return audits.map(a => ({ id: a.id, auditedAt: a.auditedAt.toISOString(), lines: a.lines }));
}
