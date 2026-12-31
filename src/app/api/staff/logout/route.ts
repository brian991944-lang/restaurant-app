/**
 * POST /api/staff/logout — ends the staff session (and Admin with it).
 *
 * The idle lock of a page that sat open in the background can fire long after
 * someone else signed in on the same device. That page sends the session it
 * knew ({ reason: 'idle', since }); when the session in the cookie is a newer
 * one, it is left alone. A page from before this change sends nothing: then a
 * session younger than the idle limit is kept, since an idle page can't have
 * started it. "Cambiar de usuario" (reason 'switch') always ends it.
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

    if (current && reason !== 'switch') {
        const since = typeof body.since === 'number' ? body.since : null;
        const name = typeof body.name === 'string' ? body.name : null;
        let keep: boolean;
        if (reason === 'idle' && since !== null) {
            // The page says which session it knew: end only that one.
            keep = current.iat !== since;
        } else {
            // A page from before this update (no body), or one that didn't know the session's time.
            // An idle lock fires only after IDLE minutes untouched, so it can't belong to a
            // session started more recently than that: someone signed in on another page.
            const idle = Number(process.env.STAFF_IDLE_MINUTES ?? '20');
            const windowS = (Number.isFinite(idle) && idle > 0 ? idle : 20) * 60;
            keep = current.iat !== undefined && Date.now() / 1000 - current.iat < windowS;
        }
        if (keep) {
            console.error(`[staff logout] kept ${current.n} (${current.iat ?? '-'}): ${reason} logout from a page that knew ${name ?? '?'} (${since ?? '-'})`);
            return NextResponse.json({ ok: true, kept: true });
        }
    }

    console.error(`[staff logout] ${reason}: ${current ? `${current.n} (${current.iat ?? '-'})` : 'no session'} ended`);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(STAFF_COOKIE, '', { path: '/', maxAge: 0 });
    res.cookies.set('fusionista_admin', '', { path: '/', maxAge: 0 });
    return res;
}
