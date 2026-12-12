'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getAuditSheet, saveAuditCount, getAuditUnassigned, setAuditEquipment, type AuditSheet } from '@/app/actions/audit';
import { getPrepUsers } from '@/app/actions/users';
import { unitLabel } from '@/lib/purchaseUnits';
import { Snowflake, Refrigerator } from 'lucide-react';

// Inventario "Lista" and "Mapa" tabs (everyone), one component so typed counts
// survive switching between them. Lista: one list in walking order, each fridge
// / freezer a section header with every item under its one home. Mapa: an
// Afuera / Adentro switch, one tile per fridge, and the tapped fridge's items. Type a number per item
// ("40+12" adds up, for an item split across two places) and save. Capture
// only — saving never changes stock. Outside a count each row shows live stock
// (Inventory frozen + thawing, as Ventas hoy does) with the last count underneath. Admins can also add an item to a section
// or change where an item is counted. No backdrop-filter / transform / filter /
// perspective / will-change here.
//
// A count is a task you start: the page opens as a plain A–Z ingredient list
// (search + fridge + category filters), and "Iniciar conteo" at the top left
// turns the count boxes on. Saving or cancelling turns them off again.

interface Props {
    locale: 'es' | 'en';
    isAdmin: boolean;
    view: 'LIST' | 'MAP';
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

/** Lowercase, accents stripped — so "camaron" finds "Camarón". */
const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function ConteoSheet({ locale, isAdmin, view }: Props) {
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
    const [zone, setZone] = useState<'PATIO' | 'COCINA'>('PATIO');
    const [picked, setPicked] = useState<Record<string, string>>({});
    const [counting, setCounting] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [search, setSearch] = useState('');
    const [eqFilter, setEqFilter] = useState('');
    const [catFilter, setCatFilter] = useState('');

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
        setCounting(false);
        setConfirmDiscard(false);
        await load();
    };

