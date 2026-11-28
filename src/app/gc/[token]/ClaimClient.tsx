'use client';

import { useState, type CSSProperties, type FormEvent } from 'react';
import GiftCardPreview from '@/components/GiftCardPreview';
import { GIFT_CARD_DESIGNS, DEFAULT_DESIGN, designThumbUrl, type GiftCardDesign } from '@/lib/giftCard/designs';
import { claimGiftCard, type ClaimState, type ClaimErrorKey } from '@/app/actions/giftCardClaim';

type Lang = 'en' | 'es';

/** Both languages ship with the page (no next-intl outside [locale]); the toggle is at the top. */
const T = {
    en: {
        title: 'Your Fusionista Gift Card',
        amount: 'Amount',
        intro: 'Fill in the details below, pick a design, and we will email the gift card right away.',
        design: 'Pick a design',
        to: 'To (name on the card)',
        from: 'From (name on the card)',
        email: 'Email to send the card to',
        purchaser: 'Also send a copy to (optional)',
        message: 'Personal message in the email (optional)',
        preview: 'Preview',
        send: 'Send my gift card',
        sending: 'Sending…',
        optional: 'Optional',
        d: { 'regular-m': 'Classic', 'regular-f': 'Classic · flower', 'birthday-m': 'Birthday · party hat', 'birthday-f': 'Birthday · flowers', anniversary: 'Anniversary', holiday: 'Holidays' } as Record<GiftCardDesign, string>,
        pending_title: 'Almost there',
        pending_body: 'Your gift card will be ready as soon as the restaurant confirms the purchase. Please try this link again in a few minutes.',
        expired_title: 'This link has expired',
        expired_body: 'Please contact Fusionista at (862) 846-4874 and we will sort it out.',
        cancelled_title: 'This link is no longer valid',
        cancelled_body: 'Please contact Fusionista at (862) 846-4874 if you believe this is a mistake.',
        invalid_title: 'Link not found',
        invalid_body: 'Please check the link you received, or contact Fusionista at (862) 846-4874.',
        done_title: 'Your gift card is on its way!',
        done_body: (email: string) => `We sent it to ${email}. Check your spam folder if it does not show up in a few minutes.`,
        done_error: 'The card was created, but the email could not be sent just now. Please contact Fusionista at (862) 846-4874 and we will send it manually.',
        code: 'Gift Certificate Code',
        expires: 'Expires',
        err: {
            email: 'Please enter a valid email address.',
            purchaser_email: 'The second email address is not valid.',
            invalid: 'Link not found.',
            pending: 'The purchase has not been confirmed yet. Please try again in a few minutes.',
            expired: 'This link has expired.',
            cancelled: 'This link is no longer valid.',
            claimed: 'This link was already used.',
            failed: 'Something went wrong. Please try again.',
        } as Record<ClaimErrorKey, string>,
        footer: 'Fusionista, Modern Peruvian Cuisine · 14 Park St. Montclair NJ 07042 · (862) 846-4874',
    },
    es: {
        title: 'Tu Gift Card de Fusionista',
        amount: 'Monto',
        intro: 'Completa los datos, elige un diseño y te enviamos la gift card por correo al instante.',
        design: 'Elige un diseño',
        to: 'Para (nombre en la tarjeta)',
        from: 'De (nombre en la tarjeta)',
        email: 'Correo al que enviamos la tarjeta',
        purchaser: 'Enviar copia también a (opcional)',
        message: 'Mensaje personal en el correo (opcional)',
        preview: 'Vista previa',
        send: 'Enviar mi gift card',
        sending: 'Enviando…',
        optional: 'Opcional',
        d: { 'regular-m': 'Clásica', 'regular-f': 'Clásica · flor', 'birthday-m': 'Cumpleaños · gorrito', 'birthday-f': 'Cumpleaños · flores', anniversary: 'Aniversario', holiday: 'Fiestas' } as Record<GiftCardDesign, string>,
        pending_title: 'Ya casi',
        pending_body: 'Tu gift card estará lista en cuanto el restaurante confirme la compra. Vuelve a abrir este enlace en unos minutos.',
        expired_title: 'Este enlace venció',
        expired_body: 'Llámanos al (862) 846-4874 y lo resolvemos.',
        cancelled_title: 'Este enlace ya no es válido',
        cancelled_body: 'Si crees que es un error, llámanos al (862) 846-4874.',
        invalid_title: 'Enlace no encontrado',
        invalid_body: 'Revisa el enlace que recibiste o llámanos al (862) 846-4874.',
        done_title: '¡Tu gift card va en camino!',
        done_body: (email: string) => `La enviamos a ${email}. Si no llega en unos minutos, revisa la carpeta de spam.`,
        done_error: 'La tarjeta se creó, pero el correo no pudo salir en este momento. Llámanos al (862) 846-4874 y te la enviamos manualmente.',
        code: 'Código del certificado',
        expires: 'Vence',
        err: {
            email: 'Escribe un correo válido.',
            purchaser_email: 'El segundo correo no es válido.',
            invalid: 'Enlace no encontrado.',
            pending: 'La compra aún no está confirmada. Intenta de nuevo en unos minutos.',
            expired: 'Este enlace venció.',
            cancelled: 'Este enlace ya no es válido.',
            claimed: 'Este enlace ya fue usado.',
            failed: 'Algo salió mal. Intenta de nuevo.',
        } as Record<ClaimErrorKey, string>,
        footer: 'Fusionista, Modern Peruvian Cuisine · 14 Park St. Montclair NJ 07042 · (862) 846-4874',
    },
} as const;

