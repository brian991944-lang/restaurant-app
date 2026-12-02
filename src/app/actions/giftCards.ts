'use server';

import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { formatMoney, toCents } from '@/lib/money';
import { isAdminSession } from '@/lib/adminGuard';
import { renderGiftCardPdf } from '@/lib/giftCard/render';
import { DEFAULT_DESIGN, isGiftCardDesign, type GiftCardDesign } from '@/lib/giftCard/designs';
import {
    EXPIRY_YEARS, MIN_CENTS, MAX_CENTS, isEmail, clean, designOf, cardDate, addYearsNy, uniqueCode, deliver,
} from '@/lib/giftCard/core';

/**
 * Gift cards: issued from the app by any Salón employee, emailed at once from
 * the restaurant's own address, and tracked here (balance, redemptions).
 *
 * Issuing SAVES FIRST and sends second: the row exists as PENDIENTE_ENVIO
 * before the email is attempted, so a mail failure never loses a sale — the
 * card shows "Reenviar" and the email goes out on the next try. The code and
 * the amount never change after issue; only balance, status and the email
 * fields move.
 *
 * Expiry is two years from the issue date (New Jersey's 24-month minimum).
 * Money is integer cents throughout. Shared internals live in lib/giftCard/core.ts.
 */

const ROUTE = '/[locale]/gift-cards';

export type GiftCardErrorKey =
    | 'err_amount' | 'err_email' | 'err_purchaser_email' | 'err_not_found'
    | 'err_not_active' | 'err_redeem_amount' | 'err_redeem_over'
    | 'err_admin_only' | 'err_reason' | 'err_issuer' | 'err_signature' | 'err_toast_check'
    | 'err_claimed' | 'save_failed';

type Fail = { success: false; error: string; errorKey: GiftCardErrorKey };
const fail = (errorKey: GiftCardErrorKey, error: string): Fail => ({ success: false, error, errorKey });

export interface IssueGiftCardInput {
    amount: string | number;
    toNames?: string;
    fromNames?: string;
    recipientEmail: string;
    purchaserEmail?: string;
    /** One of GIFT_CARD_DESIGNS; stored in the row's `occasion` column. */
    design?: string;
    message?: string;
    toastCheck?: string;
    /** The server issuing the card (required) ... */
    issuedByName?: string;
    /** ... and their drawn signature (required). SignaturePad's path + viewBox. */
    firmaPath?: string;
    firmaBox?: string;
}

export type IssueGiftCardResult =
    | { success: true; id: string; code: string; emailStatus: 'ENVIADO' | 'ERROR'; emailError: string | null }
    | Fail;

/**
 * Issue a card: validate, save as PENDIENTE_ENVIO, build the PDF, email it,
 * record the outcome. Returns success even when the email failed — the card
 * exists and can be re-sent; the UI shows the email state separately.
 */
export async function issueGiftCard(input: IssueGiftCardInput): Promise<IssueGiftCardResult> {
    const amountCents = toCents(input.amount);
    if (amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
        return fail('err_amount', 'El monto debe estar entre $5.00 y $2,000.00.');
    }
    const recipientEmail = clean(input.recipientEmail, 200);
    if (!isEmail(recipientEmail)) return fail('err_email', 'El correo del destinatario no es válido.');
    const purchaserEmail = clean(input.purchaserEmail, 200);
    if (purchaserEmail && !isEmail(purchaserEmail)) return fail('err_purchaser_email', 'El correo del comprador no es válido.');

    const toNames = clean(input.toNames);
    const fromNames = clean(input.fromNames);
    const design: GiftCardDesign = isGiftCardDesign(input.design) ? input.design : DEFAULT_DESIGN;
    const message = clean(input.message, 600);
    const toastCheck = clean(input.toastCheck, 40);
    const issuedByName = clean(input.issuedByName, 80);
    if (!issuedByName) return fail('err_issuer', 'Elige quién emite la tarjeta.');
    const firmaPath = clean(input.firmaPath, 20_000);
    const firmaBox = clean(input.firmaBox, 40);
    if (!firmaPath || !firmaBox) return fail('err_signature', 'Falta la firma de quien emite la tarjeta.');

    let card: { id: string; code: string; issuedAt: Date; expiresAt: Date };
    try {
        const issuedAt = new Date();
        const code = await uniqueCode();
        card = await prisma.giftCard.create({
            data: {
                code,
                amountCents,
                balanceCents: amountCents,
                toNames: toNames || null,
                fromNames: fromNames || null,
                recipientEmail,
                purchaserEmail: purchaserEmail || null,
                occasion: design,
                message: message || null,
                toastCheck: toastCheck || null,
                issuedByName,
                firmaPath,
                firmaBox,
                // Signed and with the check # already: confirmed on the spot.
                confirmedAt: toastCheck ? issuedAt : null,
                confirmedByName: toastCheck ? issuedByName : null,
                issuedAt,
                expiresAt: addYearsNy(issuedAt, EXPIRY_YEARS),
            },
            select: { id: true, code: true, issuedAt: true, expiresAt: true },
        });
    } catch (e) {
        console.error('[giftCards] create failed', e);
        return fail('save_failed', 'No se pudo guardar la tarjeta.');
    }

    const sent = await deliver(card.id);
    revalidatePath(ROUTE, 'page');
    return { success: true, id: card.id, code: card.code, emailStatus: sent.ok ? 'ENVIADO' : 'ERROR', emailError: sent.ok ? null : sent.error };
}

