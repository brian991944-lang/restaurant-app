import createMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { routing } from './i18n/routing';
import { STAFF_COOKIE, staffGateOn, verifyStaffSession } from './lib/staffSession';

const intl = createMiddleware(routing);

// Pages that open without a staff code: the code screen itself and the admin
// phone's lock page (it runs its own fingerprint / password unlock, which
// signs a manager session — lib/staffPin.ts setAdminStaffCookie).
const OPEN = /^\/(es|en)\/(entrar|admin)(\/|$)/;

/**
 * Staff gate (STAFF_GATE=on): every app page, and every server action posted
 * from one, needs a signed staff session. Off, the app behaves as before.
 *
 * Machine routes are untouched: /api/* (cron with CRON_SECRET, Toast/QBO/GBP
 * syncs, public menu and reviews) and the customer menu at /menu are outside
 * this matcher.
 */
export default async function middleware(req: NextRequest) {
    const { pathname, search } = req.nextUrl;
    const m = pathname.match(/^\/(es|en)(\/|$)/);
    // Server actions are checked even on the open pages: the layout's actions
    // can be posted to any page, the code screen included.
    const isAction = req.headers.has('next-action');
    if (m && staffGateOn() && (isAction || !OPEN.test(pathname))) {
        const session = await verifyStaffSession(req.cookies.get(STAFF_COOKIE)?.value);
        if (!session) {
            // A server action (or any non-GET) gets a plain 401 instead of a page.
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                return new NextResponse('Staff code required', { status: 401 });
            }
            const url = req.nextUrl.clone();
            url.pathname = `/${m[1]}/entrar`;
            url.search = `?next=${encodeURIComponent(pathname + search)}`;
            return NextResponse.redirect(url);
        }
    }
    return intl(req);
}

export const config = {
    // Match only internationalized pathnames. '/admin' is the Admin install's
    // start_url (public/admin-manifest.webmanifest); it gets the same locale
    // redirect as '/'.
    matcher: ['/', '/admin', '/(es|en)/:path*']
};
