'use client';

import { useState, useTransition, type CSSProperties, type FormEvent } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { Mail, RefreshCw, Download, Search, Ban, MinusCircle, ChevronDown, ChevronUp, CheckCircle2 } from 'lucide-react';
import { useAdmin } from '@/components/AdminContext';
import { formatMoney, toCents } from '@/lib/money';
import SenderPicker, { type SenderPickerPerson } from '@/components/ui/SenderPicker';
import SignaturePad, { type SignatureValue } from '@/components/ui/SignaturePad';
import { GIFT_CARD_DESIGNS, DEFAULT_DESIGN, designThumbUrl, isGiftCardDesign, type GiftCardDesign } from '@/lib/giftCard/designs';
import GiftCardPreview from '@/components/GiftCardPreview';
import {
    issueGiftCard, resendGiftCard, redeemGiftCard, voidGiftCard, confirmGiftCard, listGiftCards, listClaimLinks, getGiftCardPdf,
    type GiftCardRow, type GiftCardErrorKey, type ClaimRow,
} from '@/app/actions/giftCards';
import { CreateLinkForm, LinksList, statusOf } from './ClaimLinks';
import { UserRoundPen, Smartphone } from 'lucide-react';

type Staff = { id: string; name: string };


const label: CSSProperties = { fontSize: '0.95rem', color: 'var(--text-secondary)', fontWeight: 500, marginBottom: '0.3rem', display: 'block' };
const field: CSSProperties = { display: 'flex', flexDirection: 'column' };
const btnGhost: CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.7rem 1rem', minHeight: '46px', borderRadius: '10px',
    border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 600, cursor: 'pointer',
};
const btnDanger: CSSProperties = { ...btnGhost, color: 'var(--danger)', borderColor: 'var(--danger)' };

const TONES = {
    ok: { bg: 'rgba(16,185,129,0.15)', fg: '#059669' },
    warn: { bg: 'rgba(245,158,11,0.18)', fg: '#b45309' },
    bad: { bg: 'rgba(239,68,68,0.15)', fg: '#dc2626' },
    muted: { bg: 'rgba(148,163,184,0.2)', fg: 'var(--text-secondary)' },
} as const;