const TEAL = '#12afa7';
const NAVY = '#162a3e';

const page: CSSProperties = { maxWidth: '760px', margin: '0 auto', padding: '1.25rem 1rem 3rem' };
const card: CSSProperties = { background: '#ffffff', borderRadius: '16px', padding: '1.25rem', boxShadow: '0 6px 24px rgba(22,42,62,0.10)', display: 'flex', flexDirection: 'column', gap: '1rem' };
const label: CSSProperties = { fontSize: '0.92rem', fontWeight: 600, color: '#475569', display: 'block', marginBottom: '0.3rem' };
const input: CSSProperties = { width: '100%', padding: '0.8rem 0.9rem', border: '1px solid #cbd5e1', borderRadius: '10px', fontSize: '1rem', fontFamily: 'inherit', boxSizing: 'border-box', background: '#fff', color: NAVY };
const btn: CSSProperties = { background: TEAL, color: '#fff', border: 'none', borderRadius: '12px', padding: '1rem 1.4rem', fontSize: '1.1rem', fontWeight: 700, cursor: 'pointer', width: '100%' };

function previewExpiry(): string {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 2);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
}

function Header({ lang, setLang, title, amount }: { lang: Lang; setLang: (l: Lang) => void; title: string; amount?: string }) {
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/fusionista-logo.png" alt="Fusionista" style={{ height: '44px', width: 'auto' }} />
            <div style={{ flex: 1, minWidth: '180px' }}>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: NAVY, lineHeight: 1.2 }}>{title}</div>
                {amount && <div style={{ fontSize: '1.05rem', color: TEAL, fontWeight: 700 }}>{amount}</div>}
            </div>
            <div style={{ display: 'flex', border: `1px solid ${TEAL}`, borderRadius: '999px', overflow: 'hidden' }}>
                {(['en', 'es'] as Lang[]).map(l => (
                    <button key={l} type="button" onClick={() => setLang(l)} style={{ border: 'none', padding: '0.35rem 0.8rem', fontWeight: 700, cursor: 'pointer', background: lang === l ? TEAL : '#fff', color: lang === l ? '#fff' : TEAL }}>
                        {l.toUpperCase()}
                    </button>
                ))}
            </div>
        </div>
    );
}

function Notice({ title, body }: { title: string; body: string }) {
    return (
        <div style={card}>
            <div style={{ fontSize: '1.3rem', fontWeight: 800, color: NAVY }}>{title}</div>
            <p style={{ margin: 0, color: '#475569', lineHeight: 1.5 }}>{body}</p>
        </div>
    );
}

