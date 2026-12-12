/**
 * Server-only helpers for staff tablet codes (see StaffPin in the schema).
 * Env is read inside the functions, never at module scope.
 */
import { createHmac } from 'crypto';
import { cookies } from 'next/headers';
import { BUSINESS_DAY_CUTOVER_HOUR, getNextBusinessDate, nyWallToUtc } from '@/lib/businessDay';
import { signStaffSession, STAFF_COOKIE, verifyStaffSession, type StaffRole, type StaffSession } from '@/lib/staffSession';

/** Codes are digits only, like Toast's POS passcodes. */
/** Toast POS access codes are 3 to 8 digits. */
export const PIN_MIN = 3;
export const PIN_MAX = 8;
export const PIN_PATTERN = /^\d{3,8}$/;

export function hashPin(pin: string): string {
    const secret = process.env.STAFF_PIN_SECRET;
    if (!secret || secret.length < 16) throw new Error('STAFF_PIN_SECRET is not set');
    return createHmac('sha256', secret).update(`fusionista-pin:${pin}`).digest('hex');
}

/**
 * When a session started now ends: the next 5 AM ET business-day cutover, the
 * same line the rest of the app uses for "end of the night". A worker who
 * signs in at 4 PM is signed out at 5 AM; one who signs in at 2 AM, at 5 AM.
 */
export function shiftEndsAt(now: Date = new Date()): Date {
    return nyWallToUtc(getNextBusinessDate(now), BUSINESS_DAY_CUTOVER_HOUR);
}

/** Toast job title → suggested role. A manager can change it afterwards. */
export function roleFromJobTitles(titles: string[]): StaffRole {
    const all = titles.join(' | ').toLowerCase();
    if (/manager|gerente|owner|due[ñn]o|admin|supervisor|gm\b/.test(all)) return 'manager';
    if (/server|mesero|mesera|bartender|bar\b|bus|host|runner|cashier|cajer|front|salon|sal[oó]n/.test(all)) return 'salon';
    return 'kitchen';
}

/** The signed-in worker for this request, or null (server actions / RSC). */
export async function currentStaff(): Promise<StaffSession | null> {
    const store = await cookies();
    return verifyStaffSession(store.get(STAFF_COOKIE)?.value);
}

/**
 * The admin password and the admin passkey also open the staff gate, as a
 * manager named "Admin", so the owner is never locked out before codes exist.
 */
export async function setAdminStaffCookie(res: { cookies: { set: (name: string, value: string, opts: Record<string, unknown>) => unknown } }): Promise<void> {
    if (!process.env.STAFF_SESSION_SECRET) return;
    const exp = shiftEndsAt();
    const token = await signStaffSession({ g: 'admin', n: 'Admin', r: 'manager', exp: Math.floor(exp.getTime() / 1000) });
    res.cookies.set(STAFF_COOKIE, token, { path: '/', expires: exp, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
}
