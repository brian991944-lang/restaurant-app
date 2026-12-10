'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getVentasHoy, descontarVentasAhora, type VentasHoy as VentasHoyData } from '@/app/actions/ventasHoy';

// Inventario "Ventas hoy" (everyone): every portioned item today's Toast sales
// took out, with the dishes it went into, what was already deducted and what is
// left (descongelado / congelado). Admins can run the sales deduction now.

interface Props {
    locale: 'es' | 'en';
    isAdmin: boolean;
}

const fmt = (n: number | null) => (n === null ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(1));

export default function VentasHoy({ locale, isAdmin }: Props) {
    const es = locale === 'es';
    const [data, setData] = useState<VentasHoyData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        const res = await getVentasHoy(locale);
        if (res.success && res.data) setData(res.data); else setError(res.error ?? 'Error');
        setLoading(false);
    }, [locale]);

    useEffect(() => { load(); }, [load]);

    const runNow = async () => {
        if (!window.confirm(es
            ? '¿Descontar ahora del inventario las ventas de Toast? Primero de lo descongelado, luego de lo congelado.'
            : 'Take Toast sales out of stock now? Thawed first, then frozen.')) return;
        setRunning(true);
        setNotice(null);
        const res = await descontarVentasAhora();
        setRunning(false);
        setNotice(res.success
            ? (es ? `Listo: ${res.applied ?? 0} ventas descontadas.` : `Done: ${res.applied ?? 0} sales deducted.`)
            : (res.error ?? 'Error'));
        await load();
    };

    const updated = data?.updatedAt
        ? new Date(data.updatedAt).toLocaleTimeString(es ? 'es-US' : 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })
        : null;

    const th: React.CSSProperties = { padding: '0.6rem 0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
    const td: React.CSSProperties = { padding: '0.65rem 0.75rem', borderBottom: '1px solid var(--border)', fontSize: '0.95rem' };
    const num: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

    return (
        <div style={{ marginTop: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.75rem', justifyContent: 'space-between' }}>
                <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                    {data && (es ? `Día ${data.businessDate}` : `Day ${data.businessDate}`)}
                    {updated && (es ? ` · Toast leído a las ${updated}` : ` · Toast read at ${updated}`)}
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button onClick={load} disabled={loading} className="btn-secondary"
                        style={{ padding: '0.55rem 1rem', borderRadius: '8px', border: '1px solid var(--border)', minHeight: '44px' }}>
                        {loading ? (es ? 'Cargando…' : 'Loading…') : (es ? 'Actualizar' : 'Refresh')}
                    </button>
                    {isAdmin && (
                        <button onClick={runNow} disabled={running || loading} className="btn-primary"
                            style={{ padding: '0.55rem 1rem', borderRadius: '8px', minHeight: '44px' }}>
                            {running ? (es ? 'Descontando…' : 'Deducting…') : (es ? 'Descontar ventas ahora' : 'Deduct sales now')}
                        </button>
                    )}
                </div>
            </div>

            {notice && <div style={{ padding: '0.6rem 0.9rem', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-primary)' }}>{notice}</div>}
            {error && <div style={{ color: '#dc2626' }}>{error}</div>}

            {data && data.rows.length === 0 && !loading && (
                <div style={{ color: 'var(--text-secondary)' }}>{es ? 'Todavía no hay ventas con porciones hoy.' : 'No portioned sales yet today.'}</div>
            )}

            {data && data.rows.length > 0 && (
                <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: '10px', background: 'var(--bg-primary)' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                        <thead>
                            <tr>
                                <th style={th}>{es ? 'Producto' : 'Item'}</th>
                                <th style={{ ...th, textAlign: 'right' }}>{es ? 'Salió hoy' : 'Out today'}</th>
                                <th style={{ ...th, textAlign: 'right' }}>{es ? 'Ya descontado' : 'Deducted'}</th>
                                <th style={{ ...th, textAlign: 'right' }}>{es ? 'Descongelado' : 'Thawed'}</th>
                                <th style={{ ...th, textAlign: 'right' }}>{es ? 'Congelado' : 'Frozen'}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.rows.map(r => (
                                <React.Fragment key={r.ingredientId}>
                                    <tr onClick={() => setOpen(open === r.ingredientId ? null : r.ingredientId)} style={{ cursor: 'pointer' }}>
                                        <td style={td}>{open === r.ingredientId ? '▾ ' : '▸ '}{r.name}</td>
                                        <td style={{ ...num, fontWeight: 700 }}>{fmt(r.sold)}</td>
                                        <td style={num}>
                                            {fmt(r.deducted)}
                                            {r.clamped > 0 && (
                                                <span style={{ color: '#dc2626', fontSize: '0.8rem' }}>{es ? ` (faltó ${fmt(r.clamped)})` : ` (short ${fmt(r.clamped)})`}</span>
                                            )}
                                        </td>
                                        <td style={num}>{fmt(r.thawing)}</td>
                                        <td style={num}>{fmt(r.frozen)}</td>
                                    </tr>
                                    {open === r.ingredientId && (
                                        <tr>
                                            <td colSpan={5} style={{ ...td, color: 'var(--text-secondary)', fontSize: '0.85rem', paddingLeft: '1.75rem' }}>
                                                {r.dishes.map(d => `${d.name} ${fmt(d.qty)}`).join(' · ')}
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {isAdmin && data && data.noPortions.length > 0 && (
                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    <strong>{es ? 'Vendidos sin porciones que descontar: ' : 'Sold with no portions to deduct: '}</strong>
                    {data.noPortions.map(n => `${n.name} ${fmt(n.qty)}${n.mapped ? '' : (es ? ' (sin ligar)' : ' (unmapped)')}`).join(' · ')}
                </div>
            )}
        </div>
    );
}
