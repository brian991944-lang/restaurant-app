'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, RotateCcw, Share2, Trash2 } from 'lucide-react';
import {
    addShoppingItem, deleteShoppingItem, getShoppingList, resetShoppingList, updateShoppingItem
} from '@/app/actions/salonShopping';
import { SHOPPING_SECTIONS, type ShoppingItem, type ShoppingSection } from '@/lib/salon/shopping';

const REFRESH_MS = 60 * 1000;

const inputStyle: React.CSSProperties = {
    padding: '0.7rem 0.9rem', minHeight: '52px', fontSize: '1.05rem', borderRadius: '8px',
    color: 'var(--text-primary)', background: 'var(--bg-primary)', border: '1px solid var(--border)'
};

const btnStyle: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: '0.5rem', borderRadius: '8px', padding: '0.8rem 1.2rem',
    minHeight: '52px', fontSize: '1.05rem', fontWeight: 600, cursor: 'pointer'
};

/**
 * Salón > Lista de compras. One shared list for every device: tick what was
 * bought, write how many to get, add or remove items, and send what is still
 * to buy to WhatsApp. `stock` maps a Salón item id to what is on hand now, so
 * items tied to Salón stock show it.
 */
export default function SalonShoppingList({ stock, onCount }: {
    stock: Record<string, number>;
    onCount?: (count: number) => void;
}) {
    const t = useTranslations('SalonShopping');
    const [items, setItems] = useState<ShoppingItem[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});
    const [newName, setNewName] = useState('');
    const [newQty, setNewQty] = useState('');
    const [newSection, setNewSection] = useState<ShoppingSection>('other');
    const [confirmReset, setConfirmReset] = useState(false);

    const load = useCallback(async (quiet = false) => {
        try {
            const list = await getShoppingList();
            setItems(list);
            onCount?.(list.length);
            if (!quiet) setError(null);
        } catch (e) {
            if (!quiet) setError(e instanceof Error ? e.message : String(e));
        } finally {
            setIsLoading(false);
        }
    }, [onCount]);

    useEffect(() => {
        void load();
        const timer = setInterval(() => { void load(true); }, REFRESH_MS);
        const onFocus = () => { void load(true); };
        window.addEventListener('focus', onFocus);
        return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); };
    }, [load]);

    const fail = (code: string) => setError(t(`err_${code}` as 'err_FAILED'));

    const toggle = async (item: ShoppingItem) => {
        // Ticks show at once; a failed save puts the box back.
        setItems(prev => prev.map(i => (i.id === item.id ? { ...i, checked: !item.checked } : i)));
        const result = await updateShoppingItem(item.id, { checked: !item.checked }).catch(() => ({ success: false as const, code: 'FAILED' as const }));
        if (!result.success) {
            setItems(prev => prev.map(i => (i.id === item.id ? { ...i, checked: item.checked } : i)));
            fail(result.code);
        }
    };

    const saveQty = async (item: ShoppingItem) => {
        const draft = qtyDrafts[item.id];
        if (draft === undefined || draft.trim() === (item.qty ?? '')) return;
        const result = await updateShoppingItem(item.id, { qty: draft }).catch(() => ({ success: false as const, code: 'FAILED' as const }));
        if (!result.success) fail(result.code);
        setQtyDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
        await load(true);
    };

    const remove = async (item: ShoppingItem) => {
        setBusy(true);
        const result = await deleteShoppingItem(item.id).catch(() => ({ success: false as const, code: 'FAILED' as const }));
        if (!result.success) fail(result.code);
        await load(true);
        setBusy(false);
    };

    const add = async () => {
        setBusy(true);
        setError(null);
        const result = await addShoppingItem({ name: newName, section: newSection, qty: newQty })
            .catch(() => ({ success: false as const, code: 'FAILED' as const }));
        if (result.success) {
            setNewName('');
            setNewQty('');
        } else {
            fail(result.code);
        }
        await load(true);
        setBusy(false);
    };

    const reset = async () => {
        setBusy(true);
        const result = await resetShoppingList().catch(() => ({ success: false as const, code: 'FAILED' as const }));
        if (!result.success) fail(result.code);
        setConfirmReset(false);
        await load(true);
        setBusy(false);
    };

    const toBuy = items.filter(i => !i.checked);

    const shareText = () => {
        const out = [`*${t('shareTitle')}*`];
        for (const section of SHOPPING_SECTIONS) {
            const rows = toBuy.filter(i => i.section === section);
            if (!rows.length) continue;
            out.push('', `*${t(`section_${section}`)}*`);
            for (const i of rows) out.push(`- ${i.name}${i.qty ? ` (${i.qty})` : ''}`);
        }
        return out.join('\n');
    };

    if (isLoading) {
        return <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem', margin: 0 }}>{t('loading')}</p>;
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                    onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(shareText())}`, '_blank', 'noopener')}
                    disabled={toBuy.length === 0}
                    style={{
                        ...btnStyle, color: '#fff', background: '#25D366', border: '1px solid #1ebe5b',
                        opacity: toBuy.length === 0 ? 0.5 : 1, cursor: toBuy.length === 0 ? 'not-allowed' : 'pointer'
                    }}
                >
                    <Share2 size={20} />
                    {t('shareWhatsApp')}
                </button>
                {!confirmReset ? (
                    <button
                        onClick={() => setConfirmReset(true)}
                        disabled={busy || items.every(i => !i.checked)}
                        className="btn-secondary"
                        style={{
                            ...btnStyle, background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                            opacity: busy || items.every(i => !i.checked) ? 0.5 : 1
                        }}
                    >
                        <RotateCcw size={18} />
                        {t('reset')}
                    </button>
                ) : (
                    <span style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>{t('resetConfirm')}</span>
                        <button onClick={reset} disabled={busy} className="btn-primary" style={btnStyle}>{t('resetYes')}</button>
                        <button
                            onClick={() => setConfirmReset(false)}
                            disabled={busy}
                            style={{ ...btnStyle, background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                        >
                            {t('cancel')}
                        </button>
                    </span>
                )}
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
                    {t('summary', { toBuy: toBuy.length, total: items.length })}
                </span>
            </div>

            {error && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{error}</p>}

            {items.length === 0 && (
                <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>{t('empty')}</p>
            )}

            {SHOPPING_SECTIONS.map(section => {
                const rows = items.filter(i => i.section === section);
                if (!rows.length) return null;
                return (
                    <div key={section} className="glass-panel" style={{ padding: '0.5rem 0' }}>
                        <div style={{ padding: '0.75rem 1.25rem', fontSize: '1.1rem', fontWeight: 700, color: 'var(--accent-primary)' }}>
                            {t(`section_${section}`)}
                        </div>
                        {rows.map(item => (
                            <div
                                key={item.id}
                                style={{
                                    display: 'flex', alignItems: 'center', gap: '0.9rem', flexWrap: 'wrap',
                                    padding: '0.6rem 1.25rem', borderTop: '1px solid var(--border)'
                                }}
                            >
                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', flex: '1 1 220px', cursor: 'pointer', minHeight: '48px' }}>
                                    <input
                                        type="checkbox"
                                        checked={item.checked}
                                        onChange={() => toggle(item)}
                                        aria-label={t('bought')}
                                        style={{ width: '26px', height: '26px', accentColor: 'var(--accent-primary)', flexShrink: 0 }}
                                    />
                                    <span>
                                        <span style={{
                                            fontSize: '1.05rem', fontWeight: 500,
                                            color: item.checked ? 'var(--text-secondary)' : 'var(--text-primary)',
                                            textDecoration: item.checked ? 'line-through' : 'none'
                                        }}>
                                            {item.name}
                                        </span>
                                        {item.ingredientId && stock[item.ingredientId] !== undefined && (
                                            <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                                                {t('onHand', { count: stock[item.ingredientId] })}
                                            </span>
                                        )}
                                    </span>
                                </label>
                                <input
                                    type="text"
                                    value={qtyDrafts[item.id] ?? item.qty ?? ''}
                                    onChange={e => setQtyDrafts(prev => ({ ...prev, [item.id]: e.target.value }))}
                                    onBlur={() => saveQty(item)}
                                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                    placeholder={t('qtyPlaceholder')}
                                    maxLength={40}
                                    style={{ ...inputStyle, width: '150px' }}
                                />
                                <button
                                    onClick={() => remove(item)}
                                    disabled={busy}
                                    aria-label={t('delete')}
                                    title={t('delete')}
                                    style={{
                                        ...btnStyle, padding: '0.7rem', color: 'var(--danger)',
                                        background: 'color-mix(in srgb, var(--danger) 10%, transparent)',
                                        border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)'
                                    }}
                                >
                                    <Trash2 size={18} />
                                </button>
                            </div>
                        ))}
                    </div>
                );
            })}

            <div className="glass-panel" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '1.05rem' }}>{t('addTitle')}</span>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                        type="text"
                        value={newName}
                        onChange={e => setNewName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && newName.trim() && !busy) void add(); }}
                        placeholder={t('namePlaceholder')}
                        maxLength={80}
                        style={{ ...inputStyle, flex: '1 1 220px' }}
                    />
                    <input
                        type="text"
                        value={newQty}
                        onChange={e => setNewQty(e.target.value)}
                        placeholder={t('qtyPlaceholder')}
                        maxLength={40}
                        style={{ ...inputStyle, width: '150px' }}
                    />
                    <select
                        value={newSection}
                        onChange={e => setNewSection(e.target.value as ShoppingSection)}
                        style={{ ...inputStyle, width: 'auto' }}
                    >
                        {SHOPPING_SECTIONS.map(s => <option key={s} value={s}>{t(`section_${s}`)}</option>)}
                    </select>
                    <button
                        onClick={add}
                        disabled={busy || !newName.trim()}
                        className="btn-primary"
                        style={{ ...btnStyle, opacity: busy || !newName.trim() ? 0.5 : 1 }}
                    >
                        <Plus size={18} />
                        {t('add')}
                    </button>
                </div>
            </div>
        </div>
    );
}
