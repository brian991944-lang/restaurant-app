/**
 * POST /api/staff/logout — ends the staff session (and Admin with it).
 *
 * The idle lock of a page that sat open in the background can fire long after
 * someone else signed in on the same device. That page sends the session it
 * knew ({ reason: 'idle', since }); when the session in the cookie is a newer
 * one, it is left alone. "Cambiar de usuario" (reason 'switch') always ends it.
 * Every logout is logged, so a lost session can be traced.
 */
import { NextRequest, NextResponse } from 'next/server';
import { STAFF_COOKIE, verifyStaffSession } from '@/lib/staffSession';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
    let body: { reason?: unknown; since?: unknown; name?: unknown } = {};
    try { body = await req.json(); } catch { /* old pages send no body */ }
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 20) : 'unknown';
    const current = await verifyStaffSession(req.cookies.get(STAFF_COOKIE)?.value);

    if (reason === 'idle' && current) {
        const since = typeof body.since === 'number' ? body.since : null;
        const name = typeof body.name === 'string' ? body.name : null;
        const sameSession = since !== null ? current.iat === since : (current.iat === undefined && name === current.n);
        if (!sameSession) {
            console.error(`[staff logout] ignored stale idle logout from a page that knew ${name ?? '?'} (${since ?? '-'}); current session ${current.n} (${current.iat ?? '-'}) kept`);
            return NextResponse.json({ ok: true, kept: true });
        }
    }

    console.error(`[staff logout] ${reason}: ${current ? `${current.n} (${current.iat ?? '-'})` : 'no session'} ended`);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(STAFF_COOKIE, '', { path: '/', maxAge: 0 });
    res.cookies.set('fusionista_admin', '', { path: '/', maxAge: 0 });
    return res;
}
