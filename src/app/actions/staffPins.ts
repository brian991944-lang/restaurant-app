'use server';

/**
 * Staff tablet codes (Management → Códigos del personal). Admin only.
 *
 * Toast does not hand out POS passcodes over its API, so a manager opens this
 * screen, picks the worker and gives them the tablet: the worker types the code
 * they use on Toast, twice. Nothing checks it against Toast — it is simply the
 * code they chose to type, kept only as an HMAC (lib/staffPin.ts).
 */
import prisma from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { isAdminSession } from '@/lib/adminGuard';
import { fetchToastStaff } from '@/lib/toast/client';
import { hashPin, PIN_PATTERN, roleFromJobTitles } from '@/lib/staffPin';
import { STAFF_ROLES, type StaffRole } from '@/lib/staffSession';

export interface StaffCodeRow {
    guid: string;
    name: string;
    jobTitles: string[];
    role: StaffRole;
    hasCode: boolean;
    lastLoginAt: string | null;
    /** Has a code here but is no longer an active Toast employee. */
    gone: boolean;
}

export async function getStaffCodes(): Promise<{ rows: StaffCodeRow[]; toastError?: boolean }> {
    if (!(await isAdminSession())) throw new Error('forbidden');
    const pins = await prisma.staffPin.findMany();
    const byGuid = new Map(pins.map(p => [p.toastEmployeeGuid, p]));
    let toast: Awaited<ReturnType<typeof fetchToastStaff>> = [];
    let toastError = false;
    try { toast = await fetchToastStaff(); } catch { toastError = true; }
    if (toastError) {
        // Toast unreachable (or no API secret on this deploy): fall back to the
        // payroll staff rows that already carry a Toast employee GUID.
        const local = await prisma.employeeRate.findMany({
            where: { toastEmployeeGuid: { not: null }, isHidden: false },
            select: { toastEmployeeGuid: true, toastName: true, employeeName: true, department: true, cloverRole: true }
        });
        toast = local
            .filter(r => r.toastEmployeeGuid)
            .map(r => ({
                guid: r.toastEmployeeGuid as string,
                name: (r.toastName || r.employeeName || 'Staff').trim(),
                jobTitles: [r.cloverRole || (r.department === 'SALON' ? 'Server' : 'Kitchen')]
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    const rows: StaffCodeRow[] = toast.map(e => {
        const p = byGuid.get(e.guid);
        return {
            guid: e.guid,
            name: e.name,
            jobTitles: e.jobTitles,
            role: (p?.role as StaffRole) ?? roleFromJobTitles(e.jobTitles),
            hasCode: !!p,
            lastLoginAt: p?.lastLoginAt?.toISOString() ?? null,
            gone: false
        };
    });
    if (!toastError) {
        const active = new Set(toast.map(e => e.guid));
        for (const p of pins) {
            if (!active.has(p.toastEmployeeGuid)) {
                rows.push({ guid: p.toastEmployeeGuid, name: p.name, jobTitles: [], role: p.role as StaffRole, hasCode: true, lastLoginAt: p.lastLoginAt?.toISOString() ?? null, gone: true });
            }
        }
    } else {
        const listed = new Set(toast.map(e => e.guid));
        for (const p of pins) if (!listed.has(p.toastEmployeeGuid)) rows.push({ guid: p.toastEmployeeGuid, name: p.name, jobTitles: [], role: p.role as StaffRole, hasCode: true, lastLoginAt: p.lastLoginAt?.toISOString() ?? null, gone: false });
    }
    return { rows, toastError };
}

export async function saveStaffCode(input: { guid: string; name: string; pin: string; role: StaffRole }): Promise<{ ok: true } | { ok: false; error: 'BAD_PIN' | 'TAKEN' | 'BAD_ROLE' }> {
    if (!(await isAdminSession())) throw new Error('forbidden');
    const pin = String(input.pin || '').trim();
    if (!PIN_PATTERN.test(pin)) return { ok: false, error: 'BAD_PIN' };
    if (!STAFF_ROLES.includes(input.role)) return { ok: false, error: 'BAD_ROLE' };
    const pinHash = hashPin(pin);
    const owner = await prisma.staffPin.findUnique({ where: { pinHash } });
    if (owner && owner.toastEmployeeGuid !== input.guid) return { ok: false, error: 'TAKEN' };
    const name = String(input.name || '').trim().slice(0, 80) || 'Staff';
    await prisma.staffPin.upsert({
        where: { toastEmployeeGuid: input.guid },
        create: { toastEmployeeGuid: input.guid, name, pinHash, role: input.role },
        update: { name, pinHash, role: input.role }
    });
    revalidatePath('/[locale]/personal', 'page');
    return { ok: true };
}

export async function setStaffRole(guid: string, role: StaffRole): Promise<{ ok: boolean }> {
    if (!(await isAdminSession())) throw new Error('forbidden');
    if (!STAFF_ROLES.includes(role)) return { ok: false };
    await prisma.staffPin.updateMany({ where: { toastEmployeeGuid: guid }, data: { role } });
    revalidatePath('/[locale]/personal', 'page');
    return { ok: true };
}

export async function removeStaffCode(guid: string): Promise<{ ok: boolean }> {
    if (!(await isAdminSession())) throw new Error('forbidden');
    await prisma.staffPin.deleteMany({ where: { toastEmployeeGuid: guid } });
    revalidatePath('/[locale]/personal', 'page');
    return { ok: true };
}
