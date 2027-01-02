'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getCleaningContext, completeCleaningSession, completeLeftoverPortions, undoCleaningSession, type CleaningContext } from '@/app/actions/cleaning';
import { computeCleaning, type CleaningFlag } from '@/lib/cleaningMath';
import { withTimeout, logPrepFailure, failureReason } from '@/lib/prepTaskClient';

// Hoja de limpieza (cook). One sheet for every task under a raw protein:
// ① piezas + peso crudo (lb) ② merma (lb) ③ porciones por producto, with the
// yield and the "cuadra" check recomputed on every keystroke (same math the
// server saves). Plain fixed overlay, no backdrop-filter / transform.

interface Props {
    rawId: string;
    locale: 'es' | 'en';
    /** Preselect the cook(s) the page already knows, when any. */
    defaultCookIds?: string[];
    onClose: () => void;
    /** Called after a successful save with the portions that were produced, for their labels. */
    onDone: (produced: { ingredientId: string; name: string; qty: number }[], cookNames: string) => void;
    /** Called after a bola of today is undone from the sheet, so the page reloads its tasks. */
    onChanged?: () => void;
    /** 'sobras' opens straight on "Armar porciones con sobras", without the bola steps. */
    initialView?: 'bola' | 'sobras';
}

const G_PER_LB = 453.59237;
type WUnit = 'g' | 'lb';
/** Kitchen's last choice, per tablet. */
const readUnit = (key: string, dflt: WUnit): WUnit => {
    try { const v = localStorage.getItem(key); return v === 'g' || v === 'lb' ? v : dflt; } catch { return dflt; }
};
const saveUnit = (key: string, v: WUnit) => { try { localStorage.setItem(key, v); } catch { /* private mode */ } };

const fmt = (n: number, d = 1) => Number(n.toFixed(d)).toString();

