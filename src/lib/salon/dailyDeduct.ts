/**
 * Salón stock: the nightly Toast deduction and the count log.
 *
 * Live stock is the last count minus Toast sales since then (liveStock.ts).
 * Once a day, at the nightly cron right after the day's sales are locked, the
 * live figure is written back into SalonStock: qtyFront / qtyBodega become
 * what is left, countedAt moves to that moment and countBaseQty to what Toast
 * had sold that business day so far — the same bookkeeping a count does, so
 * the totals on screen do not move. What was taken off is kept in
 * SalonRestock, one row per drink and night, marked "Ventas Toast" with a
 * negative quantity.
 *
 * Because countedAt now moves every night, the date of the last physical
 * count is kept apart, also in SalonRestock: a "Conteo" row each time stock
 * is counted (count sheet, audit, editing the quantity, a new item).
 */
import prisma from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { computeSalonLive, countBaseQtyNow } from '@/lib/salon/liveStock';

/** SalonRestock.employeeName for the nightly Toast deduction. */
export const SALON_SALES_MARK = 'Ventas Toast';
/** SalonRestock.employeeName for a physical count. */
export const SALON_COUNT_MARK = 'Conteo';

type Tx = Prisma.TransactionClient;

/**
 * Log a physical count of one item: quantity is the counted total, before /
 * after are what the app had and what was counted. Call it inside the same
 * transaction that stores the count.
 */
export async function logSalonCount(
    tx: Tx,
    c: { ingredientId: string; at: Date; frontBefore: number; bodegaBefore: number; front: number; bodega: number; by?: string | null }
) {
    await tx.salonRestock.create({
        data: {
            ingredientId: c.ingredientId,
            quantity: c.front + c.bodega,
            qtyFrontBefore: c.frontBefore,
            qtyBodegaBefore: c.bodegaBefore,
            qtyFrontAfter: c.front,
            qtyBodegaAfter: c.bodega,
            employeeName: SALON_COUNT_MARK,
            employeeId: c.by ?? null,
            createdAt: c.at
        }
    });
}

/**
 * When each item was last physically counted, keyed by ingredientId. An item
 * with no "Conteo" row yet falls back to its countedAt (counts saved before
 * the log existed; the first nightly deduction logs that count first).
 */
export async function lastSalonCounts(
    stocks: { ingredientId: string; countedAt: Date | null }[]
): Promise<Map<string, Date | null>> {
    const ids = stocks.map(s => s.ingredientId);
    const rows = ids.length
        ? await prisma.salonRestock.groupBy({
            by: ['ingredientId'],
            where: { ingredientId: { in: ids }, employeeName: SALON_COUNT_MARK },
            _max: { createdAt: true }
        })
        : [];
    const logged = new Map(rows.map(r => [r.ingredientId, r._max.createdAt]));
    return new Map(stocks.map(s => [s.ingredientId, logged.get(s.ingredientId) ?? s.countedAt]));
}

/** When the last nightly deduction ran, or null if it never has. */
export async function lastSalonDeductionAt(): Promise<Date | null> {
    const row = await prisma.salonRestock.findFirst({
        where: { employeeName: SALON_SALES_MARK },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true }
    });
    return row?.createdAt ?? null;
}

export type SalonDeductReport = { items: number; units: number; skipped: number };

/**
 * Write each Toast-linked item's live stock back into SalonStock and log what
 * came off. Reads the stored Toast figures, so re-read today first. Safe to
 * repeat: a second run finds nothing sold since the first. An item whose count
 * changed while this ran is left for the next night.
 */
export async function deductSalonSales(now: Date = new Date()): Promise<SalonDeductReport> {
    const stocks = await prisma.salonStock.findMany({
        where: { countedAt: { not: null } },
        select: { ingredientId: true, qtyFront: true, qtyBodega: true, countedAt: true, countBaseQty: true, cloverItemId: true }
    });
    const [live, bases] = await Promise.all([computeSalonLive(stocks), countBaseQtyNow(stocks, now)]);
    const report: SalonDeductReport = { items: 0, units: 0, skipped: 0 };

    for (const s of stocks) {
        const l = live.get(s.ingredientId);
        if (!l?.tracked || l.sold <= 0 || !s.countedAt) continue;
        const done = await prisma.$transaction(async tx => {
            const moved = await tx.salonStock.updateMany({
                where: { ingredientId: s.ingredientId, countedAt: s.countedAt, qtyFront: s.qtyFront, qtyBodega: s.qtyBodega },
                data: { qtyFront: l.front, qtyBodega: l.bodega, countedAt: now, countBaseQty: bases.get(s.ingredientId) ?? 0 }
            });
            if (moved.count === 0) return false;
            const logged = await tx.salonRestock.count({ where: { ingredientId: s.ingredientId, employeeName: SALON_COUNT_MARK } });
            if (logged === 0) {
                // The count this item ran from until now, so its date is not lost.
                await logSalonCount(tx, {
                    ingredientId: s.ingredientId, at: s.countedAt!,
                    frontBefore: s.qtyFront, bodegaBefore: s.qtyBodega, front: s.qtyFront, bodega: s.qtyBodega
                });
            }
            await tx.salonRestock.create({
                data: {
                    ingredientId: s.ingredientId,
                    quantity: -l.sold,
                    qtyFrontBefore: s.qtyFront,
                    qtyBodegaBefore: s.qtyBodega,
                    qtyFrontAfter: l.front,
                    qtyBodegaAfter: l.bodega,
                    employeeName: SALON_SALES_MARK,
                    createdAt: now
                }
            });
            return true;
        });
        if (done) {
            report.items += 1;
            report.units += l.sold;
        } else {
            report.skipped += 1;
        }
    }
    return report;
}
