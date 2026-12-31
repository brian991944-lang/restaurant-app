/**
 * POST /api/prep/task — Completar, Deshacer and Borrar on the prep list.
 *
 * The prep list used to call these as server actions. A server action gives the
 * tablet no status code, no time limit and no reason when it fails, and it waits
 * behind any other action still pending on the page; a save that never came back
 * froze the row (Pesto Dec 19, Pollo Chaufa Dec 29). A plain request can be timed
 * out, retried (every action here is safe to repeat) and answers 401 when the
 * staff code is needed, so the tablet can send the cook to the code screen.
 *
 * /api is outside the staff-gate middleware, so the gate is checked here.
 */
import { NextRequest, NextResponse } from 'next/server';
import { STAFF_COOKIE, staffGateOn, verifyStaffSession } from '@/lib/staffSession';
import prisma from '@/lib/prisma';
import { completePrepTask, undoPrepTask, deletePrepAssignment } from '@/app/actions/prepSchedule';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const str = (v: unknown, max = 64) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);

export async function POST(req: NextRequest) {
    let body: Record<string, unknown>;
    try {
        body = await req.json();
    } catch {
        return json({ success: false, error: 'BAD_REQUEST' }, 400);
    }
    const action = body?.action;

    // A failure the tablet saw (timeout, no network…): written to the logs so the next one has a cause.
    if (action === 'log') {
        const where = str(body.where, 80) ?? '?';
        const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : '?';
        console.error(`[prep client failure] ${where}: ${reason} (ua: ${(req.headers.get('user-agent') ?? '').slice(0, 120)})`);
        return json({ success: true });
    }

    if (staffGateOn()) {
        const raw = req.cookies.get(STAFF_COOKIE)?.value;
        const session = await verifyStaffSession(raw);
        if (!session) {
            // Say why, so a 401 the tablet doesn't expect can be traced (cookie names only, never values).
            const names = req.cookies.getAll().map(c => c.name).join(',');
            console.error(`[prep gate 401] ${String(action)}: staff cookie ${raw ? `present (${raw.length} chars) but not accepted` : 'missing'}; cookies [${names}]`);
            return json({ success: false, error: raw ? 'STAFF_CODE_INVALID' : 'STAFF_CODE_MISSING' }, 401);
        }
    }

    const ingredientId = str(body.ingredientId);
    const assignmentId = str(body.assignmentId);
    const amount = typeof body.amount === 'number' && Number.isFinite(body.amount) ? body.amount : NaN;

    if (action === 'complete') {
        const userIds = Array.isArray(body.userIds) ? body.userIds.filter((u): u is string => !!str(u)) : [];
        const note = typeof body.note === 'string' ? body.note.slice(0, 200) : undefined;
        if (!ingredientId || !(amount >= 0) || userIds.length === 0) return json({ success: false, error: 'BAD_REQUEST' }, 400);
        const res = await completePrepTask(ingredientId, amount, userIds, assignmentId, note);
        if (!res.success) console.error(`[prep complete] ${ingredientId} ${assignmentId ?? '-'}: ${res.error}`);
        return json(res, res.success ? 200 : 500);
    }
    if (action === 'undo') {
        if (!ingredientId || !(amount >= 0)) return json({ success: false, error: 'BAD_REQUEST' }, 400);
        const res = await undoPrepTask(ingredientId, amount, assignmentId);
        if (!res.success) console.error(`[prep undo] ${ingredientId} ${assignmentId ?? '-'}: ${res.error}`);
        return json(res, res.success ? 200 : 500);
    }
    if (action === 'delete') {
        if (!assignmentId) return json({ success: false, error: 'BAD_REQUEST' }, 400);
        const res = await deletePrepAssignment(assignmentId);
        if (res.success) return json({ success: true });
        // Already gone (a repeat after a lost answer) counts as done.
        const still = await prisma.prepAssignment.findUnique({ where: { id: assignmentId }, select: { id: true } });
        if (!still) return json({ success: true });
        console.error(`[prep delete] ${assignmentId}: ${res.error}`);
        return json(res, 500);
    }
    return json({ success: false, error: 'BAD_REQUEST' }, 400);
}
