// Gift card internals shared by the staff actions (app/actions/giftCards.ts)
// and the public claim action (app/actions/giftCardClaim.ts): the code
// generator, dates, validation helpers, and `deliver` — PDF + email for a
// saved card. Server only; not a server-action module itself.

import prisma from '@/lib/prisma';
import { formatMoney } from '@/lib/money';
import { renderGiftCardPdf } from './render';
import { DEFAULT_DESIGN, isGiftCardDesign, type GiftCardDesign } from './designs';
import { sendGiftCardEmail } from './email';

/** Two calendar years, by decision (NJ minimum). */
export const EXPIRY_YEARS = 2;

/** Issued amounts outside this range are a typo, not a sale. */
export const MIN_CENTS = 500;
export const MAX_CENTS = 200_000;

/** Code alphabet: no 0/O/1/I so a code read over the phone can't be misheard. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_PREFIX = 'FUS';
const CODE_LENGTH = 6;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isEmail = (s: string) => EMAIL_RE.test(s);

export const clean = (v: unknown, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The `occasion` column holds the design key; anything else (older rows) renders on the default design. */
export const designOf = (occasion: string | null): GiftCardDesign => (isGiftCardDesign(occasion) ? occasion : DEFAULT_DESIGN);

const NY = 'America/New_York';

/** 'MM/DD/YYYY' in New York, as printed on the card. */
export function cardDate(d: Date): string {
    return new Intl.DateTimeFormat('en-US', { timeZone: NY, month: '2-digit', day: '2-digit', year: 'numeric' }).format(d);
}

/** 'November 25, 2026' in New York, as written in the email. */
export function longDate(d: Date): string {
    return new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'long', day: 'numeric', year: 'numeric' }).format(d);
}

/** Same calendar day `years` on, in New York; Feb 29 lands on Feb 28. */
export function addYearsNy(from: Date, years: number): Date {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: NY, year: 'numeric', month: 'numeric', day: 'numeric' })
        .formatToParts(from);
    const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
    const y = get('year') + years;
    const m = get('month');
    const d = Math.min(get('day'), new Date(Date.UTC(y, m, 0)).getUTCDate());
    // End of that day in New York (EST/EDT); good enough for a two-year expiry.
    return new Date(Date.UTC(y, m - 1, d, 23 + 5, 59, 59));
}

function randomCode(): string {
    let s = CODE_PREFIX;
    for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    return s;
}

export async function uniqueCode(): Promise<string> {
    for (let i = 0; i < 10; i++) {
        const code = randomCode();
        const taken = await prisma.giftCard.findUnique({ where: { code }, select: { id: true } });
        if (!taken) return code;
    }
    throw new Error('No se pudo generar un código único');
}

/** Build the PDF and send the email for an existing card; records the result on the row. */
export async function deliver(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const c = await prisma.giftCard.findUnique({ where: { id } });
    if (!c) return { ok: false, error: 'Tarjeta no encontrada' };
    try {
        const amount = formatMoney(c.amountCents);
        const pdf = await renderGiftCardPdf({
            design: designOf(c.occasion),
            to: c.toNames ?? '',
            amount,
            from: c.fromNames ?? '',
            expires: cardDate(c.expiresAt),
            code: c.code,
        });
        await sendGiftCardEmail({
            toNames: c.toNames ?? '',
            fromNames: c.fromNames ?? '',
            amount,
            code: c.code,
            issued: longDate(c.issuedAt),
            expires: longDate(c.expiresAt),
            message: c.message ?? '',
            recipientEmail: c.recipientEmail,
            purchaserEmail: c.purchaserEmail ?? '',
            pdf,
        });
        await prisma.giftCard.update({ where: { id }, data: { emailStatus: 'ENVIADO', emailSentAt: new Date(), emailError: null } });
        return { ok: true };
    } catch (e) {
        const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        console.error('[giftCards] send failed', c.code, error);
        await prisma.giftCard.update({ where: { id }, data: { emailStatus: 'ERROR', emailError: error } }).catch(() => undefined);
        return { ok: false, error };
    }
}
