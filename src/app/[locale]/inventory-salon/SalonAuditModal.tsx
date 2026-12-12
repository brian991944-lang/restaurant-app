'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ClipboardCheck, History, Share2 } from 'lucide-react';
import { getSalonAudits, saveSalonAudit, saveSalonCount } from '@/app/actions/salonAudit';
import type { SalonAuditView } from '@/lib/salon/auditTypes';
import { salonTabOf, type SalonTab } from '@/lib/salon/tabs';
import SalonTabs from './SalonTabs';

/** One drink on the audit sheet: what the app expects to be on the shelf right now. */
export type SalonAuditItem = {
    ingredientId: string;
    name: string;
    group: string;
    /** Live total (dining room and storage together). */
    expected: number;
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

/** Missing first (largest shortage on top), then extra, then exact; by name within each. */
const byDifference = (a: SalonAuditView['lines'][number], b: SalonAuditView['lines'][number]) => {
    const da = lineDiff(a), db = lineDiff(b);
    const rank = (d: number) => (d < 0 ? 0 : d > 0 ? 1 : 2);
    return rank(da) - rank(db) || (da < 0 ? da - db : db - da) || a.name.localeCompare(b.name, 'es');
};

/** Units missing and units extra across an audit. */
const auditTotals = (audit: SalonAuditView) => audit.lines.reduce(
    (acc, l) => {
        const d = lineDiff(l);
        if (d < 0) acc.missing += -d;
        else acc.extra += d;
        return acc;
    },
    { missing: 0, extra: 0 }
);

/**
 * The audit as plain text for WhatsApp: what is missing, what is extra, what
 * matched, and the totals. The title says drinks or kitchen items when the
 * audit holds only one kind.
 */
function useAuditText(groupOf: (ingredientId: string) => string | undefined) {
    const t = useTranslations('SalonAudit');
    const locale = useLocale();
    return (audit: SalonAuditView) => {
        const tabs = new Set(audit.lines.map(l => salonTabOf(groupOf(l.ingredientId))));
        const title = tabs.size === 1
            ? (tabs.has('drinks') ? t('shareTitleDrinks') : t('shareTitleKitchen'))
            : t('shareTitleAll');
        const lines = [...audit.lines].sort(byDifference);
        const line = (l: SalonAuditView['lines'][number]) => `- ${t('shareLine', {
            name: l.name,
            expected: l.expectedFront + l.expectedBodega,
            counted: l.countedFront + l.countedBodega,
            diff: signed(lineDiff(l))
        })}`;
        const missing = lines.filter(l => lineDiff(l) < 0);
        const extra = lines.filter(l => lineDiff(l) > 0);
        const exact = lines.filter(l => lineDiff(l) === 0);
        const totals = auditTotals(audit);
        const out = [`*${title}* · ${formatWhen(audit.auditedAt, locale)}`];
        if (missing.length) out.push('', t('shareMissing'), ...missing.map(line));
        if (extra.length) out.push('', t('shareExtra'), ...extra.map(line));
        if (exact.length) out.push('', t('shareExact', { names: exact.map(l => l.name).join(', ') }));
        out.push('', t('shareTotal', { missing: totals.missing, extra: totals.extra }));
        return out.join('\n');
    };
}

/** Opens WhatsApp with the audit text ready to send to any chat. */
function ShareButton({ text }: { text: string }) {
    const t = useTranslations('SalonAudit');
    return (
        <button
            onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener')}
            style={{
                display: 'flex', alignItems: 'center', gap: '0.6rem', borderRadius: '8px', padding: '0.8rem 1.3rem',
                minHeight: '52px', fontSize: '1.05rem', fontWeight: 600, cursor: 'pointer', color: '#fff',
                background: '#25D366', border: '1px solid #1ebe5b'
            }}
        >
            <Share2 size={20} />
            {t('shareWhatsApp')}
        </button>
    );
}

/** Expected vs. counted for one saved audit, missing first, with the totals on top. */
function AuditLines({ audit, onlyDifferences }: { audit: SalonAuditView; onlyDifferences?: boolean }) {
    const t = useTranslations('SalonAudit');
    const lines = (onlyDifferences ? audit.lines.filter(l => lineDiff(l) !== 0) : audit.lines).slice().sort(byDifference);
    const totals = auditTotals(audit);
    if (lines.length === 0) {
        return <p style={{ margin: 0, color: 'var(--success)', fontSize: '1rem' }}>{t('noDifferences')}</p>;
    }
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            <p style={{ margin: '0 0 0.4rem 0', fontSize: '1.05rem', fontWeight: 600 }}>
                <span style={{ color: totals.missing ? 'var(--danger)' : 'var(--success)' }}>{t('summaryMissing', { count: totals.missing })}</span>
                {' · '}
                <span style={{ color: totals.extra ? 'var(--warning)' : 'var(--success)' }}>{t('summaryExtra', { count: totals.extra })}</span>
            </p>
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

/**
 * mode 'audit' is management's audit, with the history. mode 'count' is the
 * salón staff's count button: same sheet and same save, titled as a count and
 * without the history.
 */
export default function SalonAuditModal({ items, initialTab = 'drinks', mode = 'audit', onClose, onSaved }: {
    items: SalonAuditItem[];
    initialTab?: SalonTab;
    mode?: 'audit' | 'count';
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const t = useTranslations('SalonAudit');
    const locale = useLocale();
    const groupById = new Map(items.map(i => [i.ingredientId, i.group]));
    const auditText = useAuditText(id => groupById.get(id));
    const [qty, setQty] = useState<Record<string, string>>({});
    const [tab, setTab] = useState<SalonTab>(initialTab);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState<SalonAuditView | null>(null);
    const [history, setHistory] = useState<SalonAuditView[] | null>(null);
    const [historyLoading, setHistoryLoading] = useState(false);

    // One total per item. It is saved whole as Front with Bodega 0: live stock
    // reads the sum, so nothing is lost.
    const entries = items.map(item => {
        const q = parseQty(qty[item.ingredientId] ?? '');
        const touched = q !== undefined;
        const invalid = q === null;
        const counted = q ?? 0;
        const diff = counted - item.expected;
        return { item, touched, invalid, counted, diff };
    });
    const counted = entries.filter(e => e.touched);
    const hasInvalid = counted.some(e => e.invalid);

    // Counts typed in either tab are kept when switching, and all are saved together.
    const tabCounts: Record<SalonTab, number> = {
        drinks: items.filter(i => salonTabOf(i.group) === 'drinks').length,
        kitchen: items.filter(i => salonTabOf(i.group) === 'kitchen').length
    };
    const groups = [...new Set(items.filter(i => salonTabOf(i.group) === tab).map(i => i.group))]
        .sort((a, b) => a.localeCompare(b, 'es'));

    const handleSave = async () => {
        if (counted.length === 0 || hasInvalid || saving) return;
        setSaving(true);
        setError(null);
        try {
            const save = mode === 'count' ? saveSalonCount : saveSalonAudit;
            const result = await save(counted.map(e => ({
                ingredientId: e.item.ingredientId, qtyFront: e.counted, qtyBodega: 0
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
    // Frozen titles: the sheet scrolls inside its own box and the header row stays on top.
    const head = {
        padding: '0.6rem 0.75rem', fontWeight: 500, fontSize: '0.9rem', color: 'var(--text-secondary)',
        position: 'sticky' as const, top: 0, zIndex: 2, background: 'var(--bg-secondary)',
        boxShadow: 'inset 0 -1px 0 var(--border)'
    };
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
                    {mode === 'count' ? t('countTitle') : t('title')}
                </h3>

                {saved ? (
                    <>
                        <p style={{ margin: 0, color: 'var(--success)', fontSize: '1.1rem', fontWeight: 600 }}>
                            {mode === 'count' ? t('countSavedTitle', { count: saved.lines.length }) : t('savedTitle', { count: saved.lines.length })}
                        </p>
                        <AuditLines audit={saved} />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
                            <ShareButton text={auditText(saved)} />
                            <button onClick={onClose} className="btn-primary" style={buttonBase}>{t('close')}</button>
                        </div>
                    </>
                ) : (
                    <>
                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>{mode === 'count' ? t('countHint') : t('hint')}</p>

                        <SalonTabs value={tab} onChange={setTab} counts={tabCounts} />

                        <div style={{ overflow: 'auto', maxHeight: '50vh' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr>
                                        <th style={{ ...head, textAlign: 'left' }}>{t('colItem')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colExpected')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colCounted')}</th>
                                        <th style={{ ...head, textAlign: 'right' }}>{t('colDiff')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {groups.flatMap(group => [
                                        <tr key={`g-${group}`}>
                                            <td colSpan={4} style={{ ...cell, paddingTop: '1rem', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.95rem' }}>{group}</td>
                                        </tr>,
                                        ...entries.filter(e => e.item.group === group).map(e => {
                                            const id = e.item.ingredientId;
                                            const q = parseQty(qty[id] ?? '');
                                            return (
                                                <tr key={id} style={{ borderBottom: '1px solid var(--border)' }}>
                                                    <td style={{ ...cell, color: 'var(--text-primary)' }}>{e.item.name}</td>
                                                    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                        <strong style={{ color: 'var(--text-primary)' }}>{e.item.expected}</strong>
                                                    </td>
                                                    <td style={{ ...cell, textAlign: 'right' }}>
                                                        <input
                                                            type="text" inputMode="numeric" value={qty[id] ?? ''} disabled={saving}
                                                            aria-label={`${e.item.name} — ${t('colCounted')}`}
                                                            onChange={ev => setQty(prev => ({ ...prev, [id]: ev.target.value }))}
                                                            style={inputStyle(q === null)}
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
                                    {saving ? t('saving') : mode === 'count' ? t('countSave') : t('save')}
                                </button>
                            </div>
                        </div>
                    </>
                )}

                {mode === 'audit' && <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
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
                                <div style={{ alignSelf: 'flex-start' }}>
                                    <ShareButton text={auditText(a)} />
                                </div>
                            </div>
                        );
                    })}
                </div>}
            </div>
        </div>
    );
}
