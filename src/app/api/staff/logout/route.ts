/** POST /api/staff/logout — ends the staff session (and Admin with it). */
import { NextResponse } from 'next/server';
import { STAFF_COOKIE } from '@/lib/staffSession';

export const dynamic = 'force-dynamic';

export async function POST() {
    const res = NextResponse.json({ ok: true });
    res.cookies.set(STAFF_COOKIE, '', { path: '/', maxAge: 0 });
    res.cookies.set('fusionista_admin', '', { path: '/', maxAge: 0 });
    return res;
}