export type ResendResult = { success: true; emailStatus: 'ENVIADO' | 'ERROR'; emailError: string | null } | Fail;

/** Send the card's email again (after an error, or when the guest lost it). */
export async function resendGiftCard(id: string): Promise<ResendResult> {
    const c = await prisma.giftCard.findUnique({ where: { id }, select: { status: true } });
    if (!c) return fail('err_not_found', 'Tarjeta no encontrada.');
    if (c.status === 'ANULADA') return fail('err_not_active', 'La tarjeta está anulada.');
    const sent = await deliver(id);
    revalidatePath(ROUTE, 'page');
    return { success: true, emailStatus: sent.ok ? 'ENVIADO' : 'ERROR', emailError: sent.ok ? null : sent.error };
}

/** The card PDF as bytes, for the in-app preview / download. */
export async function getGiftCardPdf(id: string): Promise<{ success: true; bytes: number[]; filename: string } | Fail> {
    const c = await prisma.giftCard.findUnique({ where: { id } });
    if (!c) return fail('err_not_found', 'Tarjeta no encontrada.');
    const pdf = await renderGiftCardPdf({
        design: designOf(c.occasion),
        to: c.toNames ?? '',
        amount: formatMoney(c.amountCents),
        from: c.fromNames ?? '',
        expires: cardDate(c.expiresAt),
        code: c.code,
    });
    return { success: true, bytes: Array.from(pdf), filename: `Fusionista_Gift_Certificate_${c.code}.pdf` };
}

export type RedeemResult = { success: true; balanceCents: number; status: 'ACTIVA' | 'AGOTADA' } | Fail;