function Chip({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
    const c = TONES[tone];
    return (
        <span style={{ display: 'inline-block', padding: '0.3rem 0.7rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 700, whiteSpace: 'nowrap', background: c.bg, color: c.fg }}>
            {children}
        </span>
    );
}

function SignatureBox({ firmaBox, firmaPath, caption }: { firmaBox: string; firmaPath: string; caption: string }) {
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            <div style={{ width: '160px', height: '54px', background: '#ffffff', borderRadius: '8px', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <svg viewBox={`0 0 ${firmaBox}`} width="160" height="54" preserveAspectRatio="xMidYMid meet" style={{ display: 'block' }}>
                    <path d={firmaPath} fill="none" stroke="#111827" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </div>
            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{caption}</span>
        </div>
    );
}

function downloadBytes(bytes: number[], filename: string) {
    const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type Mode = 'staff' | 'customer';
type ListTab = 'cards' | 'links';

export default function GiftCardsView({ staff, initialCards, initialClaims }: { staff: Staff[]; initialCards: GiftCardRow[]; initialClaims: ClaimRow[] }) {
    const t = useTranslations('GiftCards');
    const locale = useLocale();
    const { isAdmin } = useAdmin();
    const [mode, setMode] = useState<Mode>('staff');
    const [tab, setTab] = useState<ListTab>('cards');
    const [cards, setCards] = useState<GiftCardRow[]>(initialCards);
    const [claims, setClaims] = useState<ClaimRow[]>(initialClaims);
    const [query, setQuery] = useState('');
    const [pending, startTransition] = useTransition();
    const [notice, setNotice] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

    const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-US' : 'en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
    const fmtDate = (iso: string) => dateFmt.format(new Date(iso));

    const refresh = (q = query) => startTransition(async () => {
        const [c, l] = await Promise.all([listGiftCards(q), listClaimLinks()]);
        setCards(c); setClaims(l);
    });

    const errText = (key: GiftCardErrorKey, fallback: string) => (t.has(key) ? t(key) : fallback);

    const unconfirmedCards = cards.filter(c => !c.confirmedAt && c.status !== 'ANULADA').length;
    const openLinks = claims.filter(c => { const st = statusOf(c); return st === 'ready' || st === 'pending'; }).length;
    const pendingLinks = claims.filter(c => statusOf(c) === 'pending').length;

    const modeBtn = (m: Mode, Icon: typeof UserRoundPen, title: string, sub: string) => {
        const on = mode === m;
        return (
            <button
                type="button"
                onClick={() => setMode(m)}
                aria-pressed={on}
                style={{
                    flex: 1, minWidth: '240px', minHeight: '76px', display: 'flex', alignItems: 'center', gap: '0.9rem', textAlign: 'left',
                    padding: '0.9rem 1.1rem', borderRadius: '14px', cursor: 'pointer',
                    border: on ? '2px solid var(--accent-primary)' : '2px solid var(--border)',
                    background: on ? 'rgba(59,130,246,0.10)' : 'var(--bg-primary)',
                    color: 'var(--text-primary)',
                }}
            >
                <Icon size={28} color={on ? 'var(--accent-primary)' : 'var(--text-secondary)'} />
                <span>
                    <span style={{ display: 'block', fontSize: '1.1rem', fontWeight: 700 }}>{title}</span>
                    <span style={{ display: 'block', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{sub}</span>
                </span>
            </button>
        );
    };

    const tabBtn = (k: ListTab, labelText: string, badge?: React.ReactNode) => {
        const on = tab === k;
        return (
            <button type="button" onClick={() => setTab(k)} aria-pressed={on} style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.5rem', minHeight: '46px', padding: '0.6rem 1.1rem', borderRadius: '10px', cursor: 'pointer',
                border: 'none', fontSize: '1.05rem', fontWeight: 700,
                background: on ? 'var(--accent-primary)' : 'var(--bg-secondary)', color: on ? '#fff' : 'var(--text-primary)',
            }}>
                {labelText}{badge}
            </button>
        );
    };

    return (
        <>
            {/* Tablet-first sizing for everything on this page: inputs and buttons you can hit with a thumb. */}
            <style>{`.gc-page .input-field { min-height: 50px; font-size: 1.05rem; } .gc-page textarea.input-field { min-height: 70px; } .gc-page select.input-field { min-height: 50px; }`}</style>
            <div className="glass-panel gc-page" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                <div style={{ display: 'flex', gap: '0.8rem', flexWrap: 'wrap' }}>
                    {modeBtn('staff', UserRoundPen, t('mode_staff'), t('mode_staff_sub'))}
                    {modeBtn('customer', Smartphone, t('mode_customer'), t('mode_customer_sub'))}
                </div>

                {mode === 'staff' ? (
                    <IssueForm staff={staff} onIssued={(msg, tone) => { setNotice({ tone, text: msg }); refresh(''); setQuery(''); setTab('cards'); }} errText={errText} />
                ) : (
                    <CreateLinkForm staff={staff} errText={errText} onCreated={() => { refresh(); setTab('links'); }} />
                )}
            </div>

            {notice && (
                <div role="status" style={{ padding: '0.9rem 1.2rem', borderRadius: '10px', background: TONES[notice.tone === 'ok' ? 'ok' : 'bad'].bg, color: TONES[notice.tone === 'ok' ? 'ok' : 'bad'].fg, fontWeight: 600 }}>
                    {notice.text}
                </div>
            )}

            <div className="glass-panel gc-page" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {tabBtn('cards', t('tab_cards'), unconfirmedCards > 0 ? <Chip tone="warn">{t('unconfirmed_count', { count: unconfirmedCards })}</Chip> : null)}
                    {tabBtn('links', t('tab_links'), openLinks > 0 ? <Chip tone={pendingLinks > 0 ? 'warn' : 'muted'}>{pendingLinks > 0 ? t('unconfirmed_count', { count: pendingLinks }) : t('links_open_count', { count: openLinks })}</Chip> : null)}
                    <span style={{ flex: 1 }} />
                    {tab === 'cards' && (
                        <div style={{ position: 'relative', minWidth: '240px', flex: '1 1 240px', maxWidth: '360px' }}>
                            <Search size={18} style={{ position: 'absolute', left: '0.8rem', top: '50%', marginTop: '-9px', color: 'var(--text-secondary)' }} />
                            <input
                                className="input-field"
                                style={{ paddingLeft: '2.4rem', minHeight: '46px' }}
                                placeholder={t('search_placeholder')}
                                value={query}
                                onChange={e => { setQuery(e.target.value); refresh(e.target.value); }}
                            />
                        </div>
                    )}
                    <button type="button" style={btnGhost} onClick={() => refresh()} disabled={pending}>
                        <RefreshCw size={16} /> {t('refresh')}
                    </button>
                </div>

                {tab === 'cards' ? (
                    cards.length === 0 ? (
                        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('empty')}</p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                            {cards.map(c => (
                                <CardRow
                                    key={c.id}
                                    card={c}
                                    isAdmin={isAdmin}
                                    staff={staff}
                                    fmtDate={fmtDate}
                                    errText={errText}
                                    onChanged={() => refresh()}
                                    onNotice={(text, tone) => setNotice({ tone, text })}
                                />
                            ))}
                        </div>
                    )
                ) : (
                    <LinksList claims={claims} staff={staff} onChanged={() => refresh()} />
                )}
            </div>
        </>
    );
}

function IssueForm({ staff, onIssued, errText }: {
    staff: Staff[];
    onIssued: (msg: string, tone: 'ok' | 'bad') => void;
    errText: (key: GiftCardErrorKey, fallback: string) => string;
}) {
    const t = useTranslations('GiftCards');
    const [amount, setAmount] = useState('');
    const [toNames, setToNames] = useState('');
    const [fromNames, setFromNames] = useState('');
    const [recipientEmail, setRecipientEmail] = useState('');
    const [purchaserEmail, setPurchaserEmail] = useState('');
    const [design, setDesign] = useState<GiftCardDesign>(DEFAULT_DESIGN);
    const [message, setMessage] = useState('');
    const [toastCheck, setToastCheck] = useState('');
    const [issuedBy, setIssuedBy] = useState<SenderPickerPerson | null>(null);
    const [signature, setSignature] = useState<SignatureValue | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const reset = () => {
        setAmount(''); setToNames(''); setFromNames(''); setRecipientEmail(''); setPurchaserEmail('');
        setDesign(DEFAULT_DESIGN); setMessage(''); setToastCheck(''); setSignature(null); setIssuedBy(null);
    };

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setError(null);
        if (!issuedBy) { setError(t('err_issuer')); return; }
        if (!signature) { setError(t('err_signature')); return; }
        setBusy(true);
        try {
            const r = await issueGiftCard({
                amount, toNames, fromNames, recipientEmail, purchaserEmail, design, message, toastCheck,
                issuedByName: issuedBy.name, firmaPath: signature.path, firmaBox: signature.box,
            });
            if (!r.success) { setError(errText(r.errorKey, r.error)); return; }
            if (r.emailStatus === 'ENVIADO') {
                onIssued(t('issued_sent', { code: r.code, email: recipientEmail.trim() }), 'ok');
            } else {
                onIssued(t('issued_not_sent', { code: r.code, error: r.emailError ?? '' }), 'bad');
            }
            reset();
        } catch {
            setError(t('save_failed'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <form style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem', borderRadius: '12px', background: 'var(--bg-primary)', border: '1px solid var(--border)' }} onSubmit={submit}>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
                <div style={field}>
                    <label style={label} htmlFor="gc-amount">{t('f_amount')} *</label>
                    <input id="gc-amount" className="input-field" inputMode="decimal" placeholder="100.00" value={amount} onChange={e => setAmount(e.target.value)} required style={{ fontSize: '1.2rem', fontWeight: 700 }} />
                </div>
                <div style={field}>
                    <label style={label} htmlFor="gc-to">{t('f_to')}</label>
                    <input id="gc-to" className="input-field" placeholder={t('f_to_ph')} value={toNames} onChange={e => setToNames(e.target.value)} maxLength={120} />
                </div>
                <div style={field}>
                    <label style={label} htmlFor="gc-from">{t('f_from')}</label>
                    <input id="gc-from" className="input-field" placeholder={t('f_from_ph')} value={fromNames} onChange={e => setFromNames(e.target.value)} maxLength={120} />
                </div>
                <div style={field}>
                    <label style={label} htmlFor="gc-email">{t('f_recipient_email')} *</label>
                    <input id="gc-email" className="input-field" type="email" inputMode="email" autoCapitalize="none" value={recipientEmail} onChange={e => setRecipientEmail(e.target.value)} required />
                </div>
                <div style={field}>
                    <label style={label} htmlFor="gc-pemail">{t('f_purchaser_email')}</label>
                    <input id="gc-pemail" className="input-field" type="email" inputMode="email" autoCapitalize="none" value={purchaserEmail} onChange={e => setPurchaserEmail(e.target.value)} />
                </div>
                <div style={field}>
                    <label style={label} htmlFor="gc-check">{t('f_toast_check')}</label>
                    <input id="gc-check" className="input-field" placeholder={t('f_toast_check_ph')} value={toastCheck} onChange={e => setToastCheck(e.target.value)} maxLength={40} />
                </div>
            </div>

            <div style={field}>
                <span style={label}>{t('f_design')}</span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '0.7rem' }}>
                    {GIFT_CARD_DESIGNS.map(d => {
                        const on = d === design;
                        return (
                            <button
                                key={d}
                                type="button"
                                onClick={() => setDesign(d)}
                                aria-pressed={on}
                                style={{
                                    padding: 0, borderRadius: '10px', overflow: 'hidden', textAlign: 'left', cursor: 'pointer',
                                    border: on ? '3px solid var(--accent-primary)' : '3px solid transparent',
                                    boxShadow: on ? '0 0 0 2px rgba(59,130,246,0.25)' : '0 1px 4px rgba(0,0,0,0.15)',
                                    background: 'var(--bg-secondary)',
                                }}
                            >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={designThumbUrl(d)} alt="" width={384} height={256} style={{ display: 'block', width: '100%', height: 'auto' }} />
                                <div style={{ padding: '0.4rem 0.6rem', fontSize: '0.9rem', fontWeight: on ? 700 : 500, color: 'var(--text-primary)' }}>
                                    {t(`design_${d}`)}
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>

            <CardPreview design={design} to={toNames} amount={amount} from={fromNames} />

            <div style={field}>
                <label style={label} htmlFor="gc-message">{t('f_message')}</label>
                <textarea id="gc-message" className="input-field" rows={2} placeholder={t('f_message_ph')} value={message} onChange={e => setMessage(e.target.value)} maxLength={600} />
            </div>

            <SenderPicker staff={staff} value={issuedBy} onChange={v => { setIssuedBy(v); setSignature(null); }} label={`${t('f_issued_by')} *`} />
            {issuedBy && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxWidth: '620px' }}>
                    <span style={label}>{t('f_signature', { name: issuedBy.name })} *</span>
                    <SignaturePad key={issuedBy.id} value={signature} onChange={setSignature} disabled={busy} labels={{ signHere: t('sign_here'), clear: t('clear') }} />
                </div>
            )}

            {error && <div role="alert" style={{ color: 'var(--danger)', fontWeight: 600 }}>{error}</div>}

            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                <button type="submit" className="btn-primary" disabled={busy} style={{ minHeight: '52px', fontSize: '1.1rem', display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Mail size={18} /> {busy ? t('issuing') : t('issue_and_send')}
                </button>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('issue_hint')}</span>
            </div>
        </form>
    );
}

function CardRow({ card, isAdmin, staff, fmtDate, errText, onChanged, onNotice }: {
    card: GiftCardRow;
    isAdmin: boolean;
    staff: Staff[];
    fmtDate: (iso: string) => string;
    errText: (key: GiftCardErrorKey, fallback: string) => string;
    onChanged: () => void;
    onNotice: (text: string, tone: 'ok' | 'bad') => void;
}) {
    const t = useTranslations('GiftCards');
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState<null | 'resend' | 'pdf' | 'redeem' | 'void' | 'confirm'>(null);
    const [showConfirm, setShowConfirm] = useState(false);
    const [confirmCheck, setConfirmCheck] = useState('');
    const [confirmBy, setConfirmBy] = useState<SenderPickerPerson | null>(null);
    const [confirmSig, setConfirmSig] = useState<SignatureValue | null>(null);
    const [redeemAmt, setRedeemAmt] = useState('');
    const [redeemCheck, setRedeemCheck] = useState('');
    const [redeemBy, setRedeemBy] = useState<SenderPickerPerson | null>(null);
    const [voidReason, setVoidReason] = useState('');
    const [showRedeem, setShowRedeem] = useState(false);
    const [showVoid, setShowVoid] = useState(false);
    const [rowError, setRowError] = useState<string | null>(null);

    const expired = card.status === 'ACTIVA' && new Date(card.expiresAt).getTime() < Date.now();
    const statusChip = card.status === 'ANULADA' ? <Chip tone="bad">{t('st_anulada')}</Chip>
        : card.status === 'AGOTADA' ? <Chip tone="muted">{t('st_agotada')}</Chip>
        : expired ? <Chip tone="warn">{t('st_vencida')}</Chip>
        : <Chip tone="ok">{t('st_activa')}</Chip>;
    const unconfirmed = !card.confirmedAt && card.status !== 'ANULADA';
    const emailChip = card.emailStatus === 'ENVIADO' ? <Chip tone="ok">{t('em_enviado')}</Chip>
        : card.emailStatus === 'ERROR' ? <Chip tone="bad">{t('em_error')}</Chip>
        : <Chip tone="warn">{t('em_pendiente')}</Chip>;

    const resend = async () => {
        setBusy('resend'); setRowError(null);
        try {
            const r = await resendGiftCard(card.id);
            if (!r.success) setRowError(errText(r.errorKey, r.error));
            else if (r.emailStatus === 'ENVIADO') onNotice(t('resent_ok', { code: card.code, email: card.recipientEmail }), 'ok');
            else setRowError(t('resent_fail', { error: r.emailError ?? '' }));
            onChanged();
        } finally { setBusy(null); }
    };

    const pdf = async () => {
        setBusy('pdf'); setRowError(null);
        try {
            const r = await getGiftCardPdf(card.id);
            if (!r.success) setRowError(errText(r.errorKey, r.error));
            else downloadBytes(r.bytes, r.filename);
        } finally { setBusy(null); }
    };

    const redeem = async () => {
        setBusy('redeem'); setRowError(null);
        try {
            const r = await redeemGiftCard({ id: card.id, amount: redeemAmt, toastCheck: redeemCheck, byName: redeemBy?.name ?? '' });
            if (!r.success) setRowError(errText(r.errorKey, r.error));
            else {
                onNotice(t('redeemed_ok', { code: card.code, balance: formatMoney(r.balanceCents) }), 'ok');
                setRedeemAmt(''); setRedeemCheck(''); setShowRedeem(false);
                onChanged();
            }
        } finally { setBusy(null); }
    };

    const doVoid = async () => {
        setBusy('void'); setRowError(null);
        try {
            const r = await voidGiftCard({ id: card.id, reason: voidReason });
            if (!r.success) setRowError(errText(r.errorKey, r.error));
            else { onNotice(t('voided_ok', { code: card.code }), 'ok'); setShowVoid(false); onChanged(); }
        } finally { setBusy(null); }
    };

    const confirm = async () => {
        setBusy('confirm'); setRowError(null);
        try {
            const needsSig = !card.firmaPath;
            if (needsSig && !confirmSig) { setRowError(t('err_signature')); return; }
            const r = await confirmGiftCard({
                id: card.id, toastCheck: confirmCheck, byName: confirmBy?.name ?? '',
                firmaPath: confirmSig?.path, firmaBox: confirmSig?.box,
            });
            if (!r.success) setRowError(errText(r.errorKey, r.error));
            else { onNotice(t('confirmed_ok', { code: card.code }), 'ok'); setShowConfirm(false); setConfirmCheck(''); onChanged(); }
        } finally { setBusy(null); }
    };

    const names = [card.toNames && `${t('to_short')} ${card.toNames}`, card.fromNames && `${t('from_short')} ${card.fromNames}`].filter(Boolean).join(' · ');

    return (
        <div style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '0.9rem 1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', background: 'var(--bg-primary)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: '1.15rem', fontWeight: 800, letterSpacing: '0.04em', color: 'var(--text-primary)' }}>{card.code}</span>
                <span style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-primary)' }}>{formatMoney(card.balanceCents)}</span>
                {card.balanceCents !== card.amountCents && (
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('of_amount', { amount: formatMoney(card.amountCents) })}</span>
                )}
                {statusChip}
                {unconfirmed && <Chip tone="warn">{t('st_unconfirmed')}</Chip>}
                {emailChip}
                <span style={{ flex: 1 }} />
                <button type="button" style={btnGhost} onClick={() => setOpen(o => !o)} aria-expanded={open}>
                    {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />} {open ? t('less') : t('more')}
                </button>
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.95rem', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                <span>{card.recipientEmail}</span>
                {names && <span>{names}</span>}
                <span>{t('issued_on', { date: fmtDate(card.issuedAt) })} · {t('expires_on', { date: fmtDate(card.expiresAt) })}</span>
            </div>
            {unconfirmed && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap', color: '#b45309', fontSize: '0.92rem', fontWeight: 600 }}>
                    <span>{card.toastCheck ? t('unconfirmed_sig') : t('unconfirmed_check')}</span>
                    <button type="button" style={{ ...btnGhost, borderColor: '#b45309', color: '#b45309' }} onClick={() => { setShowConfirm(v => !v); setOpen(true); setShowRedeem(false); setShowVoid(false); }} disabled={busy !== null}>
                        <CheckCircle2 size={16} /> {t('confirm')}
                    </button>
                </div>
            )}
            {card.emailStatus === 'ERROR' && card.emailError && (
                <div style={{ color: 'var(--danger)', fontSize: '0.9rem' }}>{t('email_error_detail', { error: card.emailError })}</div>
            )}

            {open && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem', paddingTop: '0.4rem', borderTop: '1px solid var(--border)' }}>
                    <div style={{ color: 'var(--text-secondary)', fontSize: '0.92rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.3rem 1rem' }}>
                        {card.purchaserEmail && <span>{t('d_purchaser')}: {card.purchaserEmail}</span>}
                        {card.occasion && <span>{t('d_design')}: {isGiftCardDesign(card.occasion) ? t(`design_${card.occasion}`) : card.occasion}</span>}
                        {card.toastCheck && <span>{t('d_toast_check')}: {card.toastCheck}</span>}
                        {card.issuedByName && <span>{t('d_issued_by')}: {card.issuedByName}</span>}
                        {card.emailSentAt && <span>{t('d_sent_at')}: {fmtDate(card.emailSentAt)}</span>}
                        {card.confirmedAt && <span>{t('d_confirmed', { date: fmtDate(card.confirmedAt), name: card.confirmedByName ?? '' })}</span>}
                        {card.anuladaMotivo && <span>{t('d_void_reason')}: {card.anuladaMotivo}</span>}
                        {card.message && <span style={{ gridColumn: '1 / -1' }}>{t('d_message')}: {card.message}</span>}
                    </div>

                    {card.firmaPath && card.firmaBox && (
                        <SignatureBox firmaPath={card.firmaPath} firmaBox={card.firmaBox} caption={t('d_signature', { name: card.issuedByName ?? '' })} />
                    )}

                    {showConfirm && unconfirmed && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', padding: '0.9rem', borderRadius: '10px', background: 'var(--bg-secondary)' }}>
                            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{t('confirm_title')}</div>
                            <div style={field}>
                                <label style={label}>{t('f_toast_check')} *</label>
                                <input className="input-field" placeholder={t('f_toast_check_ph')} value={confirmCheck} onChange={e => setConfirmCheck(e.target.value)} maxLength={40} inputMode="numeric" />
                            </div>
                            {!card.firmaPath && (
                                <>
                                    <SenderPicker staff={staff} value={confirmBy} onChange={v => { setConfirmBy(v); setConfirmSig(null); }} label={t('c_by')} />
                                    {confirmBy && (
                                        <div style={{ maxWidth: '620px' }}>
                                            <SignaturePad key={confirmBy.id} value={confirmSig} onChange={setConfirmSig} disabled={busy !== null} labels={{ signHere: t('sign_here'), clear: t('clear') }} />
                                        </div>
                                    )}
                                </>
                            )}
                            <div style={{ display: 'flex', gap: '0.6rem' }}>
                                <button type="button" className="btn-primary" onClick={confirm} disabled={busy !== null}>{busy === 'confirm' ? t('saving') : t('confirm')}</button>
                                <button type="button" style={btnGhost} onClick={() => setShowConfirm(false)}>{t('cancel')}</button>
                            </div>
                        </div>
                    )}

                    {card.redemptions.length > 0 && (
                        <div style={{ fontSize: '0.92rem' }}>
                            <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '0.3rem' }}>{t('redemptions')}</div>
                            {card.redemptions.map(r => (
                                <div key={r.id} style={{ color: 'var(--text-secondary)' }}>
                                    {fmtDate(r.at)} · −{formatMoney(r.amountCents)}{r.toastCheck ? ` · ${t('d_toast_check')} ${r.toastCheck}` : ''}{r.byName ? ` · ${r.byName}` : ''}
                                </div>
                            ))}
                        </div>
                    )}

                    <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                        {card.status !== 'ANULADA' && (
                            <button type="button" style={btnGhost} onClick={resend} disabled={busy !== null}>
                                <Mail size={16} /> {busy === 'resend' ? t('sending') : t('resend')}
                            </button>
                        )}
                        <button type="button" style={btnGhost} onClick={pdf} disabled={busy !== null}>
                            <Download size={16} /> {t('download_pdf')}
                        </button>
                        {card.status === 'ACTIVA' && (
                            <button type="button" style={btnGhost} onClick={() => { setShowRedeem(s => !s); setShowVoid(false); }} disabled={busy !== null}>
                                <MinusCircle size={16} /> {t('redeem')}
                            </button>
                        )}
                        {isAdmin && card.status !== 'ANULADA' && (
                            <button type="button" style={btnDanger} onClick={() => { setShowVoid(s => !s); setShowRedeem(false); }} disabled={busy !== null}>
                                <Ban size={16} /> {t('void')}
                            </button>
                        )}
                    </div>

                    {showRedeem && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', padding: '0.9rem', borderRadius: '10px', background: 'var(--bg-secondary)' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.7rem' }}>
                                <div style={field}>
                                    <label style={label}>{t('r_amount')} ({t('r_balance')} {formatMoney(card.balanceCents)})</label>
                                    <input className="input-field" inputMode="decimal" value={redeemAmt} onChange={e => setRedeemAmt(e.target.value)} placeholder="25.00" />
                                </div>
                                <div style={field}>
                                    <label style={label}>{t('f_toast_check')}</label>
                                    <input className="input-field" value={redeemCheck} onChange={e => setRedeemCheck(e.target.value)} maxLength={40} />
                                </div>
                            </div>
                            {staff.length > 0 && <SenderPicker staff={staff} value={redeemBy} onChange={setRedeemBy} label={t('r_by')} />}
                            <div style={{ display: 'flex', gap: '0.6rem' }}>
                                <button type="button" className="btn-primary" onClick={redeem} disabled={busy !== null}>{busy === 'redeem' ? t('saving') : t('r_confirm')}</button>
                                <button type="button" style={btnGhost} onClick={() => setShowRedeem(false)}>{t('cancel')}</button>
                            </div>
                        </div>
                    )}

                    {showVoid && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', padding: '0.9rem', borderRadius: '10px', background: 'var(--bg-secondary)' }}>
                            <div style={field}>
                                <label style={label}>{t('v_reason')}</label>
                                <input className="input-field" value={voidReason} onChange={e => setVoidReason(e.target.value)} maxLength={200} />
                            </div>
                            <div style={{ display: 'flex', gap: '0.6rem' }}>
                                <button type="button" style={btnDanger} onClick={doVoid} disabled={busy !== null}>{busy === 'void' ? t('saving') : t('v_confirm')}</button>
                                <button type="button" style={btnGhost} onClick={() => setShowVoid(false)}>{t('cancel')}</button>
                            </div>
                        </div>
                    )}

                    {rowError && <div role="alert" style={{ color: 'var(--danger)', fontWeight: 600 }}>{rowError}</div>}
                </div>
            )}
        </div>
    );
}


/** Two years from today, MM/DD/YYYY, for the preview only (the server computes the real one). */
function previewExpiry(): string {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 2);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
}

/** The staff form's preview: wraps the shared component with the typed values. */
function CardPreview({ design, to, amount, from }: { design: GiftCardDesign; to: string; amount: string; from: string }) {
    const t = useTranslations('GiftCards');
    const cents = toCents(amount);
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <span style={label}>{t('preview')}</span>
            <GiftCardPreview design={design} to={to} amount={cents > 0 ? formatMoney(cents) : ''} from={from} expires={previewExpiry()} code="FUS······" codePlaceholder maxWidth="620px" />
            <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{t('preview_hint')}</span>
        </div>
    );
}
