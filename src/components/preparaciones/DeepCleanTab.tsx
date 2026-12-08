'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { Check, Camera, X } from 'lucide-react';
import { getDeepCleanOverview, type DeepCleanOverview, type DeepCleanHistoryEntry } from '@/app/actions/deepClean';
import DeepCleanCompleteModal from './DeepCleanCompleteModal';

/** Full-size before/after viewer. Loads the big JPEGs only when opened. */
export function DeepCleanPhotoViewer({ title, beforeUrl, afterUrl, onClose }: { title: string; beforeUrl: string | null; afterUrl: string | null; onClose: () => void }) {
    const t = useTranslations('DeepClean');
    const pane = (label: string, url: string | null) => (
        <div style={{ flex: 1, minWidth: '240px', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <span style={{ fontWeight: 600, color: '#fff' }}>{label}</span>
            {url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt={label} style={{ width: '100%', maxHeight: '70vh', objectFit: 'contain', borderRadius: '8px', background: '#000' }} />
            ) : (
                <div style={{ aspectRatio: '4 / 3', borderRadius: '8px', border: '1px dashed rgba(255,255,255,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,0.6)' }}>{t('no_photo')}</div>
            )}
        </div>
    );
    return (
        <div onClick={onClose} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: '1100px', maxWidth: '100%', maxHeight: '95vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#fff' }}>
                    <strong style={{ fontSize: '1.1rem' }}>{title}</strong>
                    <button type="button" aria-label={t('close')} onClick={onClose} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer', minWidth: '44px', minHeight: '44px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <X size={26} />
                    </button>
                </div>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                    {pane(t('before'), beforeUrl)}
                    {pane(t('after'), afterUrl)}
                </div>
            </div>
        </div>
    );
}

/** Small before/after thumbnails; a tap opens the full photos. */
export function DeepCleanThumbs({ beforeThumbUrl, afterThumbUrl, onOpen, size = 56 }: { beforeThumbUrl: string | null; afterThumbUrl: string | null; onOpen: () => void; size?: number }) {
    const t = useTranslations('DeepClean');
    if (!beforeThumbUrl && !afterThumbUrl) return null;
    const thumb = (url: string | null, label: string) => url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={label} title={label} loading="lazy" style={{ width: size, height: size, objectFit: 'cover', borderRadius: '6px', border: '1px solid var(--border)', display: 'block' }} />
    ) : (
        <span title={label} style={{ width: size, height: size, borderRadius: '6px', border: '1px dashed var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', fontSize: '0.65rem' }}>—</span>
    );
    return (
        <button type="button" onClick={onOpen} aria-label={t('view_photos')} title={t('view_photos')}
            style={{ display: 'inline-flex', gap: '0.3rem', background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}>
            {thumb(beforeThumbUrl, t('before'))}
            {thumb(afterThumbUrl, t('after'))}
        </button>
    );
}

const big = (url: string | null) => (url ? url.replace(/-thumb\.jpg$/, '.jpg') : null);

/**
 * The Limpieza Profunda tab: each deep-cleaning task with when it was last done
 * and a Completar button (photos required), then the history with photos.
 */
export default function DeepCleanTab({ cooks }: { cooks: { id: string; name: string }[] }) {
    const t = useTranslations('DeepClean');
    const locale = useLocale();
    const [data, setData] = useState<DeepCleanOverview | null>(null);
    const [completing, setCompleting] = useState<{ ingredientId: string; name: string; assignmentId?: string } | null>(null);
    const [viewing, setViewing] = useState<DeepCleanHistoryEntry | null>(null);

    const load = useCallback(async () => setData(await getDeepCleanOverview()), []);
    useEffect(() => {
        let cancelled = false;
        getDeepCleanOverview().then(d => { if (!cancelled) setData(d); });
        return () => { cancelled = true; };
    }, []);

    const fmt = (iso: string | null) => iso ? new Date(iso).toLocaleString(locale === 'es' ? 'es-PE' : 'en-US', {
        weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
    }) : '';

    if (!data) return <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>…</div>;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('intro')}</p>
            {!data.photosReady && (
                <p style={{ margin: 0, padding: '0.75rem 1rem', borderRadius: '8px', background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)', fontSize: '0.9rem' }}>{t('photos_pending')}</p>
            )}

            {data.tasks.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)' }}>{t('no_tasks')}</p>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1rem' }}>
                    {data.tasks.map(task => (
                        <div key={task.ingredientId} className="glass-panel" style={{ padding: '1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', borderRadius: '12px' }}>
                            <strong style={{ fontSize: '1.05rem' }}>{task.name}</strong>
                            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                {task.last ? t('last_done', { date: fmt(task.last.completedAt) }) : t('never_done')}
                                {task.last && task.last.cookNames.length > 0 ? ` · ${t('by', { names: task.last.cookNames.join(', ') })}` : ''}
                            </span>
                            {task.last && (
                                <DeepCleanThumbs beforeThumbUrl={task.last.beforeThumbUrl} afterThumbUrl={task.last.afterThumbUrl} onOpen={() => setViewing(task.last)} />
                            )}
                            <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                                {task.todayDone ? (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: 'var(--success)', fontWeight: 600 }}><Check size={18} /> {t('done_today')}</span>
                                ) : (
                                    <>
                                        <button type="button" className="btn-primary" disabled={!data.photosReady}
                                            onClick={() => setCompleting({ ingredientId: task.ingredientId, name: task.name, assignmentId: task.todayAssignmentId ?? undefined })}
                                            style={{ minHeight: '44px', padding: '0.5rem 1rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                                            <Camera size={18} /> {t('complete_btn')}
                                        </button>
                                        {task.todayAssignmentId && <span style={{ fontSize: '0.8rem', color: 'var(--warning)' }}>{t('on_today_list')}</span>}
                                    </>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <div>
                <h3 style={{ margin: '0 0 0.75rem 0' }}>{t('history_title')}</h3>
                {data.history.length === 0 ? (
                    <p style={{ color: 'var(--text-secondary)' }}>{t('no_history')}</p>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        {data.history.map(h => (
                            <div key={h.assignmentId} style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.75rem 1rem', borderRadius: '10px', border: '1px solid var(--border)', background: 'rgba(255,255,255,0.02)' }}>
                                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                                    <strong>{h.taskName}</strong>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                        {fmt(h.completedAt)}{h.cookNames.length > 0 ? ` · ${t('by', { names: h.cookNames.join(', ') })}` : ''}
                                    </span>
                                </div>
                                {h.afterThumbUrl || h.beforeThumbUrl ? (
                                    <DeepCleanThumbs beforeThumbUrl={h.beforeThumbUrl} afterThumbUrl={h.afterThumbUrl} onOpen={() => setViewing(h)} />
                                ) : (
                                    <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('no_photo')}</span>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {completing && (
                <DeepCleanCompleteModal
                    ingredientId={completing.ingredientId}
                    taskName={completing.name}
                    assignmentId={completing.assignmentId}
                    cooks={cooks}
                    onClose={() => setCompleting(null)}
                    onDone={() => { setCompleting(null); void load(); }}
                />
            )}
            {viewing && (
                <DeepCleanPhotoViewer
                    title={`${viewing.taskName} · ${fmt(viewing.completedAt)}`}
                    beforeUrl={viewing.beforeUrl ?? big(viewing.beforeThumbUrl)}
                    afterUrl={viewing.afterUrl ?? big(viewing.afterThumbUrl)}
                    onClose={() => setViewing(null)}
                />
            )}
        </div>
    );
}
