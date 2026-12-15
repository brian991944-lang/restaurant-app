/**
 * What the Analytics › Órdenes view gets back for one Toast business day.
 * Declared here because a 'use server' module may export only actions.
 */

import type { OrderCheckRow, OrdersDayTotals } from '@/lib/toast/orders';

export type AnalyticsOrdersResult = {
    success: boolean;
    error?: string;
    code?: 'NOT_ADMIN' | 'BAD_DATE' | 'TOAST_ENV' | 'TOAST_HTTP' | 'TRUNCATED' | 'FAILED';
    status?: number;
    today: string;
    date: string;
    checks: OrderCheckRow[];
    totals: OrdersDayTotals | null;
    /** When Toast was read, ISO. */
    readAt: string | null;
};
