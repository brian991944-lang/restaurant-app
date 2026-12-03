'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getAuditSheet, saveAuditCount, getAuditUnassigned, setAuditEquipment, type AuditSheet } from '@/app/actions/audit';
import { getPrepUsers } from '@/app/actions/users';
import { unitLabel } from '@/lib/purchaseUnits';

// "Contar" tab (everyone). One list in walking order: each fridge / freezer is a
// section header and every item sits under its one home. Type a number per item
// ("40+12" adds up, for an item split across two places) and save. Capture
// only — saving never changes stock. Admins can also add an item to a section
// or change where an item is counted. No backdrop-filter / transform / filter /
// perspective / will-change here.

interface Props {
    locale: 'es' | 'en';
    isAdmin: boolean;
}

/** "40+12" → 52, "12,5" → 12.5. Blank → null (not counted). Anything else → NaN. */
function parseQty(raw: string): number | null {
    const text = raw.trim().replace(/,/g, '.');
    if (text === '') return null;
    const parts = text.split('+').map(p => p.trim());
    let sum = 0;
    for (const p of parts) {
        if (!/^\d+(\.\d+)?$/.test(p)) return NaN;
        sum += Number(p);
    }
    return sum;
}

const fmt = (n: number) => Number(n.toFixed(2)).toString();

