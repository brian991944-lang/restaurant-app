/**
 * POST /api/staff/login — { pin } → signed staff session cookie.
 *
 * Looks the code up by its HMAC (lib/staffPin.ts), so one indexed query finds
 * the worker. Too many misses from one address in 15 minutes and it answers
 * 429 for a while, so a 4-digit code cannot be guessed through.
 *
 * A manager also gets the existing `fusionista_admin` cookie, so Management
 * opens without the admin password (the client mirrors it into AdminContext).
 */
import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { hashPin, PIN_PATTERN, shiftEndsAt } from '@/lib/staffPin';
import { signStaffSession, STAFF_COOKIE, type StaffRole } from '@/lib/staffSession';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10;

function clientIp(req: NextRequest): string {
    return (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown';
}

export async function POST(req: NextRequest) {
    let pin = '';
    try {
        const body = await req.json();
        pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
    } catch {
        return NextResponse.json({ error: 'bad_request' }, { status: 400 });
    }

    const ip = clientIp(req);
    const since = new Date(Date.now() - WINDOW_MS);
    const fails = await prisma.staffLoginFail.count({ where: { ip, at: { gte: since } } });
    if (fails >= MAX_FAILS) {
        return NextResponse.json({ error: 'too_many' }, { status: 429 });
    }

    const row = PIN_PATTERN.test(pin)
        ? await prisma.staffPin.findUnique({ where: { pinHash: hashPin(pin) } })
        : null;

    if (!row) {
        await prisma.staffLoginFail.create({ data: { ip } });
        // Keep the table small: anything older than the window is useless.
        await prisma.staffLoginFail.deleteMany({ where: { at: { lt: since } } });
        await new Promise(r => setTimeout(r, 400));
        return NextResponse.json({ error: 'invalid', left: Math.max(0, MAX_FAILS - fails - 1) }, { status: 401 });
    }

    const role = row.role as StaffRole;
    const exp = shiftEndsAt();
    const token = await signStaffSession({ g: row.toastEmployeeGuid, n: row.name, r: role, exp: Math.floor(exp.getTime() / 1000) });
    await prisma.staffPin.update({ where: { toastEmployeeGuid: row.toastEmployeeGuid }, data: { lastLoginAt: new Date() } });

    const res = NextResponse.json({ ok: true, name: row.name, role });
    res.cookies.set(STAFF_COOKIE, token, { path: '/', expires: exp, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
    if (role === 'manager') {
        res.cookies.set('fusionista_admin', 'true', { path: '/', maxAge: 43200, sameSite: 'lax' });
    } else {
        res.cookies.set('fusionista_admin', '', { path: '/', maxAge: 0 });
    }
    return res;
}
