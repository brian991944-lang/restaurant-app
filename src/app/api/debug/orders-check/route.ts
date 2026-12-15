import { NextRequest, NextResponse } from 'next/server';
import { fetchToastEmployees, fetchToastOrders, toastGet } from '@/lib/toast/client';
import { isFlagged, shapeToastOrders, summarizeOrderChecks } from '@/lib/toast/orders';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * TEMPORARY, preview deployments only: checks the Órdenes shaping against a
 * real Toast day. Returns counts only — no people's names, no money per
 * check. Removed before the Órdenes tab goes to production.
 */
export async function GET(req: NextRequest) {
    if (process.env.VERCEL_ENV !== 'preview') return NextResponse.json({ error: 'not here' }, { status: 404 });
    const date = req.nextUrl.searchParams.get('date') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: 'date' }, { status: 400 });
    const out: Record<string, unknown> = { date };
    try {
        const { orders, truncated } = await fetchToastOrders(date.replace(/-/g, ''));
        out.orders = orders.length; out.truncated = truncated;
        const emp = await fetchToastEmployees().then(l => new Map(l.map(e => [e.guid, `${e.firstName} ${e.lastName}`]))).catch(() => null);
        const tbl = await toastGet<any[]>('/config/v2/tables').then(l => new Map(l.map(r => [r.guid, String(r.name ?? '')]))).catch(e => { out.tablesError = String(e?.status ?? e); return null; });
        const din = await toastGet<any[]>('/config/v2/diningOptions').then(l => new Map(l.map(r => [r.guid, String(r.name ?? '')]))).catch(e => { out.diningError = String(e?.status ?? e); return null; });
        out.employeesOk = !!emp; out.tablesOk = !!tbl; out.diningOk = !!din;
        const rows = shapeToastOrders(orders, { employees: emp ?? new Map(), tables: tbl ?? new Map(), diningOptions: din ?? new Map() });
        out.totals = summarizeOrderChecks(rows);
        out.withServer = rows.filter(r => r.server).length;
        out.withTable = rows.filter(r => r.table).length;
        out.withDining = rows.filter(r => r.diningOption).length;
        out.withCheckNumber = rows.filter(r => r.checkNumber).length;
        out.withOpenedAt = rows.filter(r => r.openedAt).length;
        out.paymentStatuses = rows.reduce<Record<string, number>>((a, r) => { const k = `${r.status}/${r.paymentStatus}/${r.voidKind ?? ''}`; a[k] = (a[k] ?? 0) + 1; return a; }, {});
        out.flags = rows.reduce<Record<string, number>>((a, r) => { for (const [k, v] of Object.entries(r.flags)) if (v) a[k] = (a[k] ?? 0) + 1; return a; }, {});
        out.flagged = rows.filter(isFlagged).length;
        out.diningNames = [...new Set(rows.map(r => r.diningOption).filter(Boolean))];
        out.sampleItems = [...new Set(rows.flatMap(r => r.items.map(i => i.name)))].slice(0, 25);
        out.openItemNames = [...new Set(rows.flatMap(r => r.items.filter(i => i.openItem).map(i => i.name)))];
        out.selectionTypes = orders.flatMap((o: any) => (o.checks ?? []).flatMap((c: any) => (c.selections ?? []).map((s: any) => s.selectionType ?? 'none'))).reduce((a: Record<string, number>, k: string) => { a[k] = (a[k] ?? 0) + 1; return a; }, {});
        out.sumAmountCents = rows.filter(r => r.status !== 'VOIDED').reduce((a, r) => a + r.amountCents, 0);
        return NextResponse.json(out);
    } catch (e: any) {
        out.error = e?.message; out.status = e?.status;
        return NextResponse.json(out, { status: 500 });
    }
}
