'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { UserRound } from 'lucide-react';

type Me = { gate: boolean; idleMinutes: number; staff: { name: string; role: string; since?: number | null } | null };

const localeOf = (p: string) => p.match(/^\/(en|es)(\/|$)/)?.[1] ?? 'es';

/**
 * Sidebar strip: who is signed in, a "switch user" button, and the idle lock.
 * Shows nothing while the staff gate is off.
 */
export default function StaffBar({ collapsed }: { collapsed?: boolean }) {
    const t = useTranslations('Staff');
    const pathname = usePathname();
    const [me, setMe] = useState<Me | null>(null);
    const lastActive = useRef(Date.now());

    const meRef = useRef<Me | null>(null);
    meRef.current = me;
    const readMe = useCallback(async (): Promise<Me | null> => {
        try {
            const r = await fetch('/api/staff/me', { credentials: 'same-origin', cache: 'no-store' });
            return await r.json() as Me;
        } catch {
            return null;
        }
    }, []);

    useEffect(() => {
        let alive = true;
        readMe().then(d => { if (alive && d) setMe(d); });
        // Back from the background: someone may have signed in meanwhile, so read who it is now.
        const onVisible = () => {
            if (document.visibilityState !== 'visible') return;
            readMe().then(d => {
                if (!alive || !d) return;
                const before = meRef.current?.staff;
                if (d.staff && (d.staff.since !== before?.since || d.staff.name !== before?.name)) lastActive.current = Date.now();
                setMe(d);
            });
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => { alive = false; document.removeEventListener('visibilitychange', onVisible); };
    }, [readMe]);

    // 'switch' (the button) always ends the session. 'idle' ends only the session this page knew:
    // the server keeps a newer one that someone started on this device meanwhile.
    const signOut = useCallback(async (reason: 'idle' | 'switch' = 'switch') => {
        const staff = meRef.current?.staff;
        try {
            const r = await fetch('/api/staff/logout', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason, since: staff?.since ?? null, name: staff?.name ?? null }),
            });
            const out = await r.json().catch(() => null) as { kept?: boolean } | null;
            if (reason === 'idle' && out?.kept) {
                // A newer session is live on this device: show it instead of locking the screen.
                window.location.reload();
                return;
            }
        } catch { }
        sessionStorage.setItem('isAdmin', 'false');
        const here = window.location.pathname + window.location.search;
        window.location.replace(`/${localeOf(here)}/entrar?next=${encodeURIComponent(here)}`);
    }, []);

    // Idle lock: no touch, click or key for idleMinutes → back to the code screen.
    useEffect(() => {
        if (!me?.gate || !me.staff || !me.idleMinutes) return;
        const bump = () => { lastActive.current = Date.now(); };
        const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
        events.forEach(e => window.addEventListener(e, bump, { passive: true }));
        const limit = me.idleMinutes * 60 * 1000;
        const timer = setInterval(() => { if (Date.now() - lastActive.current >= limit) signOut('idle'); }, 15000);
        return () => { events.forEach(e => window.removeEventListener(e, bump)); clearInterval(timer); };
    }, [me, signOut, pathname]);

    if (!me?.gate || !me.staff) return null;
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0.6rem 0.75rem', borderRadius: 12, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}>
            <UserRound size={18} style={{ flexShrink: 0, color: 'var(--text-secondary)' }} />
            {!collapsed && (
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)', fontWeight: 500 }}>
                    {me.staff.name}
                </span>
            )}
            <button type="button" onClick={() => signOut('switch')} style={{ background: 'transparent', color: 'var(--text-secondary)', fontSize: '0.8rem', textDecoration: 'underline', textUnderlineOffset: 3, whiteSpace: 'nowrap' }}>
                {collapsed ? t('switch_short') : t('switch_user')}
            </button>
        </div>
    );
}
