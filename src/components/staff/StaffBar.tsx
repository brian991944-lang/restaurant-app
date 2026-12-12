'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { UserRound } from 'lucide-react';

type Me = { gate: boolean; idleMinutes: number; staff: { name: string; role: string } | null };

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

    useEffect(() => {
        let alive = true;
        fetch('/api/staff/me', { credentials: 'same-origin', cache: 'no-store' })
            .then(r => r.json()).then(d => { if (alive) setMe(d); }).catch(() => { });
        return () => { alive = false; };
    }, []);

    const signOut = useCallback(async () => {
        try { await fetch('/api/staff/logout', { method: 'POST', credentials: 'same-origin' }); } catch { }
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
        const timer = setInterval(() => { if (Date.now() - lastActive.current >= limit) signOut(); }, 15000);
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
            <button type="button" onClick={signOut} style={{ background: 'transparent', color: 'var(--text-secondary)', fontSize: '0.8rem', textDecoration: 'underline', textUnderlineOffset: 3, whiteSpace: 'nowrap' }}>
                {collapsed ? t('switch_short') : t('switch_user')}
            </button>
        </div>
    );
}
