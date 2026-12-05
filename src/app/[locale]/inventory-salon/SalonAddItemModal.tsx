'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { createSalonItem } from '@/app/actions/salonItems';

/** '' → 0; otherwise a whole number ≥ 0, or null when it is not one. */
function parseQty(raw: string): number | null {
    const v = raw.trim();
    if (v === '') return 0;
    return /^\d{1,5}$/.test(v) ? Number(v) : null;
}

/** Add a product Toast does not sell (supplies and the like) to the Salón list. */
export default function SalonAddItemModal({ groups, onClose, onSaved }: {
    groups: string[];
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const t = useTranslations('SalonItems');
    const [name, setName] = useState('');
    const [group, setGroup] = useState(groups[0] ?? '');
    const [front, setFront] = useState('');
    const [bodega, setBodega] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [added, setAdded] = useState<string[]>([]);

    const qtyFront = parseQty(front);
    const qtyBodega = parseQty(bodega);
    const canSave = name.trim() !== '' && group.trim() !== '' && qtyFront !== null && qtyBodega !== null && !saving;

    const handleSave = async () => {
        if (!canSave || qtyFront === null || qtyBodega === null) return;
        setSaving(true);
        setError(null);
        try {
            const result = await createSalonItem({ name, salonGroup: group, qtyFront, qtyBodega });
            if (!result.success) {
                setError(t(`err_${result.code}`));
                return;
            }
            // Stay open with the group kept: supplies are usually added a few at a time.
            setAdded(prev => [...prev, name.trim()]);
            setName('');
            setFront('');
            setBodega('');
            await onSaved();
        } catch {
            setError(t('err_FAILED'));
        } finally {
            setSaving(false);
        }
    };

    const label = { display: 'flex', flexDirection: 'column' as const, gap: '0.4rem', fontSize: '0.95rem', color: 'var(--text-secondary)' };
    const input = {
        minHeight: '48px', padding: '0.5rem 0.75rem', borderRadius: '8px', fontSize: '1.1rem',
        background: 'rgba(255,255,255,0.05)', color: 'var(--text-primary)', border: '1px solid var(--border)'
    };
    const buttonBase = {
        display: 'flex', alignItems: 'center', gap: '0.6rem', borderRadius: '8px', padding: '0.8rem 1.3rem',
        minHeight: '52px', fontSize: '1.05rem', fontWeight: 600
    };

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
                    padding: '2rem', maxWidth: '560px', width: '100%', maxHeight: '90vh', overflowY: 'auto',
                    display: 'flex', flexDirection: 'column', gap: '1.25rem'
                }}
            >
                <h3 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    <Plus size={24} />
                    {t('title')}
                </h3>
                <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>{t('hint')}</p>

                <label style={label}>
                    {t('name')}
                    <input type="text" value={name} maxLength={80} disabled={saving} onChange={e => setName(e.target.value)} style={input} />
                </label>
                <label style={label}>
                    {t('group')}
                    <input type="text" value={group} maxLength={40} disabled={saving} list="salon-add-item-groups" onChange={e => setGroup(e.target.value)} style={input} />
                    <datalist id="salon-add-item-groups">
                        {groups.map(g => <option key={g} value={g} />)}
                    </datalist>
                </label>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                    <label style={{ ...label, flex: 1, minWidth: '8rem' }}>
                        {t('front')}
                        <input type="text" inputMode="numeric" value={front} placeholder="0" disabled={saving} onChange={e => setFront(e.target.value)}
                            style={{ ...input, borderColor: qtyFront === null ? 'var(--danger)' : 'var(--border)' }} />
                    </label>
                    <label style={{ ...label, flex: 1, minWidth: '8rem' }}>
                        {t('bodega')}
                        <input type="text" inputMode="numeric" value={bodega} placeholder="0" disabled={saving} onChange={e => setBodega(e.target.value)}
                            style={{ ...input, borderColor: qtyBodega === null ? 'var(--danger)' : 'var(--border)' }} />
                    </label>
                </div>

                {(qtyFront === null || qtyBodega === null) && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{t('err_BAD_QTY')}</p>}
                {error && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{error}</p>}
                {added.length > 0 && (
                    <p style={{ margin: 0, color: 'var(--success)', fontSize: '1rem' }}>{t('added', { names: added.join(', ') })}</p>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <button onClick={onClose} disabled={saving} className="btn-secondary"
                        style={{ ...buttonBase, background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                        {added.length > 0 ? t('done') : t('cancel')}
                    </button>
                    <button onClick={handleSave} disabled={!canSave} className="btn-primary"
                        style={{ ...buttonBase, opacity: canSave ? 1 : 0.5, cursor: canSave ? 'pointer' : 'not-allowed' }}>
                        {saving ? t('saving') : t('save')}
                    </button>
                </div>
            </div>
        </div>
    );
}
