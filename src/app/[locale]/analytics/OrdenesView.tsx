'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react';
import { formatMoney } from '@/lib/money';
import { getAnalyticsOrders } from '@/app/actions/analyticsOrders';
import type { AnalyticsOrdersResult } from '@/lib/analytics/orders';
import { isFlagged, type OrderCheckRow, type OrderCheckStatus } from '@/lib/toast/orders';
import { shiftDate, TOAST_FIRST_BUSINESS_DATE } from '@/lib/pos/toastBusinessDate';
import { Tile, labelStyle, numStyle, panelStyle, PAID_COLOR, OPEN_COLOR } from './charts';

/**
 * Analytics › Órdenes: every check of one Toast business day, read live from
 * Toast when the day is opened (nothing stored, no database traffic). Open,
 * closed and voided are counted at the top and filter the list; a check opens
 * in place to show its items, modifiers, voids, discounts and payments.
 *
 * One day at a time on purpose: a day is a few Toast pages, a week would be
 * dozens, and the question this answers ("what happened tonight") is a day.
 */

type Filter = 'ALL' | OrderCheckStatus | 'FLAGGED';

const VOID_COLOR = 'var(--danger)';

const statusColor = (s: OrderCheckStatus) => (s === 'OPEN' ? OPEN_COLOR : s === 'CLOSED' ? PAID_COLOR : VOID_COLOR);

const pill = (on: boolean): CSSProperties => ({
    minHeight: '40px',
    padding: '0 0.9rem',
    borderRadius: '999px',
    border: '1px solid var(--border)',
    background: on ? 'var(--text-primary)' : 'transparent',
    color: on ? 'var(--bg-primary)' : 'var(--text-primary)',
    fontWeight: on ? 600 : 500,
    fontSize: '0.9rem',
    fontFamily: 'inherit',
    cursor: 'pointer',
    whiteSpace: 'nowrap'
});

const iconButton: CSSProperties = {
    width: 44, height: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    borderRadius: '10px', border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer'
};

const dateInput: CSSProperties = {
    minHeight: '44px', padding: '0 0.6rem', borderRadius: '10px', border: '1px solid var(--border)',
    background: 'var(--bg-primary)', color: 'var(--text-primary)', font: 'inherit', fontSize: '0.95rem'
};

const badge = (color: string): CSSProperties => ({
    display: 'inline-block', padding: '0.1rem 0.5rem', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 600,
    border: `1px solid ${color}`, color, whiteSpace: 'nowrap'
});

const flagBadge: CSSProperties = { ...badge('var(--text-secondary)'), fontWeight: 500 };

