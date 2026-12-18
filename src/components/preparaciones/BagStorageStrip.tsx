'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Archive, Plus, Refrigerator, Snowflake, Trash2, X } from 'lucide-react';
import { closeStoredBag, deleteStoredBag, getBagStorage, storeBags, type BagLocation, type BagStorageTask, type StoredBagRow } from '@/app/actions/storedBags';
import { expiryDate, formatLabelDate, shelfLifeDays } from '@/lib/labels';

// Guardar sobras: a strip on Preparaciones › Hoy, one card per storage task
// (corazón de cebolla, sobras de tomate). "Guardar bolsas" logs one or more
// bags, each with its own weight; every save adds bags. "Ver bolsas" lists what
// is stored, bag by bag, where cooks mark a bag used or thrown out.

interface Props {
    cooks: { id: string; name: string }[];
    locale: 'es' | 'en';
    /** After a save: one label per bag, with its weight and where it went. */
    onStored: (labels: { ingredientId: string; name: string; cookNames: string; quantity: string; storage: BagLocation }[]) => void;
}

const overlay: React.CSSProperties = { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' };
const panel: React.CSSProperties = { background: 'var(--bg-primary)', padding: '1.5rem', borderRadius: '12px', width: '460px', maxWidth: '100%', maxHeight: '90vh', overflowY: 'auto', border: '1px solid var(--border)' };
const input: React.CSSProperties = { width: '120px', height: '48px', padding: '0 0.75rem', border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: '1.2rem', fontWeight: 600, textAlign: 'center' };

export function formatGrams(g: number): string {
    if (g >= 1000) return `${Number((g / 1000).toFixed(2))} kg`;
    return `${Number(g.toFixed(1))} g`;
}

export default function BagStorageStrip({ cooks, locale, onStored }: Props) {
    const t = useTranslations('BagStorage');
    const tp = useTranslations('PrepSchedule');
    const [tasks, setTasks] = useState<BagStorageTask[]>([]);
    const [storing, setStoring] = useState<BagStorageTask | null>(null);
    const [viewing, setViewing] = useState<string | null>(null);

    const load = useCallback(async () => setTasks(await getBagStorage()), []);
    useEffect(() => { load(); }, [load]);

    if (tasks.length === 0) return null;
    const viewingTask = tasks.find(x => x.ingredientId === viewing) ?? null;

    return (
        <div style={{ marginBottom: '1.5rem' }}>
            <h3 style={{ margin: '0 0 0.75rem 0', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Archive size={18} /> {t('title')}
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.75rem' }}>
                {tasks.map(task => {
                    const total = task.bags.reduce((s, b) => s + b.weightG, 0);
                    const fridge = task.bags.filter(b => b.location === 'FRIDGE').length;
                    const freezer = task.bags.length - fridge;
                    return (
                        <div key={task.ingredientId} className="glass-panel" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                            <div style={{ fontWeight: 600 }}>{task.name}</div>
                            <div style={{ fontSize: '0.95rem' }}>
                                {task.bags.length === 0 ? (
                                    <span style={{ color: 'var(--text-secondary)' }}>{t('nothing_stored')}</span>
                                ) : (
                                    <>
                                        <b>{t('bags_count', { count: task.bags.length })}</b> · <b>{formatGrams(total)}</b>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                                            {[fridge ? t('in_fridge', { count: fridge }) : null, freezer ? t('in_freezer', { count: freezer }) : null].filter(Boolean).join(' · ')}
                                        </div>
                                    </>
                                )}
                            </div>
                            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <button className="btn-primary" onClick={() => setStoring(task)} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.5rem 0.9rem' }}>
                                    <Plus size={16} /> {t('store_btn')}
                                </button>
                                {task.bags.length > 0 && (
                                    <button className="btn-secondary" onClick={() => setViewing(task.ingredientId)} style={{ padding: '0.5rem 0.9rem' }}>
                                        {t('view_btn')}
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {storing && (
                <StoreBagsModal
                    task={storing}
                    cooks={cooks}
                    onClose={() => setStoring(null)}
                    onSaved={(bags, cookNames) => {
                        const task = storing;
                        setStoring(null);
                        load();
                        onStored(bags.map(b => ({ ingredientId: task.ingredientId, name: task.name, cookNames, quantity: formatGrams(b.weightG), storage: b.location })));
                    }}
                    t={t}
                    tp={tp}
                />
            )}

            {viewingTask && (
                <BagListModal task={viewingTask} cooks={cooks} locale={locale} onClose={() => setViewing(null)} onChanged={load} t={t} tp={tp} />
            )}
        </div>
    );
}

type T = ReturnType<typeof useTranslations>;

function StoreBagsModal({ task, cooks, onClose, onSaved, t, tp }: {
    task: BagStorageTask; cooks: { id: string; name: string }[]; onClose: () => void;
    onSaved: (bags: StoredBagRow[], cookNames: string) => void; t: T; tp: T;
}) {
    const [weights, setWeights] = useState<string[]>(['']);
    const [location, setLocation] = useState<BagLocation>(task.lastLocation);
    const [selected, setSelected] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const parsed = weights.map(w => parseFloat(w.replace(',', '.')));
    const filled = parsed.filter(w => Number.isFinite(w) && w > 0);
    const hasBad = weights.some((w, i) => w.trim() !== '' && !(parsed[i] > 0));
    const total = filled.reduce((s, w) => s + w, 0);
    const canSave = !saving && filled.length > 0 && !hasBad && selected.length > 0;

    const save = async () => {
        if (!canSave) return;
        setSaving(true);
        setError(null);
        const res = await storeBags({ ingredientId: task.ingredientId, weightsG: filled, location, userIds: selected });
        setSaving(false);
        if (res.success) onSaved(res.bags, res.cookNames);
        else setError(t(`err_${res.code}`));
    };

    const locButton = (value: BagLocation, Icon: typeof Snowflake, label: string) => {
        const on = location === value;
        const days = shelfLifeDays(value, task.fridgeDays, task.freezerDays);
        return (
            <button type="button" onClick={() => setLocation(value)}
                style={{ flex: 1, minHeight: '56px', borderRadius: '10px', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.15rem', border: `2px solid ${on ? 'var(--accent-primary)' : 'var(--border)'}`, background: on ? 'rgba(59,130,246,0.12)' : 'transparent', color: 'var(--text-primary)' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 600 }}><Icon size={16} /> {label}</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{t('lasts_days', { count: days })}</span>
            </button>
        );
    };

    return (
        <div style={overlay}>
            <div style={panel}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                    <div>
                        <h3 style={{ margin: '0 0 0.25rem 0' }}>{t('store_title')}</h3>
                        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{task.name}</p>
                    </div>
                    <button onClick={onClose} aria-label={tp('cancel')} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}><X size={20} /></button>
                </div>

                <p style={{ fontWeight: 600, margin: '1.25rem 0 0.5rem 0' }}>{t('where_label')}</p>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                    {locButton('FRIDGE', Refrigerator, t('fridge'))}
                    {locButton('FREEZER', Snowflake, t('freezer'))}
                </div>

                <p style={{ fontWeight: 600, margin: '1.25rem 0 0.25rem 0' }}>{t('weights_label')}</p>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: '0 0 0.6rem 0' }}>{t('weights_hint')}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    {weights.map((w, i) => (
                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                            <span style={{ width: '5.5rem', color: 'var(--text-secondary)' }}>{t('bag_n', { n: i + 1 })}</span>
                            <input type="number" inputMode="decimal" min="0" step="1" autoFocus={i === weights.length - 1}
                                aria-label={t('bag_n', { n: i + 1 })}
                                value={w}
                                onChange={e => setWeights(prev => prev.map((x, j) => (j === i ? e.target.value : x)))}
                                style={{ ...input, borderColor: w.trim() !== '' && !(parsed[i] > 0) ? 'var(--danger)' : 'var(--border)' }} />
                            <span style={{ color: 'var(--text-secondary)' }}>g</span>
                            {weights.length > 1 && (
                                <button type="button" aria-label={t('remove_bag')} onClick={() => setWeights(prev => prev.filter((_, j) => j !== i))}
                                    style={{ marginLeft: 'auto', background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', minWidth: '40px', minHeight: '40px' }}>
                                    <Trash2 size={18} />
                                </button>
                            )}
                        </div>
                    ))}
                </div>
                {weights.length < 30 && (
                    <button type="button" className="btn-secondary" onClick={() => setWeights(prev => [...prev, ''])}
                        style={{ marginTop: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.5rem 0.9rem' }}>
                        <Plus size={16} /> {t('add_bag')}
                    </button>
                )}
                {filled.length > 0 && (
                    <p style={{ fontWeight: 600, margin: '0.75rem 0 0 0' }}>{t('total_line', { count: filled.length, total: formatGrams(total) })}</p>
                )}

                <p style={{ fontWeight: 600, margin: '1.25rem 0 0.5rem 0' }}>{tp('complete_title')}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.25rem' }}>
                    {cooks.map(u => (
                        <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minHeight: '44px', cursor: 'pointer', padding: '0.5rem 0.75rem', borderRadius: '8px', background: selected.includes(u.id) ? 'rgba(34,197,94,0.1)' : 'transparent', border: `1px solid ${selected.includes(u.id) ? 'rgba(34,197,94,0.4)' : 'var(--border)'}` }}>
                            <input type="checkbox" checked={selected.includes(u.id)}
                                onChange={() => setSelected(prev => (prev.includes(u.id) ? prev.filter(id => id !== u.id) : [...prev, u.id]))}
                                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: 'var(--accent-primary)' }} />
                            <span style={{ fontSize: '1rem' }}>{u.name}</span>
                        </label>
                    ))}
                </div>

                {error && <p style={{ color: 'var(--danger)', margin: '0 0 1rem 0' }}>{error}</p>}
                <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
                    <button onClick={onClose} className="btn-secondary">{tp('cancel')}</button>
                    <button onClick={save} className="btn-primary" disabled={!canSave} style={{ opacity: canSave ? 1 : 0.5 }}>
                        {saving ? t('saving') : t('save_btn', { count: filled.length || 1 })}
                    </button>
                </div>
            </div>
        </div>
    );
}

function BagListModal({ task, cooks, locale, onClose, onChanged, t, tp }: {
    task: BagStorageTask; cooks: { id: string; name: string }[]; locale: 'es' | 'en';
    onClose: () => void; onChanged: () => Promise<void> | void; t: T; tp: T;
}) {
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [byName, setByName] = useState('');
    const total = task.bags.reduce((s, b) => s + b.weightG, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const act = async (bag: StoredBagRow, kind: 'USED' | 'DISCARDED' | 'DELETE') => {
        setBusy(bag.id);
        setError(null);
        const res = kind === 'DELETE' ? await deleteStoredBag(bag.id) : await closeStoredBag(bag.id, kind, byName || undefined);
        if (!res.success) setError(t(`err_${res.code}`));
        await onChanged();
        setBusy(null);
    };

    return (
        <div style={overlay}>
            <div style={{ ...panel, width: '560px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                    <div>
                        <h3 style={{ margin: '0 0 0.25rem 0' }}>{task.name}</h3>
                        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('bags_count', { count: task.bags.length })} · {formatGrams(total)}</p>
                    </div>
                    <button onClick={onClose} aria-label={tp('cancel')} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}><X size={20} /></button>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: '1rem 0 0.75rem 0' }}>
                    <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{t('who_label')}</span>
                    <select value={byName} onChange={e => setByName(e.target.value)}
                        style={{ flex: 1, padding: '0.5rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>
                        <option value="">—</option>
                        {cooks.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                    </select>
                </label>

                {task.bags.length === 0 ? (
                    <p style={{ color: 'var(--text-secondary)' }}>{t('nothing_stored')}</p>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        {task.bags.map((bag, i) => {
                            const stored = new Date(bag.storedAt);
                            const expires = expiryDate(stored, bag.location, shelfLifeDays(bag.location, task.fridgeDays, task.freezerDays));
                            const expired = expires < today;
                            return (
                                <div key={bag.id} style={{ border: `1px solid ${expired ? 'var(--danger)' : 'var(--border)'}`, borderRadius: '10px', padding: '0.6rem 0.75rem', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', opacity: busy === bag.id ? 0.5 : 1 }}>
                                    <div style={{ flex: '1 1 180px' }}>
                                        <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                            {t('bag_n', { n: i + 1 })} · {formatGrams(bag.weightG)}
                                            {bag.location === 'FREEZER' ? <Snowflake size={14} /> : <Refrigerator size={14} />}
                                        </div>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                                            {t('stored_on', { date: formatLabelDate(stored, locale) })}{bag.storedByName ? ` · ${bag.storedByName}` : ''}
                                        </div>
                                        <div style={{ fontSize: '0.8rem', fontWeight: 600, color: expired ? 'var(--danger)' : 'var(--text-secondary)' }}>
                                            {expired ? t('expired_on', { date: formatLabelDate(expires, locale) }) : t('use_by', { date: formatLabelDate(expires, locale) })}
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                                        <button className="btn-primary" disabled={!!busy} onClick={() => act(bag, 'USED')} style={{ padding: '0.45rem 0.8rem' }}>{t('used_btn')}</button>
                                        <button className="btn-secondary" disabled={!!busy} onClick={() => act(bag, 'DISCARDED')} style={{ padding: '0.45rem 0.8rem' }}>{t('discard_btn')}</button>
                                        {bag.storedToday && (
                                            <button disabled={!!busy} aria-label={t('delete_btn')} title={t('delete_btn')} onClick={() => act(bag, 'DELETE')}
                                                style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', minWidth: '40px', minHeight: '40px' }}>
                                                <Trash2 size={18} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
                {error && <p style={{ color: 'var(--danger)', margin: '0.75rem 0 0 0' }}>{error}</p>}
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', margin: '1rem 0 0 0' }}>{t('list_hint')}</p>
            </div>
        </div>
    );
}
