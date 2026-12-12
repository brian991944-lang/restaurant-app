'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink } from 'lucide-react';
import ImageUpload from '@/components/ui/ImageUpload';
import { getMenuPromoAdmin, saveMenuPromo, type MenuPromoAdmin } from '@/app/actions/menuPromo';

/** ISO -> 'YYYY-MM-DDTHH:mm' in the browser's own time zone (the restaurant's). */
function toLocalInput(iso: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const inputStyle: React.CSSProperties = {
    width: '100%', padding: '0.6rem 0.75rem', borderRadius: '8px',
    border: '1px solid var(--border)', background: 'var(--bg-secondary)',
    color: 'var(--text-primary)', fontSize: '1rem', minHeight: '44px'
};
const labelStyle: React.CSSProperties = { fontWeight: 600, fontSize: '0.95rem' };
const helpStyle: React.CSSProperties = { color: 'var(--text-secondary)', fontSize: '0.85rem', margin: 0 };

/**
 * The pop-up over the table iPads' menu. Once an image is uploaded here it
 * replaces the coded Nochebuena pop-up; the switch turns it on or off. Saving
 * makes every iPad re-download the menu on its next check (about 2 minutes).
 */
export default function PromoTab() {
    const t = useTranslations('MenuAdmin');
    const [loaded, setLoaded] = useState<MenuPromoAdmin | null>(null);
    const [enabled, setEnabled] = useState(false);
    const [imageUrl, setImageUrl] = useState<string | null>(null);
    const [labelEn, setLabelEn] = useState('');
    const [labelEs, setLabelEs] = useState('');
    const [endsAt, setEndsAt] = useState('');
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

    const apply = (p: MenuPromoAdmin) => {
        setLoaded(p);
        setEnabled(p.enabled);
        setImageUrl(p.imageUrl);
        setLabelEn(p.labelEn);
        setLabelEs(p.labelEs);
        setEndsAt(toLocalInput(p.endsAt));
    };

    useEffect(() => {
        getMenuPromoAdmin().then(apply).catch(() => setMessage({ text: t('promo_err_load'), error: true }));
    }, [t]);

    const handleSave = async () => {
        setSaving(true);
        setMessage(null);
        try {
            const res = await saveMenuPromo({
                enabled: enabled && !!imageUrl,
                imageUrl,
                labelEn,
                labelEs,
                endsAt: endsAt ? new Date(endsAt).toISOString() : null,
            });
            if (!res.success || !res.promo) {
                setMessage({ text: res.error ?? t('promo_err_save'), error: true });
            } else {
                apply(res.promo);
                setMessage({ text: t('promo_saved'), error: false });
            }
        } catch {
            setMessage({ text: t('promo_err_save'), error: true });
        } finally {
            setSaving(false);
        }
    };

    if (!loaded) {
        return <p style={helpStyle}>{message?.text ?? t('promo_loading')}</p>;
    }

    const switchOn = enabled && !!imageUrl;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', maxWidth: '720px' }}>
            <div>
                <h2 style={{ fontSize: '1.4rem', marginBottom: '0.35rem' }}>{t('promo_title')}</h2>
                <p style={helpStyle}>{t('promo_help')}</p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <span style={labelStyle}>{t('promo_image')}</span>
                <ImageUpload
                    dualResolution
                    currentUrl={imageUrl ?? undefined}
                    placeholder={t('promo_upload')}
                    // The iPads show the 2400 px copy; phones only see it in preview.
                    onUploadComplete={(url, fullUrl) => setImageUrl(fullUrl ?? url)}
                    onRemove={() => { setImageUrl(null); setEnabled(false); }}
                />
                {!imageUrl && <p style={helpStyle}>{t('promo_no_image')}</p>}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <button
                    type="button"
                    role="switch"
                    aria-checked={switchOn}
                    disabled={!imageUrl}
                    onClick={() => setEnabled(v => !v)}
                    style={{
                        width: '56px', height: '32px', borderRadius: '999px', border: 'none', padding: 0,
                        background: switchOn ? 'var(--accent-primary)' : 'var(--border)',
                        position: 'relative', cursor: imageUrl ? 'pointer' : 'not-allowed', flex: 'none',
                        opacity: imageUrl ? 1 : 0.5
                    }}
                >
                    <span style={{
                        position: 'absolute', top: '4px', left: switchOn ? '28px' : '4px',
                        width: '24px', height: '24px', borderRadius: '50%', background: '#fff',
                        transition: 'left 150ms ease'
                    }} />
                </button>
                <span style={labelStyle}>{t('promo_switch')}: {switchOn ? t('promo_on') : t('promo_off')}</span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <span style={labelStyle}>{t('promo_label_en')}</span>
                    <input style={inputStyle} value={labelEn} maxLength={40} onChange={e => setLabelEn(e.target.value)} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <span style={labelStyle}>{t('promo_label_es')}</span>
                    <input style={inputStyle} value={labelEs} maxLength={40} onChange={e => setLabelEs(e.target.value)} />
                </label>
            </div>
            <p style={{ ...helpStyle, marginTop: '-0.75rem' }}>{t('promo_label_help')}</p>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxWidth: '320px' }}>
                <span style={labelStyle}>{t('promo_ends')}</span>
                <input type="datetime-local" style={inputStyle} value={endsAt} onChange={e => setEndsAt(e.target.value)} />
                <span style={helpStyle}>{t('promo_ends_help')}</span>
            </label>

            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    style={{
                        padding: '0.7rem 1.5rem', borderRadius: '8px', border: 'none', minHeight: '44px',
                        background: 'var(--accent-primary)', color: '#fff', fontWeight: 600, fontSize: '1rem',
                        cursor: saving ? 'wait' : 'pointer', opacity: saving ? 0.7 : 1
                    }}
                >
                    {saving ? t('promo_saving') : t('promo_save')}
                </button>
                <a
                    href="/menu?promo=1"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: 'var(--accent-primary)', textDecoration: 'none' }}
                >
                    {t('promo_preview')} <ExternalLink size={14} />
                </a>
            </div>
            {message && (
                <p style={{ margin: 0, color: message.error ? 'var(--status-danger, #dc2626)' : 'var(--status-success, #16a34a)' }}>
                    {message.text}
                </p>
            )}
        </div>
    );
}
