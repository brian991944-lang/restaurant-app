'use server';

import { isAdminSession } from '@/lib/adminGuard';
import { lastToastBusinessDates, TOAST_FIRST_BUSINESS_DATE } from '@/lib/pos/toastBusinessDate';
import { fetchToastEmployees, fetchToastOrders, toastGet, ToastError } from '@/lib/toast/client';
import { shapeToastOrders, summarizeOrderChecks } from '@/lib/toast/orders';
import type { AnalyticsOrdersResult } from '@/lib/analytics/orders';

// Only server actions are exported from this file (see actions/analytics.ts).

/** guid → name from a Toast config list; an empty map when Toast refuses it (scope) or fails. */
async function nameMap(path: string, pick: (row: any) => string): Promise<Map<string, string>> {
    try {
        const list = await toastGet<any[]>(path);
        const map = new Map<string, string>();
        for (const row of Array.isArray(list) ? list : []) {
            const name = pick(row).trim();
            if (typeof row?.guid === 'string' && name) map.set(row.guid, name);
        }
        return map;
    } catch {
        return new Map();
    }
}

/**
 * Every check of one Toast business day, read live from Toast — nothing is
 * stored and the database is not touched, so moving through days costs no
 * Supabase traffic. Server, table and dining option names come from Toast's
 * own lists; one Toast refuses is left blank rather than failing the day.
 * Admin only: checks carry money.
 */
export async function getAnalyticsOrders(date: string): Promise<AnalyticsOrdersResult> {
    const today = lastToastBusinessDates(1)[0];
    const empty = { today, date, checks: [], totals: null, readAt: null };
    if (!(await isAdminSession())) return { success: false, error: 'Solo un administrador puede ver las órdenes.', code: 'NOT_ADMIN', ...empty };
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < TOAST_FIRST_BUSINESS_DATE || date > today) {
        return { success: false, error: 'La fecha no es válida.', code: 'BAD_DATE', ...empty };
    }
    try {
        const { orders, truncated } = await fetchToastOrders(date.replace(/-/g, ''));
        const [employees, tables, diningOptions] = await Promise.all([
            fetchToastEmployees()
                .then(list => new Map(list.map(e => [e.guid, `${e.firstName} ${e.lastName}`.trim()])))
                .catch(() => new Map<string, string>()),
            nameMap('/config/v2/tables', r => String(r?.name ?? '')),
            nameMap('/config/v2/diningOptions', r => String(r?.name ?? ''))
        ]);
        const checks = shapeToastOrders(orders, { employees, tables, diningOptions });
        const readAt = new Date().toISOString();
        if (truncated) {
            return { success: true, code: 'TRUNCATED', today, date, checks, totals: summarizeOrderChecks(checks), readAt };
        }
        return { success: true, today, date, checks, totals: summarizeOrderChecks(checks), readAt };
    } catch (e) {
        const status = e instanceof ToastError ? e.status : undefined;
        console.error('Read Toast orders failed:', e instanceof Error ? e.message : e);
        if (e instanceof ToastError && status === 0) return { success: false, error: e.message, code: 'TOAST_ENV', ...empty };
        if (e instanceof ToastError) return { success: false, error: e.message, code: 'TOAST_HTTP', status, ...empty };
        return { success: false, error: 'No se pudieron leer las órdenes de Toast.', code: 'FAILED', ...empty };
    }
}
