'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import PinPad from '@/components/staff/PinPad';

/**
 * The worker types the same code they use on Toast. A manager's code also
 * opens Admin: AdminContext reads sessionStorage, so it is set here before the
 * full reload (the server already set the cookie).
 */
export default function EntrarClient({ locale, next }: { locale: 'es' | 'en'; next: string }) {
    const t = useTranslations('Staff');
    const [pin, setPin] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [hello, setHello] = useState<string | null>(null);

    const submit = async () => {
        if (pin.length < 3 || busy) return;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch('/api/staff/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ pin })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data?.ok) {
                const manager = data.role === 'manager';
                sessionStorage.setItem('isAdmin', manager ? 'true' : 'false');
                if (manager) sessionStorage.setItem('adminUnlockedAt', String(Date.now()));
                setHello(data.name);
                setTimeout(() => window.location.replace(next), 700);
                return;
            }
            setPin('');
            setError(res.status === 429 ? t('too_many') : t('wrong_code'));
        } catch {
            setError(t('network_error'));
        }
        setBusy(false);
    };

    return (
        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, padding: 24, background: 'var(--bg-primary)' }}>
            <div style={{ textAlign: 'center' }}>
                <h1 style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>Fusionista</h1>
                <p style={{ color: 'var(--text-secondary)', marginTop: 8 }}>
                    {hello ? t('hello', { name: hello }) : t('enter_code')}
                </p>
            </div>
            <form onSubmit={e => { e.preventDefault(); submit(); }} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 20, width: '100%' }}>
                <PinPad value={pin} onChange={v => { setPin(v); setError(null); }} disabled={busy} />
                <div style={{ minHeight: 22, color: 'var(--danger)', fontWeight: 500 }}>{error}</div>
                <button type="submit" className="btn-primary" disabled={busy || pin.length < 3}
                    style={{ width: '100%', maxWidth: 320, padding: '1rem', borderRadius: 16, fontSize: '1.1rem' }}>
                    {busy ? t('checking') : t('sign_in')}
                </button>
            </form>
            <a href={`/${locale}/admin`} style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', textDecoration: 'underline', textUnderlineOffset: 3 }}>
                {t('admin_link')}
            </a>
        </div>
    );
}