export default function OrdenesView({ locale, today, refreshKey = 0 }: { locale: string; today: string; refreshKey?: number }) {
    const t = useTranslations('Analytics');
    const [date, setDate] = useState(today);
    const [data, setData] = useState<AnalyticsOrdersResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [reload, setReload] = useState(0);
    const [filter, setFilter] = useState<Filter>('ALL');
    const [server, setServer] = useState('');
    const [openKey, setOpenKey] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        getAnalyticsOrders(date)
            .then(res => {
                if (cancelled) return;
                if (res.success) { setData(res); setError(null); }
                else {
                    setData(null);
                    switch (res.code) {
                        case 'NOT_ADMIN': setError(t('err_admin')); break;
                        case 'BAD_DATE': setError(t('err_range')); break;
                        case 'TOAST_ENV': setError(t('sync_skip_env')); break;
                        case 'TOAST_HTTP': setError(t('sync_skip_http', { status: res.status ?? 0 })); break;
                        default: setError(t('ord_err'));
                    }
                }
            })
            .catch(() => { if (!cancelled) setError(t('err_rejected')); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, refreshKey, reload]);

    const timeOf = (iso: string | null) =>
        iso ? new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).format(new Date(iso)) : '—';
    const dayTitle = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

    const checks = useMemo(() => data?.checks ?? [], [data]);
    const servers = useMemo(() => [...new Set(checks.map(c => c.server ?? ''))].sort((a, b) => a.localeCompare(b)), [checks]);
    const shown = checks.filter(c =>
        (filter === 'ALL' || (filter === 'FLAGGED' ? isFlagged(c) : c.status === filter)) &&
        (!server || (c.server ?? '') === server)
    );
    const totals = data?.totals;

    const statusLabel = (c: OrderCheckRow) => {
        if (c.status === 'OPEN') return t('ord_status_open');
        if (c.status === 'CLOSED') return t('ord_status_closed');
        return c.voidKind === 'DELETED' ? t('ord_status_deleted') : c.voidKind === 'EXCESS_FOOD' ? t('ord_status_excess') : t('ord_status_voided');
    };

    const flagList = (c: OrderCheckRow): string[] => {
        if (c.status === 'VOIDED') return [];
        const out: string[] = [];
        if (c.flags.empty) out.push(t('ord_flag_empty'));
        if (c.flags.underDollar) out.push(t('ord_flag_under_dollar'));
        if (c.flags.voidedItems) out.push(t('ord_flag_voided_items', { count: c.voidedItemCount }));
        if (c.flags.discounted) out.push(t('ord_flag_discount', { amount: formatMoney(c.discountCents) }));
        if (c.flags.openItem) out.push(t('ord_flag_open_item'));
        if (c.flags.refunded) out.push(t('ord_flag_refund', { amount: formatMoney(c.refundCents) }));
        return out;
    };

    const chargeLabel = (kind: 'SURCHARGE' | 'GRATUITY' | 'OTHER', name: string) =>
        name || (kind === 'SURCHARGE' ? t('kpi_surcharge') : kind === 'GRATUITY' ? t('ord_gratuity') : t('ord_service_charge'));

    const filters: { key: Filter; label: string }[] = [
        { key: 'ALL', label: t('ord_filter_all', { count: totals?.checks ?? 0 }) },
        { key: 'OPEN', label: t('ord_filter_open', { count: totals?.open.checks ?? 0 }) },
        { key: 'CLOSED', label: t('ord_filter_closed', { count: totals?.closed.checks ?? 0 }) },
        { key: 'VOIDED', label: t('ord_filter_voided', { count: totals?.voided.checks ?? 0 }) },
        { key: 'FLAGGED', label: t('ord_filter_flagged', { count: totals?.flagged ?? 0 }) }
    ];

    return (
        <div data-testid="analytics-orders" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.6rem' }}>
                <button type="button" style={iconButton} aria-label={t('ord_prev_day')} disabled={date <= TOAST_FIRST_BUSINESS_DATE}
                    onClick={() => { setOpenKey(null); setDate(d => shiftDate(d, -1)); }}><ChevronLeft size={20} /></button>
                <input type="date" value={date} min={TOAST_FIRST_BUSINESS_DATE} max={today} style={dateInput} aria-label={t('ord_day')}
                    onChange={e => { const v = e.target.value; if (v && v >= TOAST_FIRST_BUSINESS_DATE && v <= today) { setOpenKey(null); setDate(v); } }} />
                <button type="button" style={iconButton} aria-label={t('ord_next_day')} disabled={date >= today}
                    onClick={() => { setOpenKey(null); setDate(d => shiftDate(d, 1)); }}><ChevronRight size={20} /></button>
                {date !== today && <button type="button" style={pill(false)} onClick={() => { setOpenKey(null); setDate(today); }}>{t('range_today')}</button>}
                <button type="button" style={pill(false)} onClick={() => setReload(r => r + 1)} disabled={loading}>{loading ? t('ord_reading') : t('ord_reload')}</button>
                <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', textTransform: 'capitalize' }}>{dayTitle}</span>
            </div>

            {error && <p style={{ margin: 0, color: 'var(--danger)' }}>{error}</p>}
            {!data && !error && <p style={{ margin: 0, color: 'var(--text-secondary)' }}>{t('ord_reading')}</p>}

            {data && totals && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', opacity: loading ? 0.6 : 1, transition: 'opacity 0.2s' }}>
                    <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                        {t('ord_live_note')}
                        {data.readAt && <> · {t('ord_read_at', { time: timeOf(data.readAt) })}</>}
                        {data.code === 'TRUNCATED' && <span style={{ color: 'var(--danger)' }}> · {t('sync_skip_truncated')}</span>}
                    </p>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
                        <Tile title={t('ord_status_open')} value={String(totals.open.checks)} color={OPEN_COLOR} tone={totals.open.checks > 0 ? 'warn' : undefined}
                            sub={t('ord_tile_amount', { amount: formatMoney(totals.open.amountCents) })} />
                        <Tile title={t('ord_status_closed')} value={String(totals.closed.checks)} color={PAID_COLOR}
                            sub={t('ord_tile_closed_sub', { amount: formatMoney(totals.closed.amountCents), tips: formatMoney(totals.closed.tipCents) })} />
                        <Tile title={t('ord_status_voided')} value={String(totals.voided.checks)} color={VOID_COLOR}
                            sub={t('ord_tile_amount', { amount: formatMoney(totals.voided.amountCents) })} />
                        <Tile title={t('ord_tile_flagged')} value={String(totals.flagged)} color="var(--text-secondary)"
                            sub={t('ord_tile_flagged_sub', { discounts: formatMoney(totals.discountCents), items: totals.voidedItems })} />
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
                        {filters.map(f => (
                            <button key={f.key} type="button" style={pill(filter === f.key)} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>
                        ))}
                        {servers.length > 1 && (
                            <select value={server} onChange={e => setServer(e.target.value)} style={{ ...dateInput, minHeight: 40 }} aria-label={t('ord_server')}>
                                <option value="">{t('ord_all_servers')}</option>
                                {servers.map(s => <option key={s || '_none'} value={s}>{s || t('ord_no_server')}</option>)}
                            </select>
                        )}
                    </div>

                    {shown.length === 0 ? (
                        <p style={{ margin: 0, color: 'var(--text-secondary)' }}>{checks.length === 0 ? t('ord_none_day') : t('ord_none_filter')}</p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            {shown.map(c => {
                                const open = openKey === c.key;
                                const flags = flagList(c);
                                const where = [c.table ? t('ord_table', { name: c.table }) : null, c.tabName, c.diningOption].filter(Boolean).join(' · ');
                                return (
                                    <div key={c.key} className="glass-panel" style={{ borderLeft: `4px solid ${statusColor(c.status)}`, overflow: 'hidden' }}>
                                        <button type="button" onClick={() => setOpenKey(open ? null : c.key)} aria-expanded={open}
                                            style={{ width: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem 1rem', padding: '0.8rem 1rem', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
                                            <span style={{ ...numStyle, fontWeight: 700, minWidth: 64 }}>#{c.checkNumber ?? c.orderNumber ?? '—'}</span>
                                            <span style={{ ...numStyle, color: 'var(--text-secondary)', minWidth: 72 }}>{timeOf(c.openedAt)}</span>
                                            <span style={{ flex: '1 1 180px', minWidth: 0 }}>
                                                <span style={{ fontWeight: 600 }}>{c.server ?? t('ord_no_server')}</span>
                                                {where && <span style={{ color: 'var(--text-secondary)' }}> · {where}</span>}
                                                <span style={{ color: 'var(--text-secondary)' }}> · {t('ord_items_count', { count: c.liveItemCount })}</span>
                                            </span>
                                            <span style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                                                <span style={badge(statusColor(c.status))}>{statusLabel(c)}</span>
                                                {flags.map(f => <span key={f} style={flagBadge}>{f}</span>)}
                                            </span>
                                            <span style={{ ...numStyle, fontWeight: 700, fontSize: '1.05rem', minWidth: 80, textAlign: 'right', marginLeft: 'auto', textDecoration: c.status === 'VOIDED' ? 'line-through' : undefined }}>
                                                {formatMoney(c.totalCents)}
                                            </span>
                                            <ChevronDown size={18} style={{ transform: open ? 'rotate(180deg)' : undefined, color: 'var(--text-secondary)' }} />
                                        </button>

                                        {open && <CheckDetail c={c} t={t} timeOf={timeOf} chargeLabel={chargeLabel} />}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function CheckDetail({ c, t, timeOf, chargeLabel }: {
    c: OrderCheckRow;
    t: ReturnType<typeof useTranslations>;
    timeOf: (iso: string | null) => string;
    chargeLabel: (kind: 'SURCHARGE' | 'GRATUITY' | 'OTHER', name: string) => string;
}) {
    const line: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: '1rem', fontSize: '0.92rem' };
    const muted: CSSProperties = { color: 'var(--text-secondary)' };
    const facts = [
        c.orderNumber ? t('ord_order_no', { number: c.orderNumber }) : null,
        t('ord_opened', { time: timeOf(c.openedAt) }),
        c.closedAt ? t('ord_closed_at', { time: timeOf(c.closedAt) }) : null,
        c.voidedAt && c.status === 'VOIDED' ? t('ord_voided_at', { time: timeOf(c.voidedAt) }) : null,
        c.guests ? t('ord_guests', { count: c.guests }) : null,
        c.source,
        c.paymentStatus ? t('ord_toast_status', { status: c.paymentStatus }) : null
    ].filter(Boolean);

    return (
        <div style={{ ...panelStyle, paddingTop: 0, borderTop: '1px solid var(--border)', gap: '1rem' }}>
            <div style={{ fontSize: '0.85rem', ...muted, paddingTop: '0.75rem' }}>{facts.join(' · ')}</div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <span style={labelStyle}>{t('ord_items')}</span>
                {c.items.length === 0 && <span style={muted}>{t('ord_no_items')}</span>}
                {c.items.map((it, i) => (
                    <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem', opacity: it.voided ? 0.6 : 1 }}>
                        <div style={line}>
                            <span style={{ textDecoration: it.voided ? 'line-through' : undefined }}>
                                <span style={{ ...numStyle, fontWeight: 600 }}>{it.qty}×</span> {it.name}
                                {it.seat !== null && <span style={muted}> · {t('ord_seat', { seat: it.seat })}</span>}
                                {it.voided && <span style={{ ...badge(VOID_COLOR), marginLeft: 6, textDecoration: 'none' }}>{t('ord_item_voided')}</span>}
                                {it.openItem && <span style={{ ...flagBadge, marginLeft: 6 }}>{t('ord_flag_open_item')}</span>}
                            </span>
                            <span style={numStyle}>
                                {it.preDiscountCents !== it.priceCents && <span style={{ ...muted, textDecoration: 'line-through', marginRight: 6 }}>{formatMoney(it.preDiscountCents)}</span>}
                                {formatMoney(it.priceCents)}
                            </span>
                        </div>
                        {it.modifiers.length > 0 && (
                            <div style={{ fontSize: '0.85rem', ...muted, paddingLeft: '1.6rem' }}>
                                {it.modifiers.map((m, j) => (
                                    <span key={j} style={{ textDecoration: m.voided ? 'line-through' : undefined }}>
                                        {j > 0 && ' · '}{m.name}{m.priceCents !== 0 && ` (${formatMoney(m.priceCents)})`}
                                    </span>
                                ))}
                            </div>
                        )}
                        {it.discounts.map((d, j) => (
                            <div key={j} style={{ fontSize: '0.85rem', paddingLeft: '1.6rem', color: OPEN_COLOR }}>
                                {t('ord_discount_line', { name: d.name || t('ord_discount'), amount: formatMoney(d.cents) })}
                            </div>
                        ))}
                    </div>
                ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', borderTop: '1px dashed var(--border)', paddingTop: '0.75rem' }}>
                {c.discounts.map((d, i) => (
                    <div key={i} style={{ ...line, color: OPEN_COLOR }}><span>{d.name || t('ord_discount')}</span><span style={numStyle}>−{formatMoney(d.cents)}</span></div>
                ))}
                {c.serviceCharges.map((s, i) => (
                    <div key={i} style={line}><span style={muted}>{chargeLabel(s.kind, s.name)}</span><span style={numStyle}>{formatMoney(s.cents)}</span></div>
                ))}
                <div style={line}><span style={muted}>{t('ord_subtotal')}</span><span style={numStyle}>{formatMoney(c.amountCents)}</span></div>
                <div style={line}><span style={muted}>{t('ord_tax')}</span><span style={numStyle}>{formatMoney(c.taxCents)}</span></div>
                <div style={{ ...line, fontWeight: 700 }}><span>{t('ord_total')}</span><span style={numStyle}>{formatMoney(c.totalCents)}</span></div>
                {c.tipCents !== 0 && <div style={line}><span style={muted}>{t('ord_tips')}</span><span style={numStyle}>{formatMoney(c.tipCents)}</span></div>}
            </div>

            {c.payments.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                    <span style={labelStyle}>{t('ord_payments')}</span>
                    {c.payments.map((p, i) => (
                        <div key={i} style={{ ...line, opacity: p.unsettled ? 0.6 : 1 }}>
                            <span>
                                {p.cardType ? `${p.type} · ${p.cardType}` : p.type}
                                <span style={muted}> · {p.status}</span>
                                {p.tipCents !== 0 && <span style={muted}> · {t('ord_tip_line', { amount: formatMoney(p.tipCents) })}</span>}
                                {p.refundCents !== 0 && <span style={{ color: VOID_COLOR }}> · {t('ord_refund_line', { amount: formatMoney(p.refundCents) })}</span>}
                            </span>
                            <span style={{ ...numStyle, textDecoration: p.unsettled ? 'line-through' : undefined }}>{formatMoney(p.amountCents)}</span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
