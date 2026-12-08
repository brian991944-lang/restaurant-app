/**
 * What Toast says the two Salón cash boxes should have taken in on one
 * business day. Pure: it only reads the orders handed to it.
 *
 * - Caja Blanca: cash payments recorded in Toast. payment.amount is what was
 *   applied to the check — tax included, tip excluded, change not counted —
 *   so it is the cash that stays in the box. Refunds against those payments
 *   come off separately.
 * - Caja Negra: the unpaid balance of checks still open. check.totalAmount is
 *   the check with tax; anything already paid on it comes off.
 *
 * A voided or deleted order or check counts for neither, and neither does a
 * payment that never settled. Toast voids the checks left open at 3 AM, so
 * after that the open balance of the day reads as zero.
 */

import { centsOf, UNSETTLED_PAYMENT } from './tips';
import { isPaidCheck } from './dailySales';

export type ToastCajaTotals = {
    cashVentasCents: number;
    cashRefundsCents: number;
    abiertasCents: number;
    abiertasCount: number;
};

export function aggregateToastCaja(orders: any[]): ToastCajaTotals {
    const t: ToastCajaTotals = { cashVentasCents: 0, cashRefundsCents: 0, abiertasCents: 0, abiertasCount: 0 };

    for (const order of orders ?? []) {
        if (order?.voided || order?.deleted || order?.excessFood === true) continue;
        for (const check of order?.checks ?? []) {
            if (check?.voided || check?.deleted) continue;

            let paidCents = 0;
            for (const p of check?.payments ?? []) {
                if (UNSETTLED_PAYMENT.has(p?.paymentStatus)) continue;
                const amount = centsOf(p?.amount);
                paidCents += amount;
                if (p?.type === 'CASH') {
                    t.cashVentasCents += amount;
                    t.cashRefundsCents += centsOf(p?.refund?.refundAmount);
                }
            }

            if (!isPaidCheck(check)) {
                const balance = centsOf(check?.totalAmount) - paidCents;
                if (balance > 0) {
                    t.abiertasCents += balance;
                    t.abiertasCount++;
                }
            }
        }
    }
    return t;
}