export default function CleaningSheet({ rawId, locale, defaultCookIds = [], onClose, onDone, onChanged, initialView = 'bola' }: Props) {
    const t = useTranslations('Limpieza');
    const [ctx, setCtx] = useState<CleaningContext | null>(null);
    const [error, setError] = useState<string | null>(null);
    // One bola per cleaning by default: each bola is logged on its own.
    const [units, setUnits] = useState<number>(1);
    // Weigh the bola in g or lb, and read every weight on the sheet in g or lb.
    const [rawUnit, setRawUnitState] = useState<WUnit>('lb');
    const [viewUnit, setViewUnitState] = useState<WUnit>('lb');
    useEffect(() => { setRawUnitState(readUnit('limpieza.rawUnit', 'lb')); setViewUnitState(readUnit('limpieza.viewUnit', 'lb')); }, []);
    const [undoing, setUndoing] = useState<string | null>(null);
    const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
    const [rawWeight, setRawWeight] = useState('');
    const [waste, setWaste] = useState('');
    const [qty, setQty] = useState<Record<string, number>>({});
    const [cooks, setCooks] = useState<string[]>(defaultCookIds);
    const [busy, setBusy] = useState(false);
    // Ball picked from the purchase ('MANUAL' = a ball that isn't registered: weigh it).
    const [pieceId, setPieceId] = useState<string | 'MANUAL' | null>(null);
    // The kitchen weighs merma in grams; lb stays available.
    const [wasteUnit, setWasteUnit] = useState<'g' | 'lb'>('g');
    // Per product: grams of its cut left short of a portion, kept as loose raw meat for the next ball.
    const [left, setLeft] = useState<Record<string, string>>({});
    // Loose meat from before goes into this ball unless the cook unticks it.
    const [useLoose, setUseLoose] = useState(true);

    // Porciones con sobras: portions built per cut, and the grams that remain (blank = what the math gives).
    const [view, setView] = useState<'bola' | 'sobras'>(initialView);
    const [sobQty, setSobQty] = useState<Record<string, number>>({});
    const [sobLeft, setSobLeft] = useState<Record<string, string>>({});

    const [reload, setReload] = useState(0);
    useEffect(() => {
        let alive = true;
        getCleaningContext(rawId).then(res => {
            if (!alive) return;
            if (!res.success) { setError(res.error); return; }
            setCtx(res.context);
            setQty(q => Object.fromEntries(res.context.products.map(p => [p.id, q[p.id] ?? 0])));
        }).catch(e => {
            console.error('getCleaningContext failed', e);
            if (alive) setError(t('err_load'));
        });
        return () => { alive = false; };
    }, [rawId, reload]);

    const setRawUnit = (u: WUnit) => {
        if (u === rawUnit) return;
        const v = parseFloat(rawWeight);
        if (v > 0) setRawWeight(u === 'g' ? String(Math.round(v * G_PER_LB)) : fmt(v / G_PER_LB, 2));
        setRawUnitState(u); saveUnit('limpieza.rawUnit', u);
    };
    const setViewUnit = (u: WUnit) => { setViewUnitState(u); saveUnit('limpieza.viewUnit', u); };
    /** A weight in lb, shown in the unit the cook picked to read. */
    const w = (lb: number, d = 2) => viewUnit === 'g' ? `${Math.round(lb * G_PER_LB)} g` : `${fmt(lb, d)} lb`;
    const wNum = (lb: number, d = 1) => viewUnit === 'g' ? String(Math.round(lb * G_PER_LB)) : fmt(lb, d);

    const undoBola = async (id: string) => {
        if (undoing) return;
        setUndoing(id); setError(null);
        let res: Awaited<ReturnType<typeof undoCleaningSession>> | null = null;
        try {
            res = await withTimeout(undoCleaningSession(id), 30_000);
        } catch (e) {
            console.error('undoCleaningSession failed', e);
            logPrepFailure('limpieza-deshacer', failureReason(e));
            setError(`${t('err_connection')} (${failureReason(e)})`);
        }
        setUndoing(null); setConfirmUndo(null);
        if (res && !res.success) { setError(res.error); return; }
        // Reload either way (an undo that went through shows as gone).
        setReload(r => r + 1);
        onChanged?.();
    };

    const display = (o: { name: string; nameEs: string | null }) => (locale === 'es' && o.nameEs ? o.nameEs : o.name);
    const hasPieces = (ctx?.pieces.length ?? 0) > 0;
    const piece = ctx && pieceId && pieceId !== 'MANUAL' ? ctx.pieces.find(p => p.id === pieceId) ?? null : null;
    // A registered ball with a weight: that weight, nothing to type.
    const rawLb = piece?.weightLb != null ? piece.weightLb : (parseFloat(rawWeight) || 0) / (rawUnit === 'g' ? G_PER_LB : 1);
    const wasteLb = (parseFloat(waste) || 0) / (wasteUnit === 'g' ? 453.59237 : 1);
    const looseG = ctx ? Math.round(ctx.looseLb * 453.59237) : 0;
    const carryInLb = ctx && useLoose && looseG >= 5 ? ctx.looseLb : 0;
    const leftG = (id: string) => Math.max(0, parseFloat(left[id] ?? '') || 0);
    const carryOutLb = ctx ? ctx.products.reduce((a, p) => a + leftG(p.id), 0) / 453.59237 : 0;
    // The meat that really went through: ball + loose used − leftover kept.
    const usedLb = rawLb > 0 ? rawLb + carryInLb - carryOutLb : 0;

    const math = useMemo(() => ctx ? computeCleaning({
        rawWeightLb: usedLb, wasteWeightLb: wasteLb,
        outputs: ctx.products.map(p => ({ qty: qty[p.id] ?? 0, portionWeightG: p.portionWeightG, yieldPercent: p.yieldPercent })),
        band: ctx.band,
    }) : null, [ctx, usedLb, wasteLb, qty]);
    const anyPortion = Object.values(qty).some(q => q > 0);
    const pickedBall = !hasPieces || pieceId !== null;
    const ready = pickedBall && rawLb > 0 && anyPortion && cooks.length > 0;

    const perUnitHint = useMemo(() => {
        if (!ctx) return null;
        const lp = ctx.lastPurchase;
        if (!lp) return null;
        const lb = lp.totalWeightLb ?? (/^lb/i.test(lp.unit.trim()) ? lp.qty : null);
        const per = ctx.avgLbPerUnit ?? (lb && !/^lb/i.test(lp.unit.trim()) && lp.qty > 0 ? lb / lp.qty : null);
        return t('lastPurchase', { qty: fmt(lp.qty), unit: lp.unit || 'lb', lb: lb != null ? fmt(lb) : '—', per: per != null ? fmt(per) : '—' });
    }, [ctx, t]);

    const confirm = async () => {
        if (!ctx || !ready || busy) return;
        setBusy(true);
        setError(null);
        let res: Awaited<ReturnType<typeof completeCleaningSession>>;
        try {
        // Pressing Confirmar again after a lost answer is safe: the server counts the same sheet once.
        res = await withTimeout(completeCleaningSession({
            rawIngredientId: ctx.raw.id,
            pieceId: piece ? piece.id : null,
            rawUnits: piece ? 1 : units > 0 ? units : null,
            rawWeightLb: rawLb,
            wasteWeightLb: wasteLb,
            carryInLb,
            outputs: ctx.products.map(p => ({ ingredientId: p.id, qty: qty[p.id] ?? 0, leftoverG: leftG(p.id) })),
            cookIds: cooks,
        }), 30_000);
        } catch (e) {
            console.error('completeCleaningSession failed', e);
            logPrepFailure('limpieza-confirmar', failureReason(e));
            setBusy(false);
            setError(`${t('err_connection')} (${failureReason(e)})`);
            setReload(r => r + 1); // a bola that did get saved drops off the list
            onChanged?.();
            return;
        }
        setBusy(false);
        if (!res.success) { setError(res.error); return; }
        onDone(
            ctx.products.filter(p => (qty[p.id] ?? 0) > 0)
                .map(p => ({ ingredientId: p.id, name: locale === 'es' ? (p.nameEs || p.name) : p.name, qty: qty[p.id] })),
            cooks.map(id => ctx.cooks.find(c => c.id === id)?.name).filter(Boolean).join(', '),
        );
    };

    /** Grams that should remain of a cut after the portions picked. */
    const sobExpected = (p: CleaningContext['products'][number]) => Math.max(0, Math.round(p.leftoverG - (sobQty[p.id] ?? 0) * p.portionWeightG));
    const sobRemaining = (p: CleaningContext['products'][number]) => {
        const v = parseFloat(sobLeft[p.id] ?? '');
        return v >= 0 ? Math.round(v) : sobExpected(p);
    };
    const sobChanged = !!ctx && ctx.products.some(p => (sobQty[p.id] ?? 0) > 0 || sobRemaining(p) !== p.leftoverG);
    const sobReady = sobChanged && cooks.length > 0;

    const saveSobras = async () => {
        if (!ctx || !sobReady || busy) return;
        setBusy(true);
        setError(null);
        const refresh = () => { setSobQty({}); setSobLeft({}); setReload(r => r + 1); onChanged?.(); };
        let res: Awaited<ReturnType<typeof completeLeftoverPortions>>;
        try {
            // Guardar again after a lost answer is safe: the server counts the same save once.
            res = await withTimeout(completeLeftoverPortions({
                rawIngredientId: ctx.raw.id,
                rows: ctx.products.map(p => ({ ingredientId: p.id, qty: sobQty[p.id] ?? 0, shownG: p.leftoverG, remainingG: sobRemaining(p) })),
                cookIds: cooks,
            }), 30_000);
        } catch (e) {
            console.error('completeLeftoverPortions failed', e);
            logPrepFailure('limpieza-sobras', failureReason(e));
            setBusy(false);
            setError(`${t('err_connection')} (${failureReason(e)})`);
            refresh();
            return;
        }
        setBusy(false);
        if (!res.success) { setError(res.error); setReload(r => r + 1); return; }
        const made = ctx.products.filter(p => (sobQty[p.id] ?? 0) > 0);
        // Only the grams were corrected, or a bola is half written below: stay on the sheet.
        if (made.length === 0 || rawLb > 0 || anyPortion) { refresh(); setView('bola'); return; }
        onDone(
            made.map(p => ({ ingredientId: p.id, name: display(p), qty: sobQty[p.id] })),
            cooks.map(id => ctx.cooks.find(c => c.id === id)?.name).filter(Boolean).join(', '),
        );
    };

    // ── styles ──
    const overlay: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 9999, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' };
    const card: React.CSSProperties = { background: 'var(--bg-primary)', color: 'var(--text-primary)', border: '1px solid var(--border)', borderRadius: '18px', padding: '1.25rem 1.25rem 1rem', width: '100%', maxWidth: '620px', display: 'flex', flexDirection: 'column', gap: '0.25rem', fontFamily: 'inherit' };
    const numBox: React.CSSProperties = { width: 130, height: 48, borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--bg-secondary)', color: 'var(--text-primary)', fontSize: '1.5rem', fontWeight: 700, textAlign: 'center', fontFamily: 'inherit' };
    const stepBtn = (on: boolean): React.CSSProperties => ({ width: 44, height: 44, borderRadius: '10px', border: on ? '1px solid var(--accent-primary)' : '1px solid var(--border)', background: on ? 'var(--accent-primary)' : 'transparent', color: on ? '#fff' : 'var(--text-primary)', fontFamily: 'inherit', fontSize: '1.3rem', cursor: 'pointer' });
    const stepNum: React.CSSProperties = { width: 110, height: 48, borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: '1.25rem', fontWeight: 700 };
    const sub: React.CSSProperties = { fontSize: '0.8rem', color: 'var(--text-secondary)' };
    const tag = (bg: string, label: string) => <span style={{ fontSize: '10px', fontWeight: 700, letterSpacing: '0.08em', padding: '2px 7px', borderRadius: '999px', background: bg, color: '#fff', flexShrink: 0 }}>{label}</span>;
    const step = (n: number, title: string, hint: string, body: React.ReactNode) => (
        <div style={{ display: 'flex', gap: '0.8rem', padding: '0.8rem 0', borderTop: '1px solid var(--border)' }}>
            <div style={{ width: 28, height: 28, borderRadius: 999, background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))', color: '#fff', fontSize: '0.85rem', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: 2 }}>{n}</div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div><div style={{ fontSize: '1rem', fontWeight: 600 }}>{title}</div><div style={sub}>{hint}</div></div>
                {body}
            </div>
        </div>
    );

    const unitToggle = (val: WUnit, set: (u: WUnit) => void, label: string) => (
        <div role="radiogroup" aria-label={label} style={{ display: 'flex', gap: 2, padding: 3, borderRadius: 10, background: 'rgba(127,127,127,0.12)' }}>
            {(['g', 'lb'] as const).map(u => (
                <button key={u} type="button" role="radio" aria-checked={val === u} onClick={() => set(u)}
                    style={{ minWidth: 44, minHeight: 40, borderRadius: 8, border: 'none', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: val === u ? 700 : 500, background: val === u ? 'var(--bg-primary)' : 'transparent', color: val === u ? 'var(--text-primary)' : 'var(--text-secondary)', cursor: 'pointer' }}>
                    {u}
                </button>
            ))}
        </div>
    );

    const FLAG: Record<CleaningFlag, { bg: string; fg: string; border: string }> = {
        OK: { bg: 'rgba(16,185,129,0.12)', fg: 'var(--success)', border: 'rgba(16,185,129,0.35)' },
        LOW: { bg: 'rgba(245,158,11,0.14)', fg: 'var(--warning)', border: 'rgba(245,158,11,0.4)' },
        HIGH: { bg: 'rgba(245,158,11,0.14)', fg: 'var(--warning)', border: 'rgba(245,158,11,0.4)' },
        MISSING: { bg: 'rgba(239,68,68,0.12)', fg: 'var(--danger)', border: 'rgba(239,68,68,0.4)' },
    };

    // "11.6–12.1" when the portion ranges make a spread, a single number otherwise.
    const span = (a: number, b: number, d = 1) => (fmt(a, d) === fmt(b, d) ? fmt(a, d) : `${fmt(Math.min(a, b), d)}–${fmt(Math.max(a, b), d)}`);
    const balanceText = (() => {
        if (!math || !ctx) return '';
        if (rawLb <= 0) return '';
        const k = viewUnit === 'g' ? G_PER_LB : 1, d = viewUnit === 'g' ? 0 : 1;
        const base = { u: viewUnit, raw: wNum(usedLb), produced: span(math.producedMinLb * k, math.producedMaxLb * k, d), waste: wNum(wasteLb) };
        // Missing = even the heaviest portions leave this much; over = even the lightest are too many.
        if (math.flag === 'MISSING') return t('balanceMissing', { ...base, diff: wNum(math.unaccountedMinLb) });
        if (math.unaccountedMaxLb < -math.toleranceLb) return t('balanceOver', { ...base, diff: wNum(-math.unaccountedMaxLb) });
        return t('balanceOk', { ...base, diff: span(Math.abs(math.unaccountedMinLb) * k, Math.abs(math.unaccountedMaxLb) * k, d) });
    })();
    const flagText = math?.flag === 'LOW' ? t('lowYield') : math?.flag === 'HIGH' && math.unaccountedMaxLb >= -math.toleranceLb ? t('highYield') : '';

    const cookPicker = ctx && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={sub}>{t('cooks')}</span>
            {ctx.cooks.map(c => {
                const on = cooks.includes(c.id);
                return (
                    <button key={c.id} type="button" onClick={() => setCooks(prev => on ? prev.filter(id => id !== c.id) : [...prev, c.id])}
                        style={{ minHeight: 36, padding: '0 12px', borderRadius: 999, border: on ? '1px solid rgba(16,185,129,0.5)' : '1px solid var(--border)', background: on ? 'rgba(16,185,129,0.12)' : 'transparent', color: on ? 'var(--success)' : 'var(--text-secondary)', fontFamily: 'inherit', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer' }}>
                        {on ? '✓ ' : ''}{c.name}
                    </button>
                );
            })}
        </div>
    );
    // Bolas are numbered by themselves; portions made with leftovers sit between them without a number.
    const bolas = ctx ? [...ctx.today].reverse().filter(b => !b.fromLeftovers) : [];
    const bolasToday = bolas.length;
    const bolaNumber = new Map(bolas.map((b, i) => [b.id, i + 1]));

    return (
        <div style={overlay} onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
            <div style={card} role="dialog" aria-modal="true">
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem', paddingBottom: '0.6rem' }}>
                    <div>
                        <div style={{ fontSize: '1.35rem', fontWeight: 700, lineHeight: 1.15 }}>{ctx ? t('title', { name: display(ctx.raw) }) : t('loading')}</div>
                        <div style={{ ...sub, marginTop: 2 }}>{t('subtitle')}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        <span style={sub}>{t('viewIn')}</span>
                        {unitToggle(viewUnit, setViewUnit, t('viewIn'))}
                    </div>
                </div>

                {error && <div style={{ padding: '0.6rem 0.8rem', borderRadius: '10px', border: '1px solid var(--danger)', color: 'var(--danger)', fontSize: '0.9rem', marginBottom: '0.5rem' }}>{error}</div>}

                {ctx && ctx.today.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '0.6rem 0 0.8rem', borderTop: '1px solid var(--border)' }}>
                        <div style={{ fontSize: '1rem', fontWeight: 600 }}>{t('todayTitle', { count: bolasToday })}</div>
                        {[...ctx.today].reverse().map(b => (
                            <div key={b.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '0.5rem 0.75rem', borderRadius: 12, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}>
                                <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                                    <div style={{ fontSize: '0.95rem', fontWeight: 700 }}>
                                        {b.fromLeftovers ? t('todayLeftovers') : `${t('todayBola', { n: bolaNumber.get(b.id) ?? 1 })} · ${w(b.rawWeightLb)}`}
                                        <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}> · {new Date(b.createdAt).toLocaleTimeString(locale === 'es' ? 'es-US' : 'en-US', { hour: 'numeric', minute: '2-digit' })}</span>
                                    </div>
                                    <div style={sub}>
                                        {b.outputs.filter(o => o.qty > 0).map(o => `${display(o)} ${fmt(o.qty, 0)}`).join(' · ')}
                                        {!b.fromLeftovers && b.outputs.some(o => o.leftoverG > 0) ? ` · ${t('leftoverBy', { list: b.outputs.filter(o => o.leftoverG > 0).map(o => `${o.leftoverG} g ${display(o)}`).join(', ') })}` : ''}
                                        {b.fromLeftovers ? `${b.outputs.some(o => o.qty > 0) ? ' · ' : ''}${t('leftoverMove', { list: b.outputs.filter(o => o.leftoverG !== 0).map(o => `${o.leftoverG > 0 ? '+' : '−'}${Math.abs(o.leftoverG)} g ${display(o)}`).join(', ') })}` : ''}
                                        {b.wasteWeightLb > 0 ? ` · ${t('todayWaste', { w: w(b.wasteWeightLb) })}` : ''}
                                        {b.cookNames ? ` · ${b.cookNames}` : ''}
                                    </div>
                                </div>
                                {confirmUndo === b.id ? (
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <button type="button" onClick={() => setConfirmUndo(null)} disabled={!!undoing}
                                            style={{ minHeight: 40, padding: '0 0.8rem', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: '0.85rem', cursor: 'pointer' }}>{t('cancel')}</button>
                                        <button type="button" onClick={() => undoBola(b.id)} disabled={!!undoing}
                                            style={{ minHeight: 40, padding: '0 0.8rem', borderRadius: 10, border: 'none', background: 'var(--danger)', color: '#fff', fontFamily: 'inherit', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer' }}>{undoing === b.id ? t('saving') : t(b.fromLeftovers ? 'todayUndoLeftovers' : 'todayUndoConfirm')}</button>
                                    </div>
                                ) : (
                                    <button type="button" onClick={() => setConfirmUndo(b.id)} disabled={!!undoing}
                                        style={{ minHeight: 40, padding: '0 0.8rem', borderRadius: 10, border: '1px solid var(--danger)', background: 'transparent', color: 'var(--danger)', fontFamily: 'inherit', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer' }}>{t('todayUndo')}</button>
                                )}
                            </div>
                        ))}
                    </div>
                )}

                {ctx && view === 'bola' && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '0.6rem 0', borderTop: '1px solid var(--border)' }}>
                        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>{t('sobTitle')}</div>
                            <div style={sub}>{ctx.products.some(p => p.leftoverG > 0) ? ctx.products.filter(p => p.leftoverG > 0).map(p => `${display(p)} ${p.leftoverG} g`).join(' · ') : t('sobNone')}</div>
                        </div>
                        <button type="button" onClick={() => { setError(null); setView('sobras'); }}
                            style={{ minHeight: 44, padding: '0 0.9rem', borderRadius: 12, border: '1px solid var(--accent-primary)', background: 'transparent', color: 'var(--accent-primary)', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer' }}>{t('sobOpen')}</button>
                    </div>
                )}

                {ctx && view === 'sobras' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.8rem 0', borderTop: '1px solid var(--border)' }}>
                        <div><div style={{ fontSize: '1rem', fontWeight: 600 }}>{t('sobOpen')}</div><div style={sub}>{t('sobHint')}</div></div>
                        {ctx.products.map(p => {
                            const n = sobQty[p.id] ?? 0;
                            // The cut doesn't add up to these portions: fine if older, unlogged leftovers went in.
                            const short = n > 0 && p.leftoverG - sobRemaining(p) < n * (p.portionMinG ?? p.portionWeightG) - 5;
                            return (
                                <div key={p.id} className="inv-k-proc" style={{ padding: '0.5rem 0.75rem', borderRadius: '12px', background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.45)' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
                                        <div style={{ minWidth: 0, flex: '1 1 160px' }}>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 600 }}>{display(p)}</div>
                                            <div style={sub}>{t('sobHave', { g: p.leftoverG })} · {t('perPortion', { g: span(p.portionMinG ?? p.portionWeightG, p.portionMaxG ?? p.portionWeightG, 0) })}</div>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                            <button type="button" aria-label="−" style={stepBtn(false)} onClick={() => setSobQty(q => ({ ...q, [p.id]: Math.max(0, (q[p.id] ?? 0) - 1) }))}>−</button>
                                            <input type="number" inputMode="numeric" min="0" step="1" value={n}
                                                onChange={e => setSobQty(q => ({ ...q, [p.id]: Math.max(0, parseInt(e.target.value || '0', 10) || 0) }))}
                                                style={{ ...stepNum, width: 72, fontSize: '1.2rem', fontFamily: 'inherit', textAlign: 'center' }} aria-label={display(p)} />
                                            <button type="button" aria-label="+" style={stepBtn(true)} onClick={() => setSobQty(q => ({ ...q, [p.id]: (q[p.id] ?? 0) + 1 }))}>+</button>
                                        </div>
                                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, ...sub }}>
                                            {t('sobRemain')}
                                            <input type="number" inputMode="numeric" min="0" step="1" value={sobLeft[p.id] ?? ''} placeholder={String(sobExpected(p))}
                                                onChange={e => setSobLeft(l => ({ ...l, [p.id]: e.target.value }))}
                                                aria-label={`${t('sobRemain')} · ${display(p)}`}
                                                style={{ width: 76, height: 44, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-secondary)', color: 'var(--text-primary)', fontSize: '1.05rem', fontWeight: 600, textAlign: 'center', fontFamily: 'inherit' }} />
                                            g
                                        </label>
                                    </div>
                                    {short && <div style={{ fontSize: '0.8rem', color: 'var(--warning)', paddingTop: 4 }}>{t('sobShort', { have: p.leftoverG, need: Math.round(n * p.portionWeightG) })}</div>}
                                </div>
                            );
                        })}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', paddingTop: '0.5rem', flexWrap: 'wrap' }}>
                            {cookPicker}
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" disabled={busy} onClick={() => { if (initialView === 'sobras') onClose(); else setView('bola'); }}
                                    style={{ minHeight: 48, padding: '0 1rem', borderRadius: '12px', border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: '0.95rem', fontWeight: 600, cursor: 'pointer' }}>{t('cancel')}</button>
                                <button type="button" onClick={saveSobras} disabled={!sobReady || busy}
                                    style={{ minHeight: 48, padding: '0 1.1rem', borderRadius: '12px', border: 'none', background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))', color: '#fff', fontFamily: 'inherit', fontSize: '0.95rem', fontWeight: 600, cursor: sobReady && !busy ? 'pointer' : 'default', opacity: sobReady && !busy ? 1 : 0.5 }}>
                                    {busy ? t('saving') : t('sobSave')}
                                </button>
                            </div>
                        </div>
                        {sobChanged && cooks.length === 0 && <div style={{ ...sub, textAlign: 'right' }}>{t('needCookSob')}</div>}
                    </div>
                )}

                {ctx && view === 'bola' && (<>
                    {bolasToday > 0 && <div style={{ fontSize: '0.95rem', fontWeight: 600, padding: '0.2rem 0 0.5rem', color: 'var(--accent-primary)' }}>{t('todayNext', { n: bolasToday + 1 })}</div>}
                    {hasPieces && step(1, t('ballTitle'), t('ballHint'), (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                {ctx.pieces.map(p => {
                                    const on = pieceId === p.id;
                                    return (
                                        <button key={p.id} type="button" onClick={() => { setPieceId(p.id); setRawWeight(''); }}
                                            style={{ minHeight: 48, padding: '0 14px', borderRadius: 12, border: on ? '2px solid var(--accent-primary)' : '1px solid var(--border)', background: on ? 'rgba(59,130,246,0.12)' : 'var(--bg-secondary)', color: 'var(--text-primary)', fontFamily: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 6 }}>
                                            <span style={{ fontSize: '1.15rem', fontWeight: 700 }}>#{p.number}</span>
                                            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{p.weightLb != null ? w(p.weightLb) : t('ballWeigh')}</span>
                                        </button>
                                    );
                                })}
                                <button type="button" onClick={() => { setPieceId('MANUAL'); setRawWeight(''); }}
                                    style={{ minHeight: 48, padding: '0 14px', borderRadius: 12, border: pieceId === 'MANUAL' ? '2px solid var(--accent-primary)' : '1px dashed var(--border)', background: pieceId === 'MANUAL' ? 'rgba(59,130,246,0.12)' : 'transparent', color: 'var(--text-secondary)', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer' }}>
                                    {t('ballOther')}
                                </button>
                            </div>
                            {piece && piece.weightLb != null && (
                                <div style={{ fontSize: '0.95rem' }}>{t('ballChosen', { n: piece.number, w: w(piece.weightLb) })}</div>
                            )}
                            {looseG >= 5 && (
                                <button type="button" role="checkbox" aria-checked={useLoose} onClick={() => setUseLoose(v => !v)}
                                    style={{ alignSelf: 'flex-start', minHeight: 44, padding: '0 12px', borderRadius: 10, border: useLoose ? '1px solid rgba(16,185,129,0.5)' : '1px solid var(--border)', background: useLoose ? 'rgba(16,185,129,0.12)' : 'transparent', color: useLoose ? 'var(--success)' : 'var(--text-secondary)', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: 5, border: '2px solid currentColor', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>{useLoose ? '✓' : ''}</span>
                                    {t('looseUse', { g: looseG })}
                                    {ctx.looseBreakdown.length > 0 && <span style={{ fontWeight: 500 }}>({ctx.looseBreakdown.map(b => `${display(b)} ${b.g} g`).join(' · ')})</span>}
                                </button>
                            )}
                            {((piece && piece.weightLb == null) || pieceId === 'MANUAL') && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <input type="number" inputMode="decimal" min="0" step="any" value={rawWeight} onChange={e => setRawWeight(e.target.value)} placeholder={rawUnit === 'g' ? '0' : '0.0'} style={numBox} aria-label={t('rawWeight')} />
                                    {unitToggle(rawUnit, setRawUnit, t('rawWeight'))}
                                    <span style={sub}>{t('ballWeighFirst')}</span>
                                </div>
                            )}
                        </div>
                    ))}

                    {!hasPieces && step(1, t('step1Title'), perUnitHint ? `${t('step1Hint')} ${perUnitHint}` : t('step1Hint'), (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <button type="button" aria-label="−" style={stepBtn(false)} onClick={() => setUnits(u => Math.max(0, u - 1))}>−</button>
                                <div style={stepNum}>{units}<span style={{ fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('pieces')}</span></div>
                                <button type="button" aria-label="+" style={stepBtn(true)} onClick={() => setUnits(u => u + 1)}>+</button>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <input type="number" inputMode="decimal" min="0" step="any" value={rawWeight} onChange={e => setRawWeight(e.target.value)} placeholder={rawUnit === 'g' ? '0' : '0.0'} style={numBox} aria-label={t('rawWeight')} />
                                {unitToggle(rawUnit, setRawUnit, t('rawWeight'))}
                                {rawLb > 0 && <span style={sub}>= {rawUnit === 'g' ? `${fmt(rawLb, 2)} lb` : `${Math.round(rawLb * G_PER_LB)} g`}</span>}
                            </div>
                        </div>
                    ))}

                    {step(2, t('step2Title'), t('step2Hint'), (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <input type="number" inputMode="decimal" min="0" step="any" value={waste} onChange={e => setWaste(e.target.value)} placeholder={wasteUnit === 'g' ? '0' : '0.0'} style={numBox} aria-label={t('step2Title')} />
                            <div role="radiogroup" aria-label={t('step2Title')} style={{ display: 'flex', gap: 2, padding: 3, borderRadius: 10, background: 'rgba(127,127,127,0.12)' }}>
                                {(['g', 'lb'] as const).map(u => (
                                    <button key={u} type="button" role="radio" aria-checked={wasteUnit === u}
                                        onClick={() => {
                                            if (u === wasteUnit) return;
                                            const v = parseFloat(waste);
                                            if (v > 0) setWaste(u === 'g' ? String(Math.round(v * 453.59237)) : fmt(v / 453.59237, 2));
                                            setWasteUnit(u);
                                        }}
                                        style={{ minWidth: 44, minHeight: 40, borderRadius: 8, border: 'none', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: wasteUnit === u ? 700 : 500, background: wasteUnit === u ? 'var(--bg-primary)' : 'transparent', color: wasteUnit === u ? 'var(--text-primary)' : 'var(--text-secondary)', cursor: 'pointer' }}>
                                        {u}
                                    </button>
                                ))}
                            </div>
                            {tag('var(--merma)', t('tagMerma'))}
                            <span style={sub}>{ctx.merma ? t('mermaGoesTo', { name: display(ctx.merma) }) : t('noMerma')}</span>
                        </div>
                    ))}

                    {step(3, t('step3Title'), t('step3Hint'), (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            {ctx.products.map(p => (
                                <div key={p.id} className="inv-k-proc" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', padding: '0.5rem 0.75rem', borderRadius: '12px', background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.45)' }}>
                                    <div style={{ minWidth: 0, flex: '1 1 160px' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><span style={{ fontSize: '0.95rem', fontWeight: 600 }}>{display(p)}</span>{tag('var(--accent-secondary)', t('tagPortions'))}</div>
                                        <div style={sub}>{t('perPortion', { g: span(p.portionMinG ?? p.portionWeightG, p.portionMaxG ?? p.portionWeightG, 0) })}</div>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                        <button type="button" aria-label="−" style={stepBtn(false)} onClick={() => setQty(q => ({ ...q, [p.id]: Math.max(0, (q[p.id] ?? 0) - 1) }))}>−</button>
                                        <input type="number" inputMode="numeric" min="0" step="1" value={qty[p.id] ?? 0}
                                            onChange={e => setQty(q => ({ ...q, [p.id]: Math.max(0, parseInt(e.target.value || '0', 10) || 0) }))}
                                            style={{ ...stepNum, width: 86, fontSize: '1.2rem', fontFamily: 'inherit', textAlign: 'center' }} aria-label={display(p)} />
                                        <button type="button" aria-label="+" style={stepBtn(true)} onClick={() => setQty(q => ({ ...q, [p.id]: (q[p.id] ?? 0) + 1 }))}>+</button>
                                    </div>
                                    {/* Left short of a portion: stays as loose meat, not merma. */}
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, ...sub }}>
                                        {t('leftoverShort')}
                                        <input type="number" inputMode="numeric" min="0" step="1" value={left[p.id] ?? ''} placeholder="0"
                                            onChange={e => setLeft(l => ({ ...l, [p.id]: e.target.value }))}
                                            aria-label={`${t('leftoverShort')} · ${display(p)}`}
                                            style={{ width: 72, height: 44, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-secondary)', color: 'var(--text-primary)', fontSize: '1.05rem', fontWeight: 600, textAlign: 'center', fontFamily: 'inherit' }} />
                                        g
                                    </label>
                                </div>
                            ))}
                        </div>
                    ))}

                    {/* live result */}
                    {math && rawLb > 0 && anyPortion && (
                        <div style={{ margin: '0.6rem 0 0.2rem', padding: '0.8rem 0.9rem', borderRadius: '12px', background: FLAG[math.flag].bg, border: `1px solid ${FLAG[math.flag].border}`, display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
                                <span style={{ fontSize: '0.95rem', fontWeight: 600, color: FLAG[math.flag].fg }}>{t('yield')}</span>
                                <span style={{ fontSize: '1.7rem', fontWeight: 700, lineHeight: 1, color: FLAG[math.flag].fg }}>{span(math.yieldMinPct, math.yieldMaxPct, 0)}% <span style={{ fontSize: '0.8rem', fontWeight: 500 }}>· {t('expected', { min: fmt(ctx.band.min, 0), max: fmt(ctx.band.max, 0) })}{math.flag === 'OK' ? ' ✓' : ''}</span></span>
                            </div>
                            <div style={{ height: 8, borderRadius: 999, background: 'rgba(127,127,127,0.18)', position: 'relative', overflow: 'hidden' }}>
                                <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.min(100, Math.max(0, math.yieldPct))}%`, background: FLAG[math.flag].fg, borderRadius: 999 }} />
                                <div style={{ position: 'absolute', left: `${ctx.band.min}%`, top: -2, bottom: -2, width: 2, background: 'rgba(127,127,127,0.6)' }} />
                                <div style={{ position: 'absolute', left: `${ctx.band.max}%`, top: -2, bottom: -2, width: 2, background: 'rgba(127,127,127,0.6)' }} />
                            </div>
                            <div style={{ fontSize: '0.85rem', color: FLAG[math.flag].fg }}>{balanceText}{flagText ? ` · ${flagText}` : ''}</div>
                        </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', paddingTop: '0.75rem', flexWrap: 'wrap' }}>
                        {cookPicker}
                        <div style={{ display: 'flex', gap: 8 }}>
                            <button type="button" onClick={onClose} disabled={busy} style={{ minHeight: 48, padding: '0 1rem', borderRadius: '12px', border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: '0.95rem', fontWeight: 600, cursor: 'pointer' }}>{t('cancel')}</button>
                            <button type="button" onClick={confirm} disabled={!ready || busy}
                                style={{ minHeight: 48, padding: '0 1.1rem', borderRadius: '12px', border: 'none', background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))', color: '#fff', fontFamily: 'inherit', fontSize: '0.95rem', fontWeight: 600, cursor: ready && !busy ? 'pointer' : 'default', opacity: ready && !busy ? 1 : 0.5 }}>
                                {busy ? t('saving') : t('confirm')}
                            </button>
                        </div>
                    </div>
                    {!ready && (rawLb > 0 || anyPortion || cooks.length > 0) && (
                        <div style={{ ...sub, textAlign: 'right', paddingTop: 4 }}>
                            {!pickedBall ? t('needBall') : rawLb <= 0 ? t('needRaw') : !anyPortion ? t('needPortions') : t('needCook')}
                        </div>
                    )}
                </>)}
            </div>
        </div>
    );
}
