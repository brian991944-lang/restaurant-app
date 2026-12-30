'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Camera, X } from 'lucide-react';
import { compressDeepCleanPhoto, uploadDeepCleanPhoto, type DeepCleanPhotoKind } from '@/lib/deepCleanUpload';
import { completeDeepCleanTask } from '@/app/actions/deepClean';
import { getBusinessDate } from '@/lib/businessDay';
import { withTimeout, logPrepFailure, failureReason } from '@/lib/prepTaskClient';

type Photo = { full: Blob; thumb: Blob; previewUrl: string };

interface Props {
    ingredientId: string;
    taskName: string;
    assignmentId?: string;
    cooks: { id: string; name: string }[];
    onClose: () => void;
    /** Called once the task is saved as done with its photos. */
    onDone: (result: { assignmentId?: string; cookNames: string; beforeThumbUrl: string | null; afterThumbUrl: string }) => void;
}

/**
 * Completar for a Limpieza Profunda task: after photo required, before photo
 * optional, then who did it. No amount, no label, no inventory.
 */
export default function DeepCleanCompleteModal({ ingredientId, taskName, assignmentId, cooks, onClose, onDone }: Props) {
    const t = useTranslations('DeepClean');
    const tp = useTranslations('PrepSchedule');
    const [photos, setPhotos] = useState<{ antes?: Photo; despues?: Photo }>({});
    const [processing, setProcessing] = useState<DeepCleanPhotoKind | null>(null);
    const [selectedCooks, setSelectedCooks] = useState<string[]>([]);
    const [status, setStatus] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const inputs = { antes: useRef<HTMLInputElement>(null), despues: useRef<HTMLInputElement>(null) };

    // Free the preview object URLs when the modal goes away.
    const photosRef = useRef(photos);
    photosRef.current = photos;
    useEffect(() => () => {
        for (const p of Object.values(photosRef.current)) if (p) URL.revokeObjectURL(p.previewUrl);
    }, []);

    const pick = async (kind: DeepCleanPhotoKind, file: File | undefined) => {
        if (!file) return;
        setError(null);
        setProcessing(kind);
        try {
            const { full, thumb } = await compressDeepCleanPhoto(file);
            setPhotos(prev => {
                if (prev[kind]) URL.revokeObjectURL(prev[kind]!.previewUrl);
                return { ...prev, [kind]: { full, thumb, previewUrl: URL.createObjectURL(thumb) } };
            });
        } catch (e) {
            console.error('Limpieza Profunda photo failed:', e);
            setError(t('err_photo'));
        } finally {
            setProcessing(null);
            const input = inputs[kind].current;
            if (input) input.value = '';
        }
    };

    const remove = (kind: DeepCleanPhotoKind) => setPhotos(prev => {
        if (prev[kind]) URL.revokeObjectURL(prev[kind]!.previewUrl);
        const next = { ...prev };
        delete next[kind];
        return next;
    });

    const busy = status !== null;
    const canConfirm = !!photos.despues && selectedCooks.length > 0 && !busy && processing === null;

    const confirm = async () => {
        if (!photos.despues || selectedCooks.length === 0) return;
        setError(null);
        const businessDate = getBusinessDate(new Date());
        let after: { url: string; thumbUrl: string };
        let before: { url: string; thumbUrl: string } | null = null;
        try {
            setStatus(t('uploading'));
            after = await uploadDeepCleanPhoto(photos.despues, 'despues', businessDate);
            if (photos.antes) before = await uploadDeepCleanPhoto(photos.antes, 'antes', businessDate);
        } catch (e) {
            console.error('Limpieza Profunda upload failed:', e);
            setError(t('err_upload'));
            setStatus(null);
            return;
        }
        setStatus(t('saving'));
        let res: Awaited<ReturnType<typeof completeDeepCleanTask>>;
        try {
            // A retry after a lost answer finds the task already done and only refreshes its photos.
            res = await withTimeout(completeDeepCleanTask(ingredientId, selectedCooks, {
                afterUrl: after.url, afterThumbUrl: after.thumbUrl,
                beforeUrl: before?.url ?? null, beforeThumbUrl: before?.thumbUrl ?? null,
            }, assignmentId), 30_000);
        } catch (e) {
            console.error('completeDeepCleanTask failed', e);
            logPrepFailure('limpieza-profunda', failureReason(e));
            setError(`${tp('err_connection_retry')} (${failureReason(e)})`);
            setStatus(null);
            return;
        }
        if (!res.success) {
            setError(res.error === 'PHOTOS_NOT_READY' ? t('photos_pending') : t('err_save'));
            setStatus(null);
            return;
        }
        const cookNames = selectedCooks.map(id => cooks.find(c => c.id === id)?.name).filter(Boolean).join(', ');
        onDone({
            assignmentId: 'assignmentId' in res ? res.assignmentId : assignmentId,
            cookNames,
            beforeThumbUrl: before?.thumbUrl ?? null,
            afterThumbUrl: after.thumbUrl,
        });
    };

    const tile = (kind: DeepCleanPhotoKind) => {
        const photo = photos[kind];
        const label = kind === 'antes' ? t('photo_before') : t('photo_after');
        return (
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>
                    {label}{kind === 'despues' && <span style={{ color: 'var(--danger)' }}> *</span>}
                </span>
                <input ref={inputs[kind]} type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
                    onChange={(e) => pick(kind, e.target.files?.[0])} />
                {photo ? (
                    <div style={{ position: 'relative', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--border)', aspectRatio: '4 / 3', background: '#000' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={photo.previewUrl} alt={label} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, display: 'flex', gap: '0.4rem', padding: '0.4rem', background: 'linear-gradient(transparent, rgba(0,0,0,0.6))' }}>
                            <button type="button" disabled={busy} onClick={() => inputs[kind].current?.click()} className="btn-secondary"
                                style={{ flex: 1, minHeight: '40px', fontSize: '0.85rem', justifyContent: 'center' }}>{t('change_photo')}</button>
                            <button type="button" disabled={busy} onClick={() => remove(kind)} className="btn-secondary"
                                style={{ minHeight: '40px', fontSize: '0.85rem', justifyContent: 'center' }}>{t('remove_photo')}</button>
                        </div>
                    </div>
                ) : (
                    <button type="button" disabled={busy || processing !== null} onClick={() => inputs[kind].current?.click()}
                        style={{ aspectRatio: '4 / 3', width: '100%', borderRadius: '10px', border: `2px dashed ${kind === 'despues' ? 'var(--accent-primary)' : 'var(--border)'}`, background: 'rgba(255,255,255,0.03)', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', fontSize: '0.95rem' }}>
                        {processing === kind ? (
                            <span style={{ color: 'var(--text-secondary)' }}>{t('processing')}</span>
                        ) : (
                            <>
                                <Camera size={30} color={kind === 'despues' ? 'var(--accent-primary)' : 'var(--text-secondary)'} />
                                {t('take_photo')}
                            </>
                        )}
                    </button>
                )}
            </div>
        );
    };

    return (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
            <div style={{ position: 'relative', background: 'var(--bg-primary)', padding: '1.75rem', borderRadius: '12px', width: '560px', maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto', border: '1px solid var(--border)' }}>
                <button type="button" aria-label={t('close')} disabled={busy} onClick={onClose}
                    style={{ position: 'absolute', top: '0.75rem', right: '0.75rem', background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', minWidth: '44px', minHeight: '44px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <X size={22} />
                </button>
                <h3 style={{ margin: '0 0 0.4rem 0', paddingRight: '2.5rem' }}>{t('modal_title')}</h3>
                <p style={{ color: 'var(--text-secondary)', margin: '0 0 1.25rem 0' }}>{taskName}</p>

                <div style={{ display: 'flex', gap: '0.9rem', marginBottom: '0.5rem' }}>
                    {tile('antes')}
                    {tile('despues')}
                </div>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: '0 0 1.25rem 0' }}>{t('after_required')}</p>

                <p style={{ fontWeight: 600, margin: '0 0 0.5rem 0' }}>{t('who')}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.25rem' }}>
                    {cooks.map(u => (
                        <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minHeight: '44px', cursor: 'pointer', padding: '0.5rem 0.75rem', borderRadius: '8px', background: selectedCooks.includes(u.id) ? 'rgba(34,197,94,0.1)' : 'transparent', border: `1px solid ${selectedCooks.includes(u.id) ? 'rgba(34,197,94,0.4)' : 'var(--border)'}` }}>
                            <input type="checkbox" checked={selectedCooks.includes(u.id)} disabled={busy}
                                onChange={() => setSelectedCooks(prev => prev.includes(u.id) ? prev.filter(id => id !== u.id) : [...prev, u.id])}
                                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: 'var(--accent-primary)' }} />
                            <span style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>{u.name}</span>
                        </label>
                    ))}
                </div>

                {error && <p style={{ color: 'var(--danger)', margin: '0 0 1rem 0', fontWeight: 600 }}>{error}</p>}

                <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end', alignItems: 'center' }}>
                    {status && <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginRight: 'auto' }}>{status}</span>}
                    <button type="button" onClick={onClose} disabled={busy} className="btn-secondary">{tp('cancel')}</button>
                    <button type="button" onClick={confirm} disabled={!canConfirm} className="btn-primary">{tp('confirm')}</button>
                </div>
            </div>
        </div>
    );
}
