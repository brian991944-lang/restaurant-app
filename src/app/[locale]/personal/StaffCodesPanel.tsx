'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import PinPad from '@/components/staff/PinPad';
import { getStaffCodes, removeStaffCode, saveStaffCode, setStaffRole, type StaffCodeRow } from '@/app/actions/staffPins';
import type { StaffRole } from '@/lib/staffSession';

const ROLES: StaffRole[] = ['kitchen', 'salon', 'manager'];

export default function StaffCodesPanel() {
    const t = useTranslations('Staff');
    const [rows, setRows] = useState<StaffCodeRow[] | null>(null);
    const [toastError, setToastError] = useState(false);
    const [editing, setEditing] = useState<StaffCodeRow | null>(null);

    const load = useCallback(async () => {
        try {
            const r = await getStaffCodes();
            setRows(r.rows);
            setToastError(!!r.toastError);
        } catch {
            setRows([]);
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const withCode = rows?.filter(r => r.hasCode && !r.gone).length ?? 0;

    return (
        <div style={{ padding: '1.5rem', maxWidth: 900, margin: '0 auto' }}>
            <h1 style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>{t('codes_title')}</h1>
            <p style={{ color: 'var(--text-secondary)', marginTop: 8 }}>{t('codes_help')}</p>
            {toastError && <p style={{ color: 'var(--danger)' }}>{t('toast_error')}</p>}
            {rows && <p style={{ color: 'var(--text-secondary)' }}>{t('codes_count', { done: withCode, total: rows.filter(r => !r.gone).length })}</p>}
            {!rows ? <p style={{ color: 'var(--text-secondary)' }}>…</p> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
                    {rows.map(r => (
                        <div key={r.guid} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '0.75rem 1rem', borderRadius: 12, background: 'var(--bg-secondary)', border: '1px solid var(--border)', flexWrap: 'wrap' }}>
                            <div style={{ flex: 1, minWidth: 160 }}>
                                <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{r.name}</div>
                                <div style={{ fontSize: '0.8rem', color: r.gone ? 'var(--danger)' : 'var(--text-secondary)' }}>
                                    {r.gone ? t('gone') : (r.jobTitles.join(', ') || '—')}
                                    {' · '}
                                    {r.hasCode ? t('has_code') : t('no_code')}
                                </div>
                            </div>
                            {r.hasCode && (
                                <select value={r.role} onChange={async e => { await setStaffRole(r.guid, e.target.value as StaffRole); load(); }}
                                    style={{ padding: '0.5rem', borderRadius: 8 }}>
                                    {ROLES.map(role => <option key={role} value={role}>{t(`role_${role}`)}</option>)}
                                </select>
                            )}
                            {!r.gone && (
                                <button type="button" className={r.hasCode ? 'btn-secondary' : 'btn-primary'} onClick={() => setEditing(r)}
                                    style={{ padding: '0.5rem 1rem', borderRadius: 10 }}>
                                    {r.hasCode ? t('change_code') : t('set_code')}
                                </button>
                            )}
                            {r.hasCode && (
                                <button type="button" className="btn-secondary" onClick={async () => { if (confirm(t('remove_confirm', { name: r.name }))) { await removeStaffCode(r.guid); load(); } }}
                                    style={{ padding: '0.5rem 1rem', borderRadius: 10 }}>
                                    {t('remove_code')}
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}
            {editing && <CodeModal row={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
        </div>
    );
}

/** Two steps on the same pad: type the code, then type it again. */
function CodeModal({ row, onClose, onSaved }: { row: StaffCodeRow; onClose: () => void; onSaved: () => void }) {
    const t = useTranslations('Staff');
    const [first, setFirst] = useState<string | null>(null);
    const [pin, setPin] = useState('');
    const [role, setRole] = useState<StaffRole>(row.role);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const next = async () => {
        if (pin.length < 4 || busy) return;
        if (first === null) { setFirst(pin); setPin(''); setError(null); return; }
        if (pin !== first) { setFirst(null); setPin(''); setError(t('codes_dont_match')); return; }
        setBusy(true);
        const res = await saveStaffCode({ guid: row.guid, name: row.name, pin, role });
        setBusy(false);
        if (res.ok) { onSaved(); return; }
        setFirst(null); setPin('');
        setError(res.error === 'TAKEN' ? t('code_taken') : t('bad_code'));
    };

    return (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
            <div style={{ background: 'var(--bg-primary)', borderRadius: 20, padding: 24, width: '100%', maxWidth: 380, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
                <div style={{ textAlign: 'center' }}>
                    <div style={{ fontWeight: 700, fontSize: '1.2rem', color: 'var(--text-primary)' }}>{row.name}</div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{first === null ? t('type_toast_code') : t('type_again')}</div>
                </div>
                <PinPad value={pin} onChange={v => { setPin(v); setError(null); }} disabled={busy} />
                <div style={{ minHeight: 20, color: 'var(--danger)', fontWeight: 500, textAlign: 'center' }}>{error}</div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)' }}>
                    {t('role_label')}
                    <select value={role} onChange={e => setRole(e.target.value as StaffRole)} style={{ padding: '0.4rem', borderRadius: 8 }}>
                        {ROLES.map(r => <option key={r} value={r}>{t(`role_${r}`)}</option>)}
                    </select>
                </label>
                <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                    <button type="button" className="btn-secondary" onClick={onClose} style={{ flex: 1, padding: '0.8rem', borderRadius: 12 }}>{t('cancel')}</button>
                    <button type="button" className="btn-primary" onClick={next} disabled={busy || pin.length < 4} style={{ flex: 1, padding: '0.8rem', borderRadius: 12 }}>
                        {first === null ? t('next') : t('save')}
                    </button>
                </div>
            </div>
        </div>
    );
}
