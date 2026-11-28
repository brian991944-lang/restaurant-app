'use client';

import { useState, useTransition, type CSSProperties, type FormEvent } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { Link2, Copy, MessageSquare, Send, CheckCircle2, XCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { formatMoney } from '@/lib/money';
import SenderPicker, { type SenderPickerPerson } from '@/components/ui/SenderPicker';
import SignaturePad, { type SignatureValue } from '@/components/ui/SignaturePad';
import { createClaimLink, listClaimLinks, confirmClaimLink, cancelClaimLink, type ClaimRow, type GiftCardErrorKey } from '@/app/actions/giftCards';

type Staff = { id: string; name: string };

const label: CSSProperties = { fontSize: '0.95rem', color: 'var(--text-secondary)', fontWeight: 500, marginBottom: '0.3rem', display: 'block' };
const field: CSSProperties = { display: 'flex', flexDirection: 'column' };
const btnGhost: CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.55rem 0.9rem', borderRadius: '8px',
    border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 600, cursor: 'pointer',
};
const TONES = {
    ok: { bg: 'rgba(16,185,129,0.15)', fg: '#059669' },
    warn: { bg: 'rgba(245,158,11,0.18)', fg: '#b45309' },
    bad: { bg: 'rgba(239,68,68,0.15)', fg: '#dc2626' },
    muted: { bg: 'rgba(148,163,184,0.2)', fg: 'var(--text-secondary)' },
    info: { bg: 'rgba(59,130,246,0.15)', fg: '#2563eb' },
} as const;
function Chip({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
    const c = TONES[tone];
    return <span style={{ display: 'inline-block', padding: '0.3rem 0.7rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 700, whiteSpace: 'nowrap', background: c.bg, color: c.fg }}>{children}</span>;
}

/** The customer-facing URL for a link; built on the client so it carries the real host. */
const claimUrl = (token: string) => `${typeof window !== 'undefined' ? window.location.origin : ''}/gc/${token}`;

type LinkStatus = 'pending' | 'ready' | 'claimed' | 'cancelled' | 'expired';
function statusOf(c: ClaimRow): LinkStatus {
    if (c.cancelledAt) return 'cancelled';
    if (c.claimedAt) return 'claimed';
    if (new Date(c.expiresAt).getTime() < Date.now()) return 'expired';
    if (!c.confirmedAt) return 'pending';
    return 'ready';
}

/**
 * "Enviar enlace": the server records the sale (amount, check #, signature)
 * and gets a one-time link to text the customer, who fills in the names,
 * picks the design and gets the card by email. Below, every link sent in
 * the last 60 days with its state, and the actions it still needs.
 */
export default function ClaimLinks({ staff, initialClaims }: { staff: Staff[]; initialClaims: ClaimRow[] }) {
    const t = useTranslations('GiftCards');
    const locale = useLocale();
    const [claims, setClaims] = useState<ClaimRow[]>(initialClaims);
    const [, startTransition] = useTransition();
    const [open, setOpen] = useState(false);

    const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-US' : 'en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
    const fmtDate = (iso: string) => dateFmt.format(new Date(iso));
    const refresh = () => startTransition(async () => { setClaims(await listClaimLinks()); });
    const errText = (key: GiftCardErrorKey, fallback: string) => (t.has(key) ? t(key) : fallback);

    const pendingCount = claims.filter(c => statusOf(c) === 'pending').length;

    return (
        <div className="glass-panel" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', width: '100%', textAlign: 'left', cursor: 'pointer', background: 'none', border: 'none', padding: 0 }}>
                <Link2 size={22} color="var(--accent-secondary)" />
                <div style={{ flex: 1 }}>
                    <h2 style={{ margin: 0, fontSize: '1.4rem', color: 'var(--text-primary)' }}>{t('link_title')}</h2>
                    <div style={{ color: 'var(--text-secondary)', fontSize: '0.92rem' }}>{t('link_subtitle')}</div>
                </div>
                {pendingCount > 0 && <Chip tone="warn">{t('unconfirmed_count', { count: pendingCount })}</Chip>}
                {open ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
            </button>

            {open && (
                <>
                    <CreateLinkForm staff={staff} errText={errText} onCreated={c => { setClaims(prev => [c, ...prev]); }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', color: 'var(--text-primary)' }}>{t('links_sent')}</h3>
                        {claims.length === 0
                            ? <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('links_empty')}</p>
                            : claims.map(c => <LinkRow key={c.id} claim={c} staff={staff} fmtDate={fmtDate} errText={errText} onChanged={refresh} />)}
                    </div>
                </>
            )}
        </div>
    );
}

function ShareButtons({ token, amount }: { token: string; amount: string }) {
    const t = useTranslations('GiftCards');
    const [copied, setCopied] = useState(false);
    const url = claimUrl(token);
    const text = t('sms_text', { amount, url });
    const copy = async () => {
        try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { window.prompt(t('copy_manual'), url); }
    };
    return (
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" style={btnGhost} onClick={copy}><Copy size={16} /> {copied ? t('copied') : t('copy_link')}</button>
            <a style={{ ...btnGhost, textDecoration: 'none' }} href={`sms:?&body=${encodeURIComponent(text)}`}><MessageSquare size={16} /> {t('send_sms')}</a>
            <a style={{ ...btnGhost, textDecoration: 'none' }} href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><Send size={16} /> WhatsApp</a>
            <code style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>{url}</code>
        </div>
    );
}

function CreateLinkForm({ staff, errText, onCreated }: { staff: Staff[]; errText: (k: GiftCardErrorKey, f: string) => string; onCreated: (c: ClaimRow) => void }) {
    const t = useTranslations('GiftCards');
    const [amount, setAmount] = useState('');
    const [toastCheck, setToastCheck] = useState('');
    const [issuedBy, setIssuedBy] = useState<SenderPickerPerson | null>(null);
    const [signature, setSignature] = useState<SignatureValue | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [created, setCreated] = useState<ClaimRow | null>(null);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setError(null);
        if (!issuedBy) { setError(t('err_issuer')); return; }
        if (!signature) { setError(t('err_signature')); return; }
        setBusy(true);
        try {
            const r = await createClaimLink({ amount, toastCheck, issuedByName: issuedBy.name, firmaPath: signature.path, firmaBox: signature.box });
            if (!r.success) { setError(errText(r.errorKey, r.error)); return; }
            setCreated(r.claim);
            onCreated(r.claim);
            setAmount(''); setToastCheck(''); setSignature(null); setIssuedBy(null);
        } catch {
            setError(t('save_failed'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem', borderRadius: '12px', background: 'var(--bg-primary)', border: '1px solid var(--border)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
                <div style={field}>
                    <label style={label} htmlFor="cl-amount">{t('f_amount')} *</label>
                    <input id="cl-amount" className="input-field" inputMode="decimal" placeholder="100.00" value={amount} onChange={e => setAmount(e.target.value)} required style={{ fontSize: '1.2rem', fontWeight: 700 }} />
                </div>
                <div style={field}>
                    <label style={label} htmlFor="cl-check">{t('f_toast_check')}</label>
                    <input id="cl-check" className="input-field" inputMode="numeric" placeholder={t('link_check_ph')} value={toastCheck} onChange={e => setToastCheck(e.target.value)} maxLength={40} />
                </div>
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
                <button type="submit" className="btn-primary" disabled={busy} style={{ minHeight: '52px', fontSize: '1.05rem', display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Link2 size={18} /> {busy ? t('saving') : t('create_link')}
                </button>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('link_hint')}</span>
            </div>
            {created && (
                <div style={{ padding: '0.9rem', borderRadius: '10px', background: TONES.ok.bg, display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    <div style={{ fontWeight: 700, color: TONES.ok.fg }}>{t('link_created', { amount: formatMoney(created.amountCents) })}</div>
                    {!created.confirmedAt && <div style={{ color: TONES.warn.fg, fontWeight: 600, fontSize: '0.92rem' }}>{t('link_created_pending')}</div>}
                    <ShareButtons token={created.token} amount={formatMoney(created.amountCents)} />
                </div>
            )}
        </form>
    );
}

function LinkRow({ claim, staff, fmtDate, errText, onChanged }: { claim: ClaimRow; staff: Staff[]; fmtDate: (iso: string) => string; errText: (k: GiftCardErrorKey, f: string) => string; onChanged: () => void }) {
    const t = useTranslations('GiftCards');
    const status = statusOf(claim);
    const [showConfirm, setShowConfirm] = useState(false);
    const [check, setCheck] = useState('');
    const [by, setBy] = useState<SenderPickerPerson | null>(null);
    const [sig, setSig] = useState<SignatureValue | null>(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const amount = formatMoney(claim.amountCents);

    const chip = status === 'claimed' ? <Chip tone="ok">{t('lk_claimed')}</Chip>
        : status === 'ready' ? <Chip tone="info">{t('lk_ready')}</Chip>
        : status === 'pending' ? <Chip tone="warn">{t('lk_pending')}</Chip>
        : status === 'expired' ? <Chip tone="muted">{t('lk_expired')}</Chip>
        : <Chip tone="bad">{t('lk_cancelled')}</Chip>;

    const confirm = async () => {
        setBusy(true); setErr(null);
        try {
            if (!claim.firmaPath && !sig) { setErr(t('err_signature')); return; }
            const r = await confirmClaimLink({ id: claim.id, toastCheck: check, byName: by?.name ?? '', firmaPath: sig?.path, firmaBox: sig?.box });
            if (!r.success) setErr(errText(r.errorKey, r.error));
            else { setShowConfirm(false); onChanged(); }
        } finally { setBusy(false); }
    };
    const cancel = async () => {
        if (!window.confirm(t('lk_cancel_confirm', { amount }))) return;
        setBusy(true); setErr(null);
        try {
            const r = await cancelClaimLink(claim.id);
            if (!r.success) setErr(errText(r.errorKey, r.error)); else onChanged();
        } finally { setBusy(false); }
    };

    return (
        <div style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '0.9rem 1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', background: 'var(--bg-primary)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-primary)' }}>{amount}</span>
                {chip}
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.92rem' }}>
                    {t('lk_meta', { date: fmtDate(claim.createdAt), name: claim.issuedByName })}{claim.toastCheck ? ` · ${t('d_toast_check')} ${claim.toastCheck}` : ''}
                </span>
                {claim.card && (
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.92rem' }}>
                        → <b style={{ fontFamily: 'ui-monospace, monospace', color: 'var(--text-primary)' }}>{claim.card.code}</b>{claim.card.toNames ? ` · ${claim.card.toNames}` : ''} · {claim.card.recipientEmail}
                    </span>
                )}
            </div>
            {(status === 'ready' || status === 'pending') && <ShareButtons token={claim.token} amount={amount} />}
            {status === 'pending' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap', color: '#b45309', fontSize: '0.92rem', fontWeight: 600 }}>
                    <span>{t('lk_pending_hint')}</span>
                    <button type="button" style={{ ...btnGhost, borderColor: '#b45309', color: '#b45309' }} onClick={() => setShowConfirm(v => !v)} disabled={busy}><CheckCircle2 size={16} /> {t('confirm')}</button>
                </div>
            )}
            {showConfirm && status === 'pending' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', padding: '0.9rem', borderRadius: '10px', background: 'var(--bg-secondary)' }}>
                    <div style={field}>
                        <label style={label}>{t('f_toast_check')} *</label>
                        <input className="input-field" inputMode="numeric" placeholder={t('f_toast_check_ph')} value={check} onChange={e => setCheck(e.target.value)} maxLength={40} />
                    </div>
                    {!claim.firmaPath && (
                        <>
                            <SenderPicker staff={staff} value={by} onChange={v => { setBy(v); setSig(null); }} label={t('c_by')} />
                            {by && <div style={{ maxWidth: '620px' }}><SignaturePad key={by.id} value={sig} onChange={setSig} disabled={busy} labels={{ signHere: t('sign_here'), clear: t('clear') }} /></div>}
                        </>
                    )}
                    <div style={{ display: 'flex', gap: '0.6rem' }}>
                        <button type="button" className="btn-primary" onClick={confirm} disabled={busy}>{busy ? t('saving') : t('confirm')}</button>
                        <button type="button" style={btnGhost} onClick={() => setShowConfirm(false)}>{t('cancel')}</button>
                    </div>
                </div>
            )}
            {(status === 'ready' || status === 'pending') && (
                <div>
                    <button type="button" style={{ ...btnGhost, color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={cancel} disabled={busy}><XCircle size={16} /> {t('lk_cancel')}</button>
                </div>
            )}
            {err && <div role="alert" style={{ color: 'var(--danger)', fontWeight: 600 }}>{err}</div>}
        </div>
    );
}
