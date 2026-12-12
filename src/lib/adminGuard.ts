import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { STAFF_COOKIE, staffGateOn, verifyStaffSession } from '@/lib/staffSession';

// Server-side counterpart of the client AdminContext guard.
// AdminContext sets the `fusionista_admin` cookie when the admin unlocks
// the sidebar, and clears it on "Exit Admin" — API routes that back
// admin-only pages check it here.
//
// With the staff gate on (STAFF_GATE=on) the cookie alone is not enough: the
// request must also carry a signed staff session whose role is manager
// (lib/staffSession.ts). That cookie is signed by the server, so a worker who
// types `fusionista_admin=true` into DevTools still gets no Admin.
async function managerOk(token: string | undefined): Promise<boolean> {
    if (!staffGateOn()) return true;
    const s = await verifyStaffSession(token);
    return s?.r === 'manager';
}

export async function isAdminRequest(req: NextRequest): Promise<boolean> {
    if (req.cookies.get('fusionista_admin')?.value !== 'true') return false;
    return managerOk(req.cookies.get(STAFF_COOKIE)?.value);
}

// Server-action counterpart of isAdminRequest. Server actions receive no
// NextRequest, so the same cookies are read through next/headers instead.
export async function isAdminSession(): Promise<boolean> {
    const store = await cookies();
    if (store.get('fusionista_admin')?.value !== 'true') return false;
    return managerOk(store.get(STAFF_COOKIE)?.value);
}