export default function ClaimClient({ token, initial }: { token: string; initial: ClaimState }) {
    const [lang, setLang] = useState<Lang>('en');
    const t = T[lang];
    const [state, setState] = useState<ClaimState>(initial);

    const [design, setDesign] = useState<GiftCardDesign>(DEFAULT_DESIGN);
    const [toNames, setToNames] = useState('');
    const [fromNames, setFromNames] = useState('');
    const [email, setEmail] = useState('');
    const [purchaserEmail, setPurchaserEmail] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<{ code: string; recipientEmail: string; emailStatus: 'ENVIADO' | 'ERROR' } | null>(null);

    const amount = 'amount' in state ? state.amount : undefined;

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setError(null);
        setBusy(true);
        try {
            const r = await claimGiftCard({ token, design, toNames, fromNames, recipientEmail: email, purchaserEmail, message });
            if (!r.success) {
                setError(t.err[r.errorKey]);
                if (r.errorKey === 'claimed' || r.errorKey === 'expired' || r.errorKey === 'cancelled' || r.errorKey === 'pending') {
                    setState(r.errorKey === 'claimed' ? state : r.errorKey === 'pending' ? { state: 'pending', amount: amount ?? '' } : r.errorKey === 'expired' ? { state: 'expired', amount: amount ?? '' } : { state: 'cancelled' });
                }
                return;
            }
            setDone({ code: r.code, recipientEmail: r.recipientEmail, emailStatus: r.emailStatus });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch {
            setError(t.err.failed);
        } finally {
            setBusy(false);
        }
    };

    let body: React.ReactNode;
    if (done) {
        body = (
            <div style={card}>
                <div style={{ fontSize: '1.3rem', fontWeight: 800, color: NAVY }}>{t.done_title}</div>
                <p style={{ margin: 0, color: '#475569', lineHeight: 1.5 }}>{done.emailStatus === 'ENVIADO' ? t.done_body(done.recipientEmail) : t.done_error}</p>
                <div style={{ fontSize: '0.95rem', color: '#475569' }}>{t.code}: <b style={{ fontFamily: 'ui-monospace, monospace', color: NAVY, letterSpacing: '0.05em' }}>{done.code}</b></div>
                <GiftCardPreview design={design} to={toNames} amount={amount ?? ''} from={fromNames} expires={previewExpiry()} code={done.code} maxWidth="100%" />
            </div>
        );
    } else if (state.state === 'claimed') {
        body = (
            <div style={card}>
                <div style={{ fontSize: '1.3rem', fontWeight: 800, color: NAVY }}>{t.done_title}</div>
                <p style={{ margin: 0, color: '#475569', lineHeight: 1.5 }}>{t.done_body(state.recipientEmail)}</p>
                <div style={{ fontSize: '0.95rem', color: '#475569' }}>{t.code}: <b style={{ fontFamily: 'ui-monospace, monospace', color: NAVY, letterSpacing: '0.05em' }}>{state.code}</b> · {t.expires} {state.expires}</div>
                <GiftCardPreview design={state.design} to={state.toNames} amount={state.amount} from={state.fromNames} expires={state.expires} code={state.code} maxWidth="100%" />
            </div>
        );
    } else if (state.state === 'pending') {
        body = <Notice title={t.pending_title} body={t.pending_body} />;
    } else if (state.state === 'expired') {
        body = <Notice title={t.expired_title} body={t.expired_body} />;
    } else if (state.state === 'cancelled') {
        body = <Notice title={t.cancelled_title} body={t.cancelled_body} />;
    } else if (state.state === 'invalid') {
        body = <Notice title={t.invalid_title} body={t.invalid_body} />;
    } else {
        body = (
            <form style={card} onSubmit={submit}>
                <p style={{ margin: 0, color: '#475569', lineHeight: 1.5 }}>{t.intro}</p>

                <div>
                    <span style={label}>{t.design}</span>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '0.6rem' }}>
                        {GIFT_CARD_DESIGNS.map(d => {
                            const on = d === design;
                            return (
                                <button key={d} type="button" onClick={() => setDesign(d)} aria-pressed={on} style={{ padding: 0, borderRadius: '10px', overflow: 'hidden', textAlign: 'left', cursor: 'pointer', border: on ? `3px solid ${TEAL}` : '3px solid transparent', boxShadow: on ? `0 0 0 2px rgba(18,175,167,0.3)` : '0 1px 4px rgba(0,0,0,0.15)', background: '#f1f5f9' }}>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={designThumbUrl(d)} alt="" width={384} height={256} style={{ display: 'block', width: '100%', height: 'auto' }} />
                                    <div style={{ padding: '0.35rem 0.5rem', fontSize: '0.85rem', fontWeight: on ? 700 : 500, color: NAVY }}>{t.d[d]}</div>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.9rem' }}>
                    <div><label style={label} htmlFor="c-to">{t.to}</label><input id="c-to" style={input} value={toNames} onChange={e => setToNames(e.target.value)} maxLength={120} placeholder={t.optional} /></div>
                    <div><label style={label} htmlFor="c-from">{t.from}</label><input id="c-from" style={input} value={fromNames} onChange={e => setFromNames(e.target.value)} maxLength={120} placeholder={t.optional} /></div>
                    <div><label style={label} htmlFor="c-email">{t.email} *</label><input id="c-email" style={input} type="email" inputMode="email" autoCapitalize="none" required value={email} onChange={e => setEmail(e.target.value)} /></div>
                    <div><label style={label} htmlFor="c-pemail">{t.purchaser}</label><input id="c-pemail" style={input} type="email" inputMode="email" autoCapitalize="none" value={purchaserEmail} onChange={e => setPurchaserEmail(e.target.value)} /></div>
                </div>
                <div><label style={label} htmlFor="c-msg">{t.message}</label><textarea id="c-msg" style={{ ...input, minHeight: '70px' }} value={message} onChange={e => setMessage(e.target.value)} maxLength={600} /></div>

                <div>
                    <span style={label}>{t.preview}</span>
                    <GiftCardPreview design={design} to={toNames} amount={amount ?? ''} from={fromNames} expires={previewExpiry()} code="FUS······" codePlaceholder maxWidth="100%" />
                </div>

                {error && <div role="alert" style={{ color: '#dc2626', fontWeight: 600 }}>{error}</div>}
                <button type="submit" style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy}>{busy ? t.sending : t.send}</button>
            </form>
        );
    }

    return (
        <main style={page}>
            <Header lang={lang} setLang={setLang} title={t.title} amount={done || state.state === 'claimed' ? undefined : amount} />
            {body}
            <p style={{ textAlign: 'center', color: '#64748b', fontSize: '0.8rem', marginTop: '1.5rem' }}>{t.footer}</p>
        </main>
    );
}
