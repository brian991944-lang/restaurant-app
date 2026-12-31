/**
 * GET /api/staff/me — who is signed in on this device, whether the gate is on,
 * and how many idle minutes before the screen locks (STAFF_IDLE_MINUTES,
 * 0 = never). The session cookie is httpOnly, so the browser asks here.
 */
import { NextRequest, NextResponse } from 'next/server';
import { STAFF_COOKIE, staffGateOn, verifyStaffSession } from '@/lib/staffSession';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    const s = await verifyStaffSession(req.cookies.get(STAFF_COOKIE)?.value);
    const idle = Number(process.env.STAFF_IDLE_MINUTES ?? '20');
    return NextResponse.json({
        gate: staffGateOn(),
        idleMinutes: Number.isFinite(idle) && idle >= 0 ? idle : 20,
        staff: s ? { name: s.n, role: s.r, since: s.iat ?? null } : null
    }, { headers: { 'Cache-Control': 'no-store' } });
}
