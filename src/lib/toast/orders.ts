/**
 * One Toast business day of orders (ordersBulk), reshaped check by check for
 * the Analytics › Órdenes view: which checks are open, closed or voided, and
 * what is inside each one. Pure, no I/O — the server action fetches the day
 * live from Toast and hands it here, so nothing is stored and nothing is read
 * from the database.
 *
 * Status follows the same rules as the daily sales figures
 * (./dailySales.ts): a check whose order or own record is voided, deleted or
 * marked excessFood is VOIDED; otherwise PAID and CLOSED are CLOSED (the
 * money is in) and anything else is OPEN. A live check with no live item is
 * flagged `empty` rather than hidden, so the reader can see it exists.
 *
 * Only what the screen needs leaves the server: no card digits, no customer
 * contact details, no raw Toast payload.
 *
 * Kept free of path aliases and TS-only syntax beyond types so a one-off Node
 * script can import it directly.
 */

import { centsOf, isCardSurcharge, UNSETTLED_PAYMENT } from './tips';
import { isPaidCheck } from './dailySales';

export type OrderCheckStatus = 'OPEN' | 'CLOSED' | 'VOIDED';

export type OrderItemRow = {
    name: string;
    qty: number;
    /** Toast's post-discount line price, quantity and modifiers included. */
    priceCents: number;
    /** Before discounts; equal to priceCents when nothing was taken off. */
    preDiscountCents: number;
    voided: boolean;
    /** Toast's OPEN_ITEM: a name and price typed at the POS, not a menu item. */
    openItem: boolean;
    seat: number | null;
    modifiers: { name: string; priceCents: number; voided: boolean }[];
    discounts: { name: string; cents: number }[];
};

export type OrderPaymentRow = {
    type: string;
    cardType: string | null;
    amountCents: number;
    tipCents: number;
    refundCents: number;
    status: string;
    /** VOIDED, DENIED, ERROR… — not money anyone received. */
    unsettled: boolean;
};

export type OrderCheckRow = {
    key: string;
    orderNumber: string | null;
    checkNumber: string | null;
    tabName: string | null;
    status: OrderCheckStatus;
    /** Toast's own paymentStatus (OPEN, PAID, CLOSED), kept for the detail. */
    paymentStatus: string | null;
    /** Why a VOIDED check is voided. */
    voidKind: 'ORDER_VOIDED' | 'CHECK_VOIDED' | 'DELETED' | 'EXCESS_FOOD' | null;
    openedAt: string | null;
    closedAt: string | null;
    voidedAt: string | null;
    server: string | null;
    table: string | null;
    diningOption: string | null;
    source: string | null;
    guests: number | null;
    /** check.amount: items after discounts plus non-gratuity service charges, before tax. */
    amountCents: number;
    taxCents: number;
    /** check.totalAmount: what the guest owes, tax included, tips not. */
    totalCents: number;
    tipCents: number;
    refundCents: number;
    /** Every discount on the check, its items' included. */
    discountCents: number;
    /** Check-level discounts only; an item's own sit on the item. */
    discounts: { name: string; cents: number }[];
    serviceCharges: { name: string; cents: number; kind: 'SURCHARGE' | 'GRATUITY' | 'OTHER' }[];
    payments: OrderPaymentRow[];
    items: OrderItemRow[];
    liveItemCount: number;
    voidedItemCount: number;
    flags: {
        /** A live check with no live item: opened and never used, or everything voided off it. */
        empty: boolean;
        /** Owes something but less than a dollar (the 1-cent checks). */
        underDollar: boolean;
        discounted: boolean;
        voidedItems: boolean;
        openItem: boolean;
        refunded: boolean;
    };
};

export type OrdersDayTotals = {
    checks: number;
    open: { checks: number; amountCents: number };
    closed: { checks: number; amountCents: number; tipCents: number };
    voided: { checks: number; amountCents: number };
    discountCents: number;
    voidedItems: number;
    flagged: number;
};

