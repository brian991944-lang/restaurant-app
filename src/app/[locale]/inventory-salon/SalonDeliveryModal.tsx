'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { PackagePlus } from 'lucide-react';
import { addSalonDeliveries } from '@/app/actions/salonDelivery';
import { salonTabOf, type SalonTab } from '@/lib/salon/tabs';
import SalonTabs from './SalonTabs';

export type SalonDeliveryItem = {
    ingredientId: string;
    name: string;
    group: string;
    /** Live total right now. */
    current: number;
};

/** '' → not typed; otherwise a whole number > 0, or null when it is not one. */
function parseQty(raw: string): number | null | undefined {
    const v = raw.trim();
    if (v === '') return undefined;
    return /^\d{1,5}$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

/** What arrived: added on top of the current stock, no count needed. */
export default function SalonDeliveryModal({ items, initialTab = 'drinks', onClose, onSaved }: {
    items: SalonDeliveryItem[];
    initialTab?: SalonTab;
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const t = useTranslations('SalonDelivery');
    const [qty, setQty] = useState<Record<string, string>>({});
    const [tab, setTab] = useState<SalonTab>(initialTab);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<{ name: string; quantity: number }[] | null>(null);

    const entries = items.map(item => ({ item, q: parseQty(qty[item.ingredientId] ?? '') }));
    const typed = entries.filter(e => e.q !== undefined);
    const hasInvalid = typed.some(e => e.q === null);
    const counts: Record<SalonTab, number> = {
        drinks: items.filter(i => salonTabOf(i.group) === 'drinks').length,
        kitchen: items.filter(i => salonTabOf(i.group) === 'kitchen').length
    };
    const shown = entries
        .filter(e => salonTabOf(e.item.group) === tab)
        .sort((a, b) => a.item.group.localeCompare(b.item.group, 'es') || a.item.name.localeCompare(b.item.name, 'es'));

    const handleSave = async () => {
        if (typed.length === 0 || hasInvalid || saving) return;
        setSaving(true);
        setError(null);
        try {
            const lines = typed.map(e => ({ ingredientId: e.item.ingredientId, quantity: e.q as number }));
            const result = await addSalonDeliveries(lines);
            if (!result.success) {
                setError(t(`err_${result.code}`));
                return;
            }
            setDone(typed.map(e => ({ name: e.item.name, quantity: e.q as number })));
            await onSaved();
        } catch {
            setError(t('err_FAILED'));
        } finally {
            setSaving(false);
        }
    };

    const head = {
        padding: '0.6rem 0.75rem', fontWeight: 500, fontSize: '0.9rem', color: 'var(--text-secondary)',
        position: 'sticky' as const, top: 0, zIndex: 2, background: 'var(--bg-secondary)',
        boxShadow: 'inset 0 -1px 0 var(--border)'
    };
    const cell = { padding: '0.6rem 0.75rem', fontSize: '1.05rem' };
    const buttonBase = {
        display: 'flex', alignItems: 'center', gap: '0.6rem', borderRadius: '8px', padding: '0.8rem 1.3rem',
        minHeight: '52px', fontSize: '1.05rem', fontWeight: 600
    };
    const secondary = { ...buttonBase, background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)', cursor: 'pointer' };

    return (
        <div
            onClick={() => { if (!saving) onClose(); }}
            style={{
                position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.5)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem'
            }}
        >
            <div
                onClick={e => e.stopPropagation()}
                className="glass-panel"
                style={{
                    background: 'var(--bg-primary)',
                    padding: '2rem', maxWidth: '720px', width: '100%', maxHeight: '90vh', overflowY: 'auto',
                    display: 'flex', flexDirection: 'column', gap: '1.25rem'
                }}
            >
                <h3 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    <PackagePlus size={24} />
                    {t('title')}
                </h3>

                {done ? (
                    <>
                        <p style={{ margin: 0, color: 'var(--success)', fontSize: '1.1rem', fontWeight: 600 }}>{t('saved')}</p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            {done.map(d => (
                                <div key={d.name} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', fontSize: '1rem' }}>
                                    <span style={{ color: 'var(--text-primary)' }}>{d.name}</span>
                                    <strong style={{ color: 'var(--success)' }}>+{d.quantity}</strong>
                                </div>
                            ))}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button onClick={onClose} className="btn-primary" style={buttonBase}>{t('close')}</button>
                        </div>
                    </>
                ) : (
                    <>
                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>{t('hint')}</p>
                        <SalonTabs value={tab} onChange={setTab} counts={counts} />
                        <div style={{ overflow: 'auto', maxHeight: '50vh' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr>
                                        <th style={{ ...head, textAlign: 'left' }}>{t('colItem')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colNow')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colArrived')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colAfter')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {shown.map(({ item, q }) => (
                                        <tr key={item.ingredientId} style={{ borderBottom: '1px solid var(--border)' }}>
                                            <td style={{ ...cell, color: 'var(--text-primary)' }}>{item.name}</td>
                                            <td style={{ ...cell, textAlign: 'right' }}>{item.current}</td>
                                            <td style={{ ...cell, textAlign: 'right' }}>
                                                <input
                                                    type="text" inputMode="numeric" value={qty[item.ingredientId] ?? ''} disabled={saving}
                                                    aria-label={`${item.name} — ${t('colArrived')}`}
                                                    onChange={ev => setQty(prev => ({ ...prev, [item.ingredientId]: ev.target.value }))}
                                                    style={{
                                                        width: '5.5rem', minHeight: '48px', padding: '0.5rem 0.6rem', borderRadius: '8px', fontSize: '1.1rem',
                                                        textAlign: 'right', background: 'rgba(255,255,255,0.05)', color: 'var(--text-primary)',
                                                        border: `1px solid ${q === null ? 'var(--danger)' : 'var(--border)'}`
                                                    }}
                                                />
                                            </td>
                                            <td style={{ ...cell, textAlign: 'right', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                {typeof q === 'number' ? item.current + q : '—'}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {hasInvalid && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{t('err_BAD_QTY')}</p>}
                        {error && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{error}</p>}

                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
                            <button onClick={onClose} disabled={saving} className="btn-secondary" style={secondary}>{t('cancel')}</button>
                            <button
                                onClick={handleSave}
                                disabled={typed.length === 0 || hasInvalid || saving}
                                className="btn-primary"
                                style={{ ...buttonBase, opacity: typed.length === 0 || hasInvalid || saving ? 0.5 : 1, cursor: typed.length === 0 || hasInvalid || saving ? 'not-allowed' : 'pointer' }}
                            >
                                {saving ? t('saving') : t('save')}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