/** Take `amount` off a card's balance; the card closes when it reaches zero. */
export async function redeemGiftCard(input: { id: string; amount: string | number; toastCheck?: string; note?: string; byName?: string }): Promise<RedeemResult> {
    const amountCents = toCents(input.amount);
    if (amountCents <= 0) return fail('err_redeem_amount', 'El monto a canjear debe ser mayor que cero.');
    try {
        const result = await prisma.$transaction(async (tx) => {
            const c = await tx.giftCard.findUnique({ where: { id: input.id }, select: { balanceCents: true, status: true } });
            if (!c) return fail('err_not_found', 'Tarjeta no encontrada.');
            if (c.status !== 'ACTIVA') return fail('err_not_active', 'La tarjeta no está activa.');
            if (amountCents > c.balanceCents) return fail('err_redeem_over', 'El monto supera el saldo de la tarjeta.');
            const balanceCents = c.balanceCents - amountCents;
            const status: 'ACTIVA' | 'AGOTADA' = balanceCents === 0 ? 'AGOTADA' : 'ACTIVA';
            await tx.giftCardRedemption.create({
                data: {
                    giftCardId: input.id,
                    amountCents,
                    toastCheck: clean(input.toastCheck, 40) || null,
                    note: clean(input.note, 200) || null,
                    byName: clean(input.byName, 80) || null,
                },
            });
            await tx.giftCard.update({ where: { id: input.id }, data: { balanceCents, status } });
            return { success: true as const, balanceCents, status };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        revalidatePath(ROUTE, 'page');
        return result;
    } catch (e) {
        console.error('[giftCards] redeem failed', e);
        return fail('save_failed', 'No se pudo registrar el canje.');
    }
}

export type ConfirmResult = { success: true; confirmedAt: string } | Fail;

/**
 * Confirm a card issued without its Toast check #: record the check # and,
 * if the card was somehow saved without one, the server's signature. The
 * card is confirmed the moment both are on the row.
 */
export async function confirmGiftCard(input: { id: string; toastCheck: string; byName?: string; firmaPath?: string; firmaBox?: string }): Promise<ConfirmResult> {
    const toastCheck = clean(input.toastCheck, 40);
    if (!toastCheck) return fail('err_toast_check', 'Indica el número de check de Toast.');
    const c = await prisma.giftCard.findUnique({ where: { id: input.id }, select: { status: true, firmaPath: true, firmaBox: true, issuedByName: true } });
    if (!c) return fail('err_not_found', 'Tarjeta no encontrada.');
    if (c.status === 'ANULADA') return fail('err_not_active', 'La tarjeta está anulada.');
    const firmaPath = c.firmaPath ?? clean(input.firmaPath, 20_000);
    const firmaBox = c.firmaBox ?? clean(input.firmaBox, 40);
    if (!firmaPath || !firmaBox) return fail('err_signature', 'Falta la firma de quien confirma la tarjeta.');
    const confirmedAt = new Date();
    try {
        await prisma.giftCard.update({
            where: { id: input.id },
            data: {
                toastCheck,
                firmaPath,
                firmaBox,
                confirmedAt,
                confirmedByName: clean(input.byName, 80) || c.issuedByName || null,
            },
        });
    } catch (e) {
        console.error('[giftCards] confirm failed', e);
        return fail('save_failed', 'No se pudo confirmar la tarjeta.');
    }
    revalidatePath(ROUTE, 'page');
    return { success: true, confirmedAt: confirmedAt.toISOString() };
}

/** Admin only: void a card. The row stays, with the reason, for the record. */
export async function voidGiftCard(input: { id: string; reason: string }): Promise<{ success: true } | Fail> {
    if (!(await isAdminSession())) return fail('err_admin_only', 'Solo un administrador puede anular una tarjeta.');
    const reason = clean(input.reason, 200);
    if (!reason) return fail('err_reason', 'Indica el motivo de la anulación.');
    try {
        await prisma.giftCard.update({ where: { id: input.id }, data: { status: 'ANULADA', anuladaAt: new Date(), anuladaMotivo: reason } });
    } catch {
        return fail('err_not_found', 'Tarjeta no encontrada.');
    }
    revalidatePath(ROUTE, 'page');
    return { success: true };
}

export type GiftCardRow = {
    id: string;
    code: string;
    amountCents: number;
    balanceCents: number;
    toNames: string | null;
    fromNames: string | null;
    recipientEmail: string;
    purchaserEmail: string | null;
    occasion: string | null;
    message: string | null;
    toastCheck: string | null;
    issuedByName: string | null;
    issuedAt: string;      // ISO
    expiresAt: string;     // ISO
    status: 'ACTIVA' | 'AGOTADA' | 'ANULADA';
    emailStatus: 'PENDIENTE_ENVIO' | 'ENVIADO' | 'ERROR';
    emailSentAt: string | null;
    emailError: string | null;
    anuladaMotivo: string | null;
    firmaPath: string | null;
    firmaBox: string | null;
    confirmedAt: string | null;
    confirmedByName: string | null;
    redemptions: { id: string; amountCents: number; toastCheck: string | null; note: string | null; byName: string | null; at: string }[];
};

/** Newest first. `q` matches code, names or emails. */
export async function listGiftCards(q = '', limit = 200): Promise<GiftCardRow[]> {
    const term = q.trim();
    const where: Prisma.GiftCardWhereInput = term
        ? {
            OR: [
                { code: { contains: term, mode: 'insensitive' } },
                { toNames: { contains: term, mode: 'insensitive' } },
                { fromNames: { contains: term, mode: 'insensitive' } },
                { recipientEmail: { contains: term, mode: 'insensitive' } },
                { purchaserEmail: { contains: term, mode: 'insensitive' } },
            ],
        }
        : {};
    const rows = await prisma.giftCard.findMany({
        where,
        orderBy: { issuedAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 500),
        include: { redemptions: { orderBy: { at: 'desc' } } },
    });
    return rows.map(r => ({
        id: r.id,
        code: r.code,
        amountCents: r.amountCents,
        balanceCents: r.balanceCents,
        toNames: r.toNames,
        fromNames: r.fromNames,
        recipientEmail: r.recipientEmail,
        purchaserEmail: r.purchaserEmail,
        occasion: r.occasion,
        message: r.message,
        toastCheck: r.toastCheck,
        issuedByName: r.issuedByName,
        issuedAt: r.issuedAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
        status: r.status,
        emailStatus: r.emailStatus,
        emailSentAt: r.emailSentAt?.toISOString() ?? null,
        emailError: r.emailError,
        anuladaMotivo: r.anuladaMotivo,
        firmaPath: r.firmaPath,
        firmaBox: r.firmaBox,
        confirmedAt: r.confirmedAt?.toISOString() ?? null,
        confirmedByName: r.confirmedByName,
        redemptions: r.redemptions.map(x => ({
            id: x.id, amountCents: x.amountCents, toastCheck: x.toastCheck, note: x.note, byName: x.byName, at: x.at.toISOString(),
        })),
    }));
}

// ─────────────────────────────────────────────────────────────
// Claim links: the server records the sale and sends the customer a link;
// the customer fills in names, design and email; the card is issued then.

/** How long a link stays usable. */
const CLAIM_LINK_DAYS = 60;

export type ClaimRow = {
    id: string;
    token: string;
    amountCents: number;
    toastCheck: string | null;
    issuedByName: string;
    firmaPath: string | null;
    firmaBox: string | null;
    confirmedAt: string | null;
    confirmedByName: string | null;
    expiresAt: string;
    openedAt: string | null;
    openCount: number;
    claimedAt: string | null;
    cancelledAt: string | null;
    createdAt: string;
    card: { id: string; code: string; toNames: string | null; recipientEmail: string; emailStatus: 'PENDIENTE_ENVIO' | 'ENVIADO' | 'ERROR' } | null;
};

function claimRow(r: {
    id: string; token: string; amountCents: number; toastCheck: string | null; issuedByName: string;
    firmaPath: string | null; firmaBox: string | null; confirmedAt: Date | null; confirmedByName: string | null;
    expiresAt: Date; openedAt: Date | null; openCount: number; claimedAt: Date | null; cancelledAt: Date | null; createdAt: Date;
    giftCard: { id: string; code: string; toNames: string | null; recipientEmail: string; emailStatus: 'PENDIENTE_ENVIO' | 'ENVIADO' | 'ERROR' } | null;
}): ClaimRow {
    return {
        id: r.id, token: r.token, amountCents: r.amountCents, toastCheck: r.toastCheck, issuedByName: r.issuedByName,
        firmaPath: r.firmaPath, firmaBox: r.firmaBox,
        confirmedAt: r.confirmedAt?.toISOString() ?? null, confirmedByName: r.confirmedByName,
        expiresAt: r.expiresAt.toISOString(), openedAt: r.openedAt?.toISOString() ?? null, openCount: r.openCount,
        claimedAt: r.claimedAt?.toISOString() ?? null,
        cancelledAt: r.cancelledAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(),
        card: r.giftCard,
    };
}

const CLAIM_CARD_SELECT = { id: true, code: true, toNames: true, recipientEmail: true, emailStatus: true } as const;

export type CreateClaimResult = { success: true; claim: ClaimRow } | Fail;

/**
 * Create a link for the customer. The server picks the amount, signs, and
 * (ideally) enters the Toast check #; with the check # the link is live at
 * once, without it the link shows "pending" to the customer until someone
 * confirms it in the app.
 */
export async function createClaimLink(input: { amount: string | number; toastCheck?: string; issuedByName?: string; firmaPath?: string; firmaBox?: string }): Promise<CreateClaimResult> {
    const amountCents = toCents(input.amount);
    if (amountCents < MIN_CENTS || amountCents > MAX_CENTS) return fail('err_amount', 'El monto debe estar entre $5.00 y $2,000.00.');
    const issuedByName = clean(input.issuedByName, 80);
    if (!issuedByName) return fail('err_issuer', 'Elige quién emite la tarjeta.');
    const firmaPath = clean(input.firmaPath, 20_000);
    const firmaBox = clean(input.firmaBox, 40);
    if (!firmaPath || !firmaBox) return fail('err_signature', 'Falta la firma de quien emite la tarjeta.');
    const toastCheck = clean(input.toastCheck, 40);
    try {
        const { randomBytes } = await import('node:crypto');
        const now = new Date();
        const r = await prisma.giftCardClaim.create({
            data: {
                token: randomBytes(18).toString('base64url'),
                amountCents,
                toastCheck: toastCheck || null,
                issuedByName,
                firmaPath,
                firmaBox,
                confirmedAt: toastCheck ? now : null,
                confirmedByName: toastCheck ? issuedByName : null,
                expiresAt: new Date(now.getTime() + CLAIM_LINK_DAYS * 86_400_000),
            },
            include: { giftCard: { select: CLAIM_CARD_SELECT } },
        });
        revalidatePath(ROUTE, 'page');
        return { success: true, claim: claimRow(r) };
    } catch (e) {
        console.error('[giftCards] createClaimLink failed', e);
        return fail('save_failed', 'No se pudo crear el enlace.');
    }
}

/** Newest first; claimed links older than 60 days drop off. */
export async function listClaimLinks(): Promise<ClaimRow[]> {
    const since = new Date(Date.now() - CLAIM_LINK_DAYS * 86_400_000);
    const rows = await prisma.giftCardClaim.findMany({
        where: { OR: [{ claimedAt: null }, { claimedAt: { gte: since } }] },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: { giftCard: { select: CLAIM_CARD_SELECT } },
    });
    return rows.map(claimRow);
}

/** Record the Toast check # (and the signature if missing) on a link; this is what makes it usable. */
export async function confirmClaimLink(input: { id: string; toastCheck: string; byName?: string; firmaPath?: string; firmaBox?: string }): Promise<ConfirmResult> {
    const toastCheck = clean(input.toastCheck, 40);
    if (!toastCheck) return fail('err_toast_check', 'Indica el número de check de Toast.');
    const c = await prisma.giftCardClaim.findUnique({ where: { id: input.id }, select: { firmaPath: true, firmaBox: true, issuedByName: true, cancelledAt: true, claimedAt: true, giftCardId: true } });
    if (!c) return fail('err_not_found', 'Enlace no encontrado.');
    if (c.cancelledAt) return fail('err_not_active', 'El enlace está cancelado.');
    const firmaPath = c.firmaPath ?? clean(input.firmaPath, 20_000);
    const firmaBox = c.firmaBox ?? clean(input.firmaBox, 40);
    if (!firmaPath || !firmaBox) return fail('err_signature', 'Falta la firma de quien confirma.');
    const confirmedAt = new Date();
    const confirmedByName = clean(input.byName, 80) || c.issuedByName;
    try {
        await prisma.$transaction(async (tx) => {
            await tx.giftCardClaim.update({ where: { id: input.id }, data: { toastCheck, firmaPath, firmaBox, confirmedAt, confirmedByName } });
            // A card already issued from this link inherits the confirmation.
            if (c.giftCardId) {
                await tx.giftCard.update({ where: { id: c.giftCardId }, data: { toastCheck, firmaPath, firmaBox, confirmedAt, confirmedByName } });
            }
        });
    } catch (e) {
        console.error('[giftCards] confirmClaimLink failed', e);
        return fail('save_failed', 'No se pudo confirmar el enlace.');
    }
    revalidatePath(ROUTE, 'page');
    return { success: true, confirmedAt: confirmedAt.toISOString() };
}

/** Cancel an unused link (a wrong amount, a sale that fell through). A claimed link cannot be cancelled — void the card instead. */
export async function cancelClaimLink(id: string): Promise<{ success: true } | Fail> {
    const c = await prisma.giftCardClaim.findUnique({ where: { id }, select: { claimedAt: true } });
    if (!c) return fail('err_not_found', 'Enlace no encontrado.');
    if (c.claimedAt) return fail('err_claimed', 'El cliente ya usó este enlace; anula la tarjeta en su lugar.');
    await prisma.giftCardClaim.update({ where: { id }, data: { cancelledAt: new Date() } });
    revalidatePath(ROUTE, 'page');
    return { success: true };
}
