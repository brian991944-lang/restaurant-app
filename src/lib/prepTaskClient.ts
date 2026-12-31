/**
 * Prep-list saves from the tablet, sent to /api/prep/task as plain requests.
 *
 * Each try has a time limit, and one failed try is retried: every action there
 * is safe to repeat (a task already completed or undone is left as it is). A 401
 * means the staff code is needed. Anything else that fails says why, so the cook
 * sees the reason and it reaches the logs.
 */

export class StaffCodeError extends Error {
    constructor() { super('STAFF_CODE'); this.name = 'StaffCodeError'; }
}

export class SaveError extends Error {
    constructor(public reason: string) { super(reason); this.name = 'SaveError'; }
}

export type PrepTaskRequest =
    | { action: 'complete'; ingredientId: string; amount: number; userIds: string[]; assignmentId?: string; note?: string }
    | { action: 'undo'; ingredientId: string; amount: number; assignmentId?: string }
    | { action: 'delete'; assignmentId: string };

import { completePrepTask, undoPrepTask, deletePrepAssignment } from '@/app/actions/prepSchedule';

const TRY_TIMEOUT_MS = 15_000;
const ATTEMPTS = 2;

export async function postPrepTask(body: PrepTaskRequest): Promise<{ success: true }> {
    let reason = '';
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TRY_TIMEOUT_MS);
        try {
            const res = await fetch('/api/prep/task', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: ctrl.signal,
            });
            if (res.status === 401) {
                const data401 = await res.json().catch(() => null) as { error?: string } | null;
                return await afterUnauthorized(body, data401?.error ?? 'STAFF_CODE');
            }
            const data = await res.json().catch(() => null) as { success?: boolean; error?: string } | null;
            if (res.ok && data?.success) return { success: true };
            reason = `HTTP ${res.status}${data?.error ? ` ${data.error}` : ''}`;
            if (res.status >= 400 && res.status < 500) break; // the same request would fail the same way
        } catch (e) {
            if (e instanceof StaffCodeError || e instanceof SaveError) throw e;
            reason = ctrl.signal.aborted
                ? `sin respuesta en ${TRY_TIMEOUT_MS / 1000} s`
                : `sin conexión (${e instanceof Error ? e.message : String(e)})`;
        } finally {
            clearTimeout(timer);
        }
        if (attempt < ATTEMPTS) await new Promise(r => setTimeout(r, 800));
    }
    throw new SaveError(reason);
}

/**
 * The save route answered 401. The staff-gate middleware is what guards every
 * page and server action, so let it decide: save through the server action. If
 * that goes through, the page and the route disagreed (logged, so it can be
 * fixed). If it fails and the device really has no staff session, the cook
 * needs the code again; otherwise the reason is shown.
 */
async function afterUnauthorized(body: PrepTaskRequest, why: string): Promise<{ success: true }> {
    let res: { success: boolean; error?: unknown } | null = null;
    let failure = '';
    try {
        res = await withTimeout(serverActionSave(body), 20_000);
    } catch (e) {
        failure = failureReason(e);
    }
    const signedIn = await staffSignedIn();
    if (res?.success) {
        logPrepFailure('prep-gate-mismatch', `route 401 ${why}; device ${signedIn === null ? 'unknown' : signedIn ? 'signed in' : 'not signed in'}; saved through the server action`);
        return { success: true };
    }
    if (signedIn === false) throw new StaffCodeError();
    throw new SaveError(`${why} / ${res ? String(res.error ?? 'error') : failure}`);
}

function serverActionSave(body: PrepTaskRequest): Promise<{ success: boolean; error?: unknown }> {
    if (body.action === 'complete') return completePrepTask(body.ingredientId, body.amount, body.userIds, body.assignmentId, body.note);
    if (body.action === 'undo') return undoPrepTask(body.ingredientId, body.amount, body.assignmentId);
    return deletePrepAssignment(body.assignmentId);
}

/** true / false from /api/staff/me (gate off counts as signed in); null when it can't tell. */
async function staffSignedIn(): Promise<boolean | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8_000);
    try {
        const r = await fetch('/api/staff/me', { credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal });
        if (!r.ok) return null;
        const me = await r.json() as { gate?: boolean; staff?: unknown };
        return !me.gate || !!me.staff;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** Best effort: puts the failure the tablet saw in the server logs. Never throws. */
export function logPrepFailure(where: string, reason: string): void {
    try {
        void fetch('/api/prep/task', {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'log', where, reason }),
        }).catch(() => undefined);
    } catch { /* nothing to do */ }
}

/** Rejects after ms, so a call that never answers can't keep a button busy forever. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new SaveError(`sin respuesta en ${Math.round(ms / 1000)} s`)), ms);
        p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
    });
}

/** Sends the cook to the staff code screen, back to this page afterwards. */
export function goToStaffCode(): void {
    const here = window.location.pathname + window.location.search;
    const locale = here.startsWith('/en') ? 'en' : 'es';
    window.location.replace(`/${locale}/entrar?next=${encodeURIComponent(here)}`);
}

/** The reason a failure carries, in a few words. */
export function failureReason(e: unknown): string {
    if (e instanceof SaveError) return e.reason;
    if (e instanceof Error) return e.message.slice(0, 200);
    return String(e).slice(0, 200);
}