export default function ConteoSheet({ locale, isAdmin }: Props) {
    const t = useTranslations('Conteo');
    const [sheet, setSheet] = useState<AuditSheet | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [values, setValues] = useState<Record<string, string>>({});
    const [users, setUsers] = useState<{ id: string; name: string | null }[]>([]);
    const [who, setWho] = useState('');
    const [timing, setTiming] = useState<'ANTES_DE_ABRIR' | 'AL_CIERRE' | ''>('');
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
    const [unassigned, setUnassigned] = useState<{ id: string; name: string; nameEs: string | null }[]>([]);
    const [addPick, setAddPick] = useState<Record<string, string>>({});

    const load = useCallback(async () => {
        const res = await getAuditSheet();
        if (res.success) { setSheet(res.sheet); setLoadError(null); }
        else setLoadError(res.error);
        if (isAdmin) {
            const un = await getAuditUnassigned();
            if (un.success) setUnassigned(un.options);
        }
    }, [isAdmin]);

    useEffect(() => { load(); }, [load]);
    useEffect(() => { getPrepUsers().then(setUsers).catch(() => setUsers([])); }, []);

    const allItems = useMemo(() => (sheet ? sheet.equipment.flatMap(e => e.items) : []), [sheet]);
    const parsed = useMemo(() => {
        const out: Record<string, number | null> = {};
        for (const item of allItems) out[item.id] = parseQty(values[item.id] ?? '');
        return out;
    }, [allItems, values]);
    const filled = allItems.filter(i => parsed[i.id] !== null && !Number.isNaN(parsed[i.id])).length;
    const invalid = allItems.filter(i => Number.isNaN(parsed[i.id])).length;

    const itemName = (i: { name: string; nameEs: string | null }) => (locale === 'es' && i.nameEs ? i.nameEs : i.name);
    const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale === 'es' ? 'es-US' : 'en-US', {
        weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
    }), [locale]);

    const save = async () => {
        setMessage(null);
        if (invalid > 0) { setMessage({ kind: 'error', text: t('errInvalid') }); return; }
        if (filled === 0) { setMessage({ kind: 'error', text: t('errEmpty') }); return; }
        if (!who) { setMessage({ kind: 'error', text: t('errWho') }); return; }
        if (!timing) { setMessage({ kind: 'error', text: t('errTiming') }); return; }
        setSaving(true);
        const lines = allItems
            .filter(i => parsed[i.id] !== null && !Number.isNaN(parsed[i.id]))
            .map(i => ({ ingredientId: i.id, qty: parsed[i.id] as number }));
        const res = await saveAuditCount({ countedByName: who, timing, lines });
        setSaving(false);
        if (!res.success) { setMessage({ kind: 'error', text: res.error }); return; }
        setMessage({ kind: 'ok', text: t('saved', { count: res.saved }) });
        setValues({});
        await load();
    };

    const assign = async (ingredientId: string, equipmentId: string | null) => {
        const res = await setAuditEquipment(ingredientId, equipmentId);
        if (!res.success) { setMessage({ kind: 'error', text: res.error }); return; }
        setValues(v => { const next = { ...v }; delete next[ingredientId]; return next; });
        await load();
    };

    if (loadError) return <p style={{ marginTop: '2rem', color: 'var(--danger)' }}>{loadError}</p>;
    if (!sheet) return <p style={{ marginTop: '2rem', color: 'var(--text-secondary)' }}>{t('loading')}</p>;

    const field: React.CSSProperties = {
        height: '48px', padding: '0 0.75rem', borderRadius: '10px', border: '1px solid var(--border)',
        background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: '1rem', maxWidth: '100%',
    };
    const zoneLabel = (zone: string) => (zone === 'PATIO' ? t('zonePatio') : t('zoneCocina'));

    return (
        <div style={{ marginTop: '2rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <style>{`
                .cnt-card { border: 1px solid var(--border); border-radius: 14px; overflow: hidden; background: var(--bg-primary); }
                .cnt-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 0.75rem; padding: 0.85rem 1rem; background: var(--bg-secondary); }
                .cnt-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; padding: 0.6rem 1rem; border-top: 1px solid var(--border); }
                .cnt-name { flex: 1 1 220px; min-width: 0; }
                .cnt-input { width: 120px; height: 48px; border-radius: 10px; border: 1.5px solid var(--border); background: var(--bg-primary);
                    color: var(--text-primary); font-size: 1.15rem; font-weight: 600; text-align: center; }
                .cnt-input.bad { border-color: var(--danger); }
            `}</style>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                <p style={{ margin: 0, color: 'var(--text-secondary)', flex: '1 1 260px' }}>
                    {sheet.lastCount
                        ? t('lastCount', { date: dateFmt.format(new Date(sheet.lastCount.createdAt)), who: sheet.lastCount.countedByName, count: sheet.lastCount.lines })
                        : t('noCountYet')}
                </p>
                <strong style={{ fontSize: '1.05rem' }}>{t('progress', { filled, total: allItems.length })}</strong>
            </div>

            {sheet.equipment.map(eq => (
                <section key={eq.id} className="cnt-card" aria-label={locale === 'es' ? eq.nameEs : eq.nameEn}>
                    <div className="cnt-head">
                        <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{locale === 'es' ? eq.nameEs : eq.nameEn}</h2>
                        <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                            {zoneLabel(eq.zone)} · {t('itemCount', { count: eq.items.length })}
                        </span>
                    </div>
                    {eq.items.length === 0 && (
                        <div className="cnt-row" style={{ color: 'var(--text-secondary)' }}>{t('emptySection')}</div>
                    )}
                    {eq.items.map(item => {
                        const value = values[item.id] ?? '';
                        const p = parsed[item.id];
                        const bad = Number.isNaN(p);
                        const parent = locale === 'es' && item.parentNameEs ? item.parentNameEs : item.parentName;
                        return (
                            <div key={item.id} className="cnt-row">
                                <div className="cnt-name">
                                    <label htmlFor={`cnt-${item.id}`} style={{ fontWeight: 600, display: 'block' }}>{itemName(item)}</label>
                                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                        {parent ? `${parent} · ` : ''}
                                        {item.lastQty === null ? t('neverCounted') : t('lastQty', { qty: fmt(item.lastQty), unit: unitLabel(item.metric, locale) })}
                                    </span>
                                </div>
                                {isAdmin && (
                                    <select aria-label={t('storedIn', { name: itemName(item) })} value={eq.id} style={{ ...field, width: '210px' }}
                                        onChange={e => assign(item.id, e.target.value === '' ? null : e.target.value)}>
                                        {sheet.equipment.map(o => <option key={o.id} value={o.id}>{locale === 'es' ? o.nameEs : o.nameEn}</option>)}
                                        <option value="">{t('doNotCount')}</option>
                                    </select>
                                )}
                                <input id={`cnt-${item.id}`} className={`cnt-input${bad ? ' bad' : ''}`} inputMode="text" autoComplete="off"
                                    placeholder={t('placeholder')} value={value} aria-invalid={bad}
                                    onChange={e => setValues(v => ({ ...v, [item.id]: e.target.value }))} />
                                <span style={{ width: '64px', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                                    {p !== null && !bad && value.includes('+') ? `= ${fmt(p as number)} ` : ''}{unitLabel(item.metric, locale)}
                                </span>
                            </div>
                        );
                    })}
                    {isAdmin && unassigned.length > 0 && (
                        <div className="cnt-row">
                            <select aria-label={t('addTo', { name: locale === 'es' ? eq.nameEs : eq.nameEn })} value={addPick[eq.id] ?? ''}
                                style={{ ...field, flex: '1 1 240px' }}
                                onChange={e => setAddPick(a => ({ ...a, [eq.id]: e.target.value }))}>
                                <option value="">{t('addPlaceholder')}</option>
                                {unassigned.map(o => <option key={o.id} value={o.id}>{itemName(o)}</option>)}
                            </select>
                            <button type="button" disabled={!addPick[eq.id]} style={{ ...field, cursor: 'pointer', fontWeight: 600 }}
                                onClick={async () => { const id = addPick[eq.id]; if (!id) return; setAddPick(a => ({ ...a, [eq.id]: '' })); await assign(id, eq.id); }}>
                                {t('add')}
                            </button>
                        </div>
                    )}
                </section>
            ))}

            <div className="cnt-card" style={{ padding: '1rem', display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                <select aria-label={t('who')} value={who} onChange={e => setWho(e.target.value)} style={{ ...field, flex: '1 1 200px' }}>
                    <option value="">{t('who')}</option>
                    {users.filter(u => u.name).map(u => <option key={u.id} value={u.name as string}>{u.name}</option>)}
                    {isAdmin && <option value={t('adminName')}>{t('adminName')}</option>}
                </select>
                <select aria-label={t('timing')} value={timing} onChange={e => setTiming(e.target.value as typeof timing)} style={{ ...field, flex: '1 1 200px' }}>
                    <option value="">{t('timing')}</option>
                    <option value="ANTES_DE_ABRIR">{t('timingOpen')}</option>
                    <option value="AL_CIERRE">{t('timingClose')}</option>
                </select>
                <button type="button" className="btn-primary" disabled={saving} onClick={save} style={{ height: '48px', padding: '0 1.5rem', fontSize: '1rem' }}>
                    {saving ? t('saving') : t('save')}
                </button>
                {message && (
                    <p role="status" style={{ margin: 0, flex: '1 1 100%', fontWeight: 600, color: message.kind === 'ok' ? 'var(--success)' : 'var(--danger)' }}>
                        {message.text}
                    </p>
                )}
                <p style={{ margin: 0, flex: '1 1 100%', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('hint')}</p>
            </div>
        </div>
    );
}