    const startCount = () => { setMessage(null); setConfirmDiscard(false); setCounting(true); };
    const cancelCount = () => {
        // Typed numbers are only thrown away on a second, explicit tap.
        if (Object.values(values).some(v => v.trim() !== '') && !confirmDiscard) { setConfirmDiscard(true); return; }
        setValues({}); setMessage(null); setConfirmDiscard(false); setCounting(false);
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
    const zoneLabel = (z: string) => (z === 'PATIO' ? t('zonePatio') : t('zoneCocina'));
    const eqName = (e: { nameEs: string; nameEn: string }) => (locale === 'es' ? e.nameEs : e.nameEn);
    const isCounted = (id: string) => parsed[id] !== null && !Number.isNaN(parsed[id]);
    const inZone = sheet.equipment.filter(e => e.zone === zone);
    // Mapa shows one fridge at a time: the tapped one, else the first in this area that holds items.
    const selected = inZone.find(e => e.id === picked[zone]) ?? inZone.find(e => e.items.length > 0) ?? inZone[0] ?? null;
    // Lista is ingredients only: one flat A–Z list, no fridge sections (the fridge is a small note on the row).
    // Mapa shows the tapped fridge as a section.
    type Group = { key: string; eq: (typeof sheet.equipment)[number] | null; rows: { item: (typeof allItems)[number]; eq: (typeof sheet.equipment)[number] }[] };
    const catName = (i: { categoryName: string | null; categoryNameEs: string | null }) =>
        (locale === 'es' && i.categoryNameEs ? i.categoryNameEs : i.categoryName) ?? '';
    const categories = Array.from(new Set(allItems.map(catName).filter(Boolean))).sort((a, b) => a.localeCompare(b, locale));
    const needle = fold(search.trim());
    const groups: Group[] = view === 'LIST'
        ? [{
            key: 'all', eq: null,
            rows: sheet.equipment.flatMap(eq => eq.items.map(item => ({ item, eq })))
                .filter(r => (!eqFilter || r.eq.id === eqFilter) && (!catFilter || catName(r.item) === catFilter)
                    && (!needle || fold(itemName(r.item)).includes(needle)))
                .sort((a, b) => itemName(a.item).localeCompare(itemName(b.item), locale)),
        }]
        : selected ? [{ key: selected.id, eq: selected, rows: selected.items.map(item => ({ item, eq: selected })) }] : [];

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
                .cnt-where { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-weight: 600; white-space: nowrap; }
                .cnt-where.frz { background: rgba(59, 130, 246, 0.14); color: var(--accent-primary); }
                .cnt-where.fri { background: rgba(16, 185, 129, 0.14); color: var(--success); }
                .cnt-task { position: sticky; top: 0.5rem; z-index: 5; padding: 1rem; display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center;
                    border: 2px solid var(--accent-primary); overflow: visible; }
                .cnt-zone { display: flex; justify-content: center; }
                .cnt-zone > div { display: inline-flex; gap: 4px; padding: 4px; border-radius: 12px; background: var(--bg-secondary); }
                .cnt-zone button { min-width: 130px; height: 48px; padding: 0 1.25rem; border-radius: 9px; border: 1.5px solid transparent; background: transparent;
                    color: var(--text-primary); font-size: 1rem; font-weight: 500; cursor: pointer; }
                .cnt-zone button.active { background: var(--bg-primary); border-color: var(--text-primary); font-weight: 700; }
                .cnt-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
                .cnt-tile { min-height: 112px; text-align: left; padding: 0.8rem 0.95rem; border-radius: 14px; border: 1.5px solid var(--border); background: var(--bg-primary);
                    color: var(--text-primary); cursor: pointer; display: flex; flex-direction: column; gap: 4px; font: inherit; }
                .cnt-tile.active { border: 2.5px solid var(--accent-primary); }
                .cnt-tile .k { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.04em; color: var(--text-secondary); }
                .cnt-tile .n { font-size: 1.05rem; font-weight: 600; }
                .cnt-tile .m { font-size: 0.85rem; color: var(--text-secondary); }
            `}</style>

            {!counting ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem 1rem', alignItems: 'center' }}>
                    <button type="button" className="btn-primary" onClick={startCount} disabled={allItems.length === 0}
                        style={{ height: '48px', padding: '0 1.5rem', fontSize: '1rem' }}>
                        {t('start')}
                    </button>
                    <p style={{ margin: 0, color: 'var(--text-secondary)', flex: '1 1 260px' }}>
                        {sheet.lastCount
                            ? t('lastCount', { date: dateFmt.format(new Date(sheet.lastCount.createdAt)), who: sheet.lastCount.countedByName, count: sheet.lastCount.lines })
                            : t('noCountYet')}
                    </p>
                    {message && (
                        <p role="status" style={{ margin: 0, flex: '1 1 100%', fontWeight: 600, color: message.kind === 'ok' ? 'var(--success)' : 'var(--danger)' }}>
                            {message.text}
                        </p>
                    )}
                </div>
            ) : (
                <div className="cnt-card cnt-task">
                    <strong style={{ fontSize: '1.05rem', flex: '1 1 100%' }}>{t('inProgress')} · {t('progress', { filled, total: allItems.length })}</strong>
                    <select aria-label={t('who')} value={who} onChange={e => setWho(e.target.value)} style={{ ...field, flex: '1 1 180px' }}>
                        <option value="">{t('who')}</option>
                        {users.filter(u => u.name).map(u => <option key={u.id} value={u.name as string}>{u.name}</option>)}
                        {isAdmin && <option value={t('adminName')}>{t('adminName')}</option>}
                    </select>
                    <select aria-label={t('timing')} value={timing} onChange={e => setTiming(e.target.value as typeof timing)} style={{ ...field, flex: '1 1 180px' }}>
                        <option value="">{t('timing')}</option>
                        <option value="ANTES_DE_ABRIR">{t('timingOpen')}</option>
                        <option value="AL_CIERRE">{t('timingClose')}</option>
                    </select>
                    <button type="button" className="btn-primary" disabled={saving} onClick={save} style={{ height: '48px', padding: '0 1.5rem', fontSize: '1rem' }}>
                        {saving ? t('saving') : t('save')}
                    </button>
                    <button type="button" disabled={saving} onClick={cancelCount} style={{ ...field, cursor: 'pointer', fontWeight: 600 }}>
                        {confirmDiscard ? t('discardConfirm') : t('cancel')}
                    </button>
                    {message && (
                        <p role="status" style={{ margin: 0, flex: '1 1 100%', fontWeight: 600, color: message.kind === 'ok' ? 'var(--success)' : 'var(--danger)' }}>
                            {message.text}
                        </p>
                    )}
                    <p style={{ margin: 0, flex: '1 1 100%', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('hint')}</p>
                </div>
            )}

            {view === 'LIST' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
                    <input type="search" aria-label={t('search')} placeholder={t('search')} value={search} onChange={e => setSearch(e.target.value)}
                        style={{ ...field, flex: '2 1 240px' }} />
                    <select aria-label={t('filterEquipment')} value={eqFilter} onChange={e => setEqFilter(e.target.value)} style={{ ...field, flex: '1 1 200px' }}>
                        <option value="">{t('filterEquipment')}</option>
                        {sheet.equipment.map(e => <option key={e.id} value={e.id}>{eqName(e)}</option>)}
                    </select>
                    <select aria-label={t('filterCategory')} value={catFilter} onChange={e => setCatFilter(e.target.value)} style={{ ...field, flex: '1 1 200px' }}>
                        <option value="">{t('filterCategory')}</option>
                        {categories.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                </div>
            )}

            {view === 'MAP' && (
                <>
                    <div className="cnt-zone">
                        <div role="group" aria-label={t('zoneGroup')}>
                            {(['PATIO', 'COCINA'] as const).map(z => (
                                <button key={z} type="button" aria-pressed={zone === z} className={zone === z ? 'active' : ''} onClick={() => setZone(z)}>
                                    {zoneLabel(z)}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="cnt-tiles">
                        {inZone.map(e => {
                            const done = e.items.filter(i => isCounted(i.id)).length;
                            return (
                                <button key={e.id} type="button" aria-pressed={selected?.id === e.id} className={`cnt-tile${selected?.id === e.id ? ' active' : ''}`}
                                    onClick={() => setPicked(p => ({ ...p, [zone]: e.id }))}>
                                    <span className="k">{e.isFreezer ? t('kindFreezer') : t('kindFridge')}</span>
                                    <span className="n">{eqName(e)}</span>
                                    <span className="m">{e.items.length === 0 ? t('emptySection') : t('tileProgress', { filled: done, total: e.items.length })}</span>
                                </button>
                            );
                        })}
                    </div>
                </>
            )}

            {groups.map(g => (
                <section key={g.key} className="cnt-card" aria-label={g.eq ? eqName(g.eq) : t('listLabel')}>
                    {g.eq && (
                        <div className="cnt-head">
                            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{eqName(g.eq)}</h2>
                            <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                                {zoneLabel(g.eq.zone)} · {t('itemCount', { count: g.rows.length })}
                            </span>
                        </div>
                    )}
                    {g.rows.length === 0 && (
                        <div className="cnt-row" style={{ color: 'var(--text-secondary)', borderTop: g.eq ? undefined : 'none' }}>{g.eq ? t('emptySection') : allItems.length === 0 ? t('emptyList') : t('noMatches')}</div>
                    )}
                    {g.rows.map(({ item, eq }, rowIndex) => {
                        const value = values[item.id] ?? '';
                        const p = parsed[item.id];
                        const bad = Number.isNaN(p);
                        const parent = locale === 'es' && item.parentNameEs ? item.parentNameEs : item.parentName;
                        return (
                            <div key={item.id} className="cnt-row" style={!g.eq && rowIndex === 0 ? { borderTop: 'none' } : undefined}>
                                <div className="cnt-name">
                                    {counting
                                        ? <label htmlFor={`cnt-${item.id}`} style={{ fontWeight: 600, display: 'block' }}>{itemName(item)}</label>
                                        : <span style={{ fontWeight: 600, display: 'block' }}>{itemName(item)}</span>}
                                    <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.35rem 0.5rem', marginTop: '0.25rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                        {/* Lista: where it lives, as a coloured pill (blue = freezer, green = fridge). Mapa already groups by fridge. */}
                                        {!g.eq && (
                                            <span className={`cnt-where ${eq.isFreezer ? 'frz' : 'fri'}`}>
                                                {eq.isFreezer ? <Snowflake size={14} aria-hidden /> : <Refrigerator size={14} aria-hidden />}
                                                {eqName(eq)}
                                            </span>
                                        )}
                                        <span>
                                            {parent ? `${parent} · ` : ''}
                                            {item.lastQty === null ? t('neverCounted') : t('lastQty', { qty: fmt(item.lastQty), unit: unitLabel(item.metric, locale) })}
                                        </span>
                                    </span>
                                </div>
                                {isAdmin && (
                                    <select aria-label={t('storedIn', { name: itemName(item) })} value={eq.id} style={{ ...field, width: '210px' }}
                                        onChange={e => assign(item.id, e.target.value === '' ? null : e.target.value)}>
                                        {sheet.equipment.map(o => <option key={o.id} value={o.id}>{locale === 'es' ? o.nameEs : o.nameEn}</option>)}
                                        <option value="">{t('doNotCount')}</option>
                                    </select>
                                )}
                                {counting ? (
                                    <>
                                        <input id={`cnt-${item.id}`} className={`cnt-input${bad ? ' bad' : ''}`} inputMode="text" autoComplete="off"
                                            placeholder={t('placeholder')} value={value} aria-invalid={bad}
                                            onChange={e => setValues(v => ({ ...v, [item.id]: e.target.value }))} />
                                        <span style={{ width: '64px', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                                            {p !== null && !bad && value.includes('+') ? `= ${fmt(p as number)} ` : ''}{unitLabel(item.metric, locale)}
                                        </span>
                                    </>
                                ) : (
                                    // Live stock (count minus Toast sales since), same number as Ventas hoy.
                                    // Below zero shows in red: more was sold than was counted, so it needs a recount.
                                    <span style={{ minWidth: '110px', textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.2rem' }}>
                                        <span title={t('stockNow')} style={{ fontSize: '1.05rem', fontWeight: 600, color: item.stock < 0 ? 'var(--danger)' : undefined }}>
                                            {`${fmt(item.stock)} ${unitLabel(item.metric, locale)}`}
                                        </span>
                                        {/* Frozen items kept in a freezer: how much is still frozen and how much is already thawed in the fridge.
                                            Items whose home is a fridge (carnes, Brian Dec 11: "shouldn't be ever frozen") show the total only. */}
                                        {item.trackFreezer && eq.isFreezer && (
                                            <span style={{ display: 'flex', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600 }}>
                                                <span className="cnt-where frz"><Snowflake size={12} aria-hidden />{t('frozenQty', { qty: fmt(item.frozen) })}</span>
                                                <span className="cnt-where fri"><Refrigerator size={12} aria-hidden />{t('fridgeQty', { qty: fmt(item.fridge) })}</span>
                                            </span>
                                        )}
                                    </span>
                                )}
                            </div>
                        );
                    })}
                    {g.eq && isAdmin && unassigned.length > 0 && (
                        <div className="cnt-row">
                            <select aria-label={t('addTo', { name: locale === 'es' ? g.eq!.nameEs : g.eq!.nameEn })} value={addPick[g.eq!.id] ?? ''}
                                style={{ ...field, flex: '1 1 240px' }}
                                onChange={e => setAddPick(a => ({ ...a, [g.eq!.id]: e.target.value }))}>
                                <option value="">{t('addPlaceholder')}</option>
                                {unassigned.map(o => <option key={o.id} value={o.id}>{itemName(o)}</option>)}
                            </select>
                            <button type="button" disabled={!addPick[g.eq!.id]} style={{ ...field, cursor: 'pointer', fontWeight: 600 }}
                                onClick={async () => { const id = addPick[g.eq!.id]; if (!id) return; setAddPick(a => ({ ...a, [g.eq!.id]: '' })); await assign(id, g.eq!.id); }}>
                                {t('add')}
                            </button>
                        </div>
                    )}
                </section>
            ))}
        </div>
    );
}
