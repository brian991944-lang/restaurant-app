/**
 * Signed staff session cookie — who is using this device right now.
 *
 * The cookie is `<payload>.<signature>`: payload is base64url JSON
 * { g: toast employee guid, n: name, r: role, exp: unix seconds }, signature is
 * HMAC-SHA256 over the payload with STAFF_SESSION_SECRET. The server signs it
 * at /api/staff/login and the middleware checks it on every page and server
 * action, so unlike the old `fusionista_admin=true` cookie it cannot be typed
 * into DevTools.
 *
 * Web Crypto only (no node:crypto), so the same code runs in the middleware.
 * Env is read inside the functions, never at module scope.
 */

export const STAFF_COOKIE = 'fusionista_staff';

export type StaffRole = 'kitchen' | 'salon' | 'manager';
export const STAFF_ROLES: StaffRole[] = ['kitchen', 'salon', 'manager'];

export interface StaffSession {
    g: string;
    n: string;
    r: StaffRole;
    exp: number;
    /** When it was signed (unix seconds). Lets a stale page end only its own session. Older cookies lack it. */
    iat?: number;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
    const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

async function key(): Promise<CryptoKey | null> {
    const secret = process.env.STAFF_SESSION_SECRET;
    if (!secret || secret.length < 16) return null;
    return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signStaffSession(s: StaffSession): Promise<string> {
    const k = await key();
    if (!k) throw new Error('STAFF_SESSION_SECRET is not set');
    const payload = b64url(enc.encode(JSON.stringify({ ...s, iat: s.iat ?? Math.floor(Date.now() / 1000) })));
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(payload)));
    return `${payload}.${b64url(sig)}`;
}

/** The session if the cookie is genuine and not expired, otherwise null. */
export async function verifyStaffSession(token: string | undefined | null): Promise<StaffSession | null> {
    if (!token) return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const k = await key();
    if (!k) return null;
    const payload = token.slice(0, dot);
    try {
        const sig = fromB64url(token.slice(dot + 1));
        const ok = await crypto.subtle.verify('HMAC', k, sig as BufferSource, enc.encode(payload));
        if (!ok) return null;
        const s = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as StaffSession;
        if (typeof s?.g !== 'string' || typeof s?.n !== 'string' || !STAFF_ROLES.includes(s.r)) return null;
        if (typeof s.exp !== 'number' || s.exp * 1000 <= Date.now()) return null;
        return s;
    } catch {
        return null;
    }
}

/** The gate is off until STAFF_GATE=on, so codes can be set up before anyone is locked out. */
export function staffGateOn(): boolean {
    return process.env.STAFF_GATE === 'on';
}