export type OrderLookups = {
    employees: Map<string, string>;
    tables: Map<string, string>;
    diningOptions: Map<string, string>;
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const qtyOf = (sel: any): number => (typeof sel?.quantity === 'number' && Number.isFinite(sel.quantity) && sel.quantity >= 0 ? sel.quantity : 1);
const guidOf = (ref: any): string | null => str(ref?.guid);

function discountsOf(list: any[] | undefined): { name: string; cents: number }[] {
    return (list ?? []).map(d => ({ name: str(d?.name) ?? '', cents: centsOf(d?.discountAmount) })).filter(d => d.cents !== 0 || d.name);
}

/** True when a check counts as flagged for the "needs a look" filter. */
export const isFlagged = (c: OrderCheckRow): boolean =>
    c.status !== 'VOIDED' && (c.flags.empty || c.flags.underDollar || c.flags.discounted || c.flags.voidedItems || c.flags.openItem || c.flags.refunded);

export function shapeToastOrders(orders: any[], lookups: OrderLookups): OrderCheckRow[] {
    const rows: OrderCheckRow[] = [];
    for (const order of orders ?? []) {
        const orderVoidKind: OrderCheckRow['voidKind'] =
            order?.deleted ? 'DELETED' : order?.voided ? 'ORDER_VOIDED' : order?.excessFood === true ? 'EXCESS_FOOD' : null;
        const serverGuid = guidOf(order?.server);
        const tableGuid = guidOf(order?.table);
        const diningGuid = guidOf(order?.diningOption);
        const guests = typeof order?.numberOfGuests === 'number' && order.numberOfGuests > 0 ? order.numberOfGuests : null;

        for (const check of order?.checks ?? []) {
            const voidKind: OrderCheckRow['voidKind'] =
                orderVoidKind ?? (check?.deleted ? 'DELETED' : check?.voided ? 'CHECK_VOIDED' : null);
            const status: OrderCheckStatus = voidKind ? 'VOIDED' : isPaidCheck(check) ? 'CLOSED' : 'OPEN';

            const items: OrderItemRow[] = [];
            let liveItemCount = 0, voidedItemCount = 0, openItem = false, itemDiscountCents = 0;
            for (const sel of check?.selections ?? []) {
                const qty = qtyOf(sel);
                const voided = !!sel?.voided;
                if (voided) voidedItemCount += qty; else liveItemCount += qty;
                const isOpen = sel?.selectionType === 'OPEN_ITEM';
                if (isOpen && !voided) openItem = true;
                const modifiers: OrderItemRow['modifiers'] = [];
                const visit = (list: any[] | undefined) => {
                    for (const m of list ?? []) {
                        const name = str(m?.displayName);
                        if (name) modifiers.push({ name, priceCents: centsOf(m?.price), voided: !!m?.voided });
                        visit(m?.modifiers);
                    }
                };
                visit(sel?.modifiers);
                const discounts = discountsOf(sel?.appliedDiscounts);
                if (!voided) itemDiscountCents += discounts.reduce((a, d) => a + d.cents, 0);
                const priceCents = centsOf(sel?.price);
                items.push({
                    name: str(sel?.displayName) ?? '—',
                    qty,
                    priceCents,
                    preDiscountCents: typeof sel?.preDiscountPrice === 'number' ? centsOf(sel.preDiscountPrice) : priceCents,
                    voided,
                    openItem: isOpen,
                    seat: typeof sel?.seatNumber === 'number' && sel.seatNumber > 0 ? sel.seatNumber : null,
                    modifiers,
                    discounts
                });
            }

            const checkDiscounts = discountsOf(check?.appliedDiscounts);
            const discountCents = checkDiscounts.reduce((a, d) => a + d.cents, 0) + itemDiscountCents;

            const serviceCharges: OrderCheckRow['serviceCharges'] = (check?.appliedServiceCharges ?? []).map((sc: any) => ({
                name: str(sc?.name) ?? '',
                cents: centsOf(sc?.chargeAmount),
                kind: isCardSurcharge(sc) ? 'SURCHARGE' as const : sc?.gratuity === true ? 'GRATUITY' as const : 'OTHER' as const
            }));

            const payments: OrderPaymentRow[] = (check?.payments ?? []).map((p: any) => ({
                type: str(p?.type) ?? 'OTHER',
                cardType: str(p?.cardType),
                amountCents: centsOf(p?.amount),
                tipCents: centsOf(p?.tipAmount),
                refundCents: centsOf(p?.refund?.refundAmount) + centsOf(p?.refund?.tipRefundAmount),
                status: str(p?.paymentStatus) ?? '',
                unsettled: UNSETTLED_PAYMENT.has(p?.paymentStatus)
            }));
            const settled = payments.filter(p => !p.unsettled);
            const tipCents = settled.reduce((a, p) => a + p.tipCents, 0);
            const refundCents = settled.reduce((a, p) => a + p.refundCents, 0);
            const totalCents = centsOf(check?.totalAmount);

            rows.push({
                key: str(check?.guid) ?? `${str(order?.guid) ?? 'order'}-${rows.length}`,
                orderNumber: str(order?.displayNumber),
                checkNumber: str(check?.displayNumber),
                tabName: str(check?.tabName),
                status,
                paymentStatus: str(check?.paymentStatus),
                voidKind,
                openedAt: str(check?.openedDate) ?? str(check?.createdDate) ?? str(order?.openedDate) ?? str(order?.createdDate),
                closedAt: str(check?.closedDate) ?? str(check?.paidDate),
                voidedAt: str(check?.voidDate) ?? str(order?.voidDate) ?? str(check?.deletedDate) ?? str(order?.deletedDate),
                server: serverGuid ? (lookups.employees.get(serverGuid) ?? null) : null,
                table: tableGuid ? (lookups.tables.get(tableGuid) ?? null) : null,
                diningOption: diningGuid ? (lookups.diningOptions.get(diningGuid) ?? null) : null,
                source: str(order?.source),
                guests,
                amountCents: centsOf(check?.amount),
                taxCents: centsOf(check?.taxAmount),
                totalCents,
                tipCents,
                refundCents,
                discountCents,
                discounts: checkDiscounts,
                serviceCharges,
                payments,
                items,
                liveItemCount,
                voidedItemCount,
                flags: {
                    empty: status !== 'VOIDED' && liveItemCount === 0,
                    underDollar: status !== 'VOIDED' && totalCents > 0 && totalCents < 100,
                    discounted: discountCents > 0,
                    voidedItems: voidedItemCount > 0,
                    openItem,
                    refunded: refundCents > 0
                }
            });
        }
    }
    // Oldest first, the way the night ran.
    return rows.sort((a, b) => (a.openedAt ?? '').localeCompare(b.openedAt ?? ''));
}

export function summarizeOrderChecks(rows: OrderCheckRow[]): OrdersDayTotals {
    const t: OrdersDayTotals = {
        checks: rows.length,
        open: { checks: 0, amountCents: 0 },
        closed: { checks: 0, amountCents: 0, tipCents: 0 },
        voided: { checks: 0, amountCents: 0 },
        discountCents: 0,
        voidedItems: 0,
        flagged: 0
    };
    for (const r of rows) {
        if (r.status === 'OPEN') { t.open.checks++; t.open.amountCents += r.amountCents; }
        else if (r.status === 'CLOSED') { t.closed.checks++; t.closed.amountCents += r.amountCents; t.closed.tipCents += r.tipCents; }
        else { t.voided.checks++; t.voided.amountCents += r.amountCents; }
        if (r.status !== 'VOIDED') { t.discountCents += r.discountCents; t.voidedItems += r.voidedItemCount; }
        if (isFlagged(r)) t.flagged++;
    }
    return t;
}
