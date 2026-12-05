'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ClipboardCheck, History } from 'lucide-react';
import { getSalonAudits, saveSalonAudit } from '@/app/actions/salonAudit';
import type { SalonAuditView } from '@/lib/salon/auditTypes';

/** One drink on the audit sheet: what the app expects to be on the shelf right now. */
export type SalonAuditItem = {
    ingredientId: string;
    name: string;
    group: string;
    expectedFront: number;
    expectedBodega: number;
};

const TZ = 'America/New_York';

const formatWhen = (iso: string, locale: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

const diffColor = (n: number) => (n === 0 ? 'var(--success)' : n < 0 ? 'var(--danger)' : 'var(--warning)');

/** '' → not typed; otherwise a whole number ≥ 0, or null when it is not one. */
function parseQty(raw: string): number | null | undefined {
    const v = raw.trim();
    if (v === '') return undefined;
    return /^\d{1,5}$/.test(v) ? Number(v) : null;
}

const lineDiff = (l: SalonAuditView['lines'][number]) =>
    l.countedFront + l.countedBodega - (l.expectedFront + l.expectedBodega);

/** Expected vs. counted for one saved audit. */
function AuditLines({ audit, onlyDifferences }: { audit: SalonAuditView; onlyDifferences?: boolean }) {
    const t = useTranslations('SalonAudit');
    const lines = onlyDifferences ? audit.lines.filter(l => lineDiff(l) !== 0) : audit.lines;
    if (lines.length === 0) {
        return <p style={{ margin: 0, color: 'var(--success)', fontSize: '1rem' }}>{t('noDifferences')}</p>;
    }
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            {lines.map(l => {
                const d = lineDiff(l);
                return (
                    <div key={l.ingredientId} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', fontSize: '1rem' }}>
                        <span style={{ color: 'var(--text-primary)' }}>{l.name}</span>
                        <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {t('expectedCounted', { expected: l.expectedFront + l.expectedBodega, counted: l.countedFront + l.countedBodega })}{' '}
                            <strong style={{ color: diffColor(d) }}>{signed(d)}</strong>
                        </span>
                    </div>
                );
            })}
        </div>
    );
}

export default function SalonAuditModal({ items, onClose, onSaved }: {
    items: SalonAuditItem[];
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const t = useTranslations('SalonAudit');
    const locale = useLocale();
    const [front, setFront] = useState<Record<string, string>>({});
    const [bodega, setBodega] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState<SalonAuditView | null>(null);
    const [history, setHistory] = useState<SalonAuditView[] | null>(null);
    const [historyLoading, setHistoryLoading] = useState(false);

    // A drink is counted once either box has a number; the other box then reads as 0.
    const entries = items.map(item => {
        const f = parseQty(front[item.ingredientId] ?? '');
        const b = parseQty(bodega[item.ingredientId] ?? '');
        const touched = f !== undefined || b !== undefined;
        const invalid = f === null || b === null;
        const countedFront = f ?? 0;
        const countedBodega = b ?? 0;
        const diff = countedFront + countedBodega - (item.expectedFront + item.expectedBodega);
        return { item, touched, invalid, countedFront, countedBodega, diff };
    });
    const counted = entries.filter(e => e.touched);
    const hasInvalid = counted.some(e => e.invalid);

    const groups = [...new Set(items.map(i => i.group))].sort((a, b) => a.localeCompare(b, 'es'));

    const handleSave = async () => {
        if (counted.length === 0 || hasInvalid || saving) return;
        setSaving(true);
        setError(null);
        try {
            const result = await saveSalonAudit(counted.map(e => ({
                ingredientId: e.item.ingredientId, qtyFront: e.countedFront, qtyBodega: e.countedBodega
            })));
            if (!result.success) {
                setError(t(`err_${result.code}`));
                return;
            }
            setSaved(result.audit);
            setHistory(null);
            await onSaved();
        } catch {
            setError(t('err_FAILED'));
        } finally {
            setSaving(false);
        }
    };

    const toggleHistory = async () => {
        if (history) {
            setHistory(null);
            return;
        }
        setHistoryLoading(true);
        try {
            setHistory(await getSalonAudits());
        } catch {
            setHistory([]);
        } finally {
            setHistoryLoading(false);
        }
    };

    const inputStyle = (bad: boolean) => ({
        width: '5.5rem', minHeight: '48px', padding: '0.5rem 0.6rem', borderRadius: '8px', fontSize: '1.1rem',
        textAlign: 'right' as const, background: 'rgba(255,255,255,0.05)', color: 'var(--text-primary)',
        border: `1px solid ${bad ? 'var(--danger)' : 'var(--border)'}`
    });
    const cell = { padding: '0.6rem 0.75rem', fontSize: '1.05rem' };
    const head = { padding: '0.6rem 0.75rem', fontWeight: 500, fontSize: '0.9rem', color: 'var(--text-secondary)' };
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
                    // Solid, not glass: the sheet is read while counting, and the page behind showed through.
                    background: 'var(--bg-primary)',
                    padding: '2rem', maxWidth: '860px', width: '100%', maxHeight: '90vh', overflowY: 'auto',
                    display: 'flex', flexDirection: 'column', gap: '1.25rem'
                }}
            >
                <h3 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    <ClipboardCheck size={24} />
                    {t('title')}
                </h3>

                {saved ? (
                    <>
                        <p style={{ margin: 0, color: 'var(--success)', fontSize: '1.1rem', fontWeight: 600 }}>
                            {t('savedTitle', { count: saved.lines.length })}
                        </p>
                        <AuditLines audit={saved} />
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button onClick={onClose} className="btn-primary" style={buttonBase}>{t('close')}</button>
                        </div>
                    </>
                ) : (
                    <>
                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>{t('hint')}</p>

                        <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                                        <th style={{ ...head, textAlign: 'left' }}>{t('colItem')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colExpected')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colFront')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colBodega')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colDiff')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {groups.flatMap(group => [
                                        <tr key={`g-${group}`}>
                                            <td colSpan={5} style={{ ...cell, paddingTop: '1rem', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.95rem' }}>{group}</td>
                                        </tr>,
                                        ...entries.filter(e => e.item.group === group).map(e => {
                                            const id = e.item.ingredientId;
                                            const f = parseQty(front[id] ?? '');
                                            const b = parseQty(bodega[id] ?? '');
                                            return (
                                                <tr key={id} style={{ borderBottom: '1px solid var(--border)' }}>
                                                    <td style={{ ...cell, color: 'var(--text-primary)' }}>{e.item.name}</td>
                                                    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                        <strong style={{ color: 'var(--text-primary)' }}>{e.item.expectedFront + e.item.expectedBodega}</strong>
                                                        {e.item.expectedBodega !== 0 && (
                                                            <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                                                                {' '}{t('expectedSplit', { front: e.item.expectedFront, bodega: e.item.expectedBodega })}
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td style={{ ...cell, textAlign: 'right' }}>
                                                        <input
                                                            type="text" inputMode="numeric" value={front[id] ?? ''} disabled={saving}
                                                            aria-label={`${e.item.name} — ${t('colFront')}`}
                                                            onChange={ev => setFront(prev => ({ ...prev, [id]: ev.target.value }))}
                                                            style={inputStyle(f === null)}
                                                        />
                                                    </td>
                                                    <td style={{ ...cell, textAlign: 'right' }}>
                                                        <input
                                                            type="text" inputMode="numeric" value={bodega[id] ?? ''} disabled={saving}
                                                            aria-label={`${e.item.name} — ${t('colBodega')}`}
                                                            onChange={ev => setBodega(prev => ({ ...prev, [id]: ev.target.value }))}
                                                            style={inputStyle(b === null)}
                                                        />
                                                    </td>
                                                    <td style={{ ...cell, textAlign: 'right', fontWeight: 600, color: e.touched && !e.invalid ? diffColor(e.diff) : 'var(--text-secondary)' }}>
                                                        {e.touched && !e.invalid ? signed(e.diff) : '—'}
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    ])}
                                </tbody>
                            </table>
                        </div>

                        {hasInvalid && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{t('err_BAD_QTY')}</p>}
                        {error && <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{error}</p>}

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                            <span style={{ color: 'var(--text-secondary)', fontSize: '1rem' }}>
                                {t('progress', { counted: counted.length, total: items.length })}
                            </span>
                            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                <button onClick={onClose} disabled={saving} className="btn-secondary" style={secondary}>{t('cancel')}</button>
                                <button
                                    onClick={handleSave}
                                    disabled={counted.length === 0 || hasInvalid || saving}
                                    className="btn-primary"
                                    style={{ ...buttonBase, opacity: counted.length === 0 || hasInvalid || saving ? 0.5 : 1, cursor: counted.length === 0 || hasInvalid || saving ? 'not-allowed' : 'pointer' }}
                                >
                                    {saving ? t('saving') : t('save')}
                                </button>
                            </div>
                        </div>
                    </>
                )}

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <button onClick={toggleHistory} disabled={historyLoading} className="btn-secondary" style={{ ...secondary, alignSelf: 'flex-start' }}>
                        <History size={20} />
                        {historyLoading ? t('historyLoading') : history ? t('historyHide') : t('historyShow')}
                    </button>
                    {history && history.length === 0 && (
                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1rem' }}>{t('historyEmpty')}</p>
                    )}
                    {history && history.map(a => {
                        const net = a.lines.reduce((n, l) => n + lineDiff(l), 0);
                        return (
                            <div key={a.id} style={{ padding: '1rem', borderRadius: '8px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', fontSize: '1.05rem' }}>
                                    <strong style={{ color: 'var(--text-primary)' }}>{formatWhen(a.auditedAt, locale)}</strong>
                                    <span style={{ color: 'var(--text-secondary)' }}>
                                        {t('historySummary', { count: a.lines.length })}{' '}
                                        <strong style={{ color: diffColor(net) }}>{signed(net)}</strong>
                                    </span>
                                </div>
                                <AuditLines audit={a} onlyDifferences />
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
