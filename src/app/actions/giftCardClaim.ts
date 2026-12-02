'use server';

import prisma from '@/lib/prisma';
import { formatMoney } from '@/lib/money';
import { DEFAULT_DESIGN, isGiftCardDesign, type GiftCardDesign } from '@/lib/giftCard/designs';
import { EXPIRY_YEARS, isEmail, clean, addYearsNy, uniqueCode, deliver, cardDate } from '@/lib/giftCard/core';

/**
 * PUBLIC: the customer side of a claim link (/gc/<token>). No admin cookie,
 * no staff session — the token IS the authorization, and it is one-time.
 * Nothing here reveals more than the link's amount and state.
 */

export type ClaimState =
    | { state: 'invalid' }
    | { state: 'pending'; amount: string }     // sale not confirmed yet
    | { state: 'expired'; amount: string }
    | { state: 'cancelled' }
    | { state: 'claimed'; amount: string; code: string; recipientEmail: string; design: GiftCardDesign; toNames: string; fromNames: string; expires: string }
    | { state: 'ready'; amount: string };

export async function getClaimState(token: string): Promise<ClaimState> {
    const t = clean(token, 64);
    if (!t) return { state: 'invalid' };
    const c = await prisma.giftCardClaim.findUnique({
        where: { token: t },
        include: { giftCard: { select: { code: true, recipientEmail: true, occasion: true, toNames: true, fromNames: true, expiresAt: true } } },
    });
    if (!c) return { state: 'invalid' };
    const amount = formatMoney(c.amountCents);
    if (c.cancelledAt) return { state: 'cancelled' };
    if (c.claimedAt && c.giftCard) {
        return {
            state: 'claimed', amount, code: c.giftCard.code, recipientEmail: c.giftCard.recipientEmail,
            design: isGiftCardDesign(c.giftCard.occasion) ? c.giftCard.occasion : DEFAULT_DESIGN,
            toNames: c.giftCard.toNames ?? '', fromNames: c.giftCard.fromNames ?? '', expires: cardDate(c.giftCard.expiresAt),
        };
    }
    if (c.expiresAt.getTime() < Date.now()) return { state: 'expired', amount };
    // A live link being looked at: note it, so the staff list can show "opened".
    await prisma.giftCardClaim.update({
        where: { id: c.id },
        data: { openedAt: c.openedAt ?? new Date(), openCount: { increment: 1 } },
    }).catch(() => undefined);
    if (!c.confirmedAt) return { state: 'pending', amount };
    return { state: 'ready', amount };
}

export type ClaimErrorKey = 'invalid' | 'pending' | 'expired' | 'cancelled' | 'claimed' | 'email' | 'purchaser_email' | 'failed';
export type ClaimResult =
    | { success: true; code: string; recipientEmail: string; emailStatus: 'ENVIADO' | 'ERROR' }
    | { success: false; errorKey: ClaimErrorKey };

/**
 * Issue the card from a confirmed link. The link is closed ATOMICALLY first
 * (updateMany on claimedAt IS NULL), so two taps on "Send" cannot make two
 * cards; if the card could not be created after that, the link is reopened.
 */
export async function claimGiftCard(input: {
    token: string; design?: string; toNames?: string; fromNames?: string;
    recipientEmail: string; purchaserEmail?: string; message?: string;
}): Promise<ClaimResult> {
    const token = clean(input.token, 64);
    const recipientEmail = clean(input.recipientEmail, 200);
    if (!isEmail(recipientEmail)) return { success: false, errorKey: 'email' };
    const purchaserEmail = clean(input.purchaserEmail, 200);
    if (purchaserEmail && !isEmail(purchaserEmail)) return { success: false, errorKey: 'purchaser_email' };
    const design: GiftCardDesign = isGiftCardDesign(input.design) ? input.design : DEFAULT_DESIGN;
    const toNames = clean(input.toNames);
    const fromNames = clean(input.fromNames);
    const message = clean(input.message, 600);

    const c = await prisma.giftCardClaim.findUnique({ where: { token } });
    if (!c) return { success: false, errorKey: 'invalid' };
    if (c.cancelledAt) return { success: false, errorKey: 'cancelled' };
    if (c.claimedAt) return { success: false, errorKey: 'claimed' };
    if (c.expiresAt.getTime() < Date.now()) return { success: false, errorKey: 'expired' };
    if (!c.confirmedAt) return { success: false, errorKey: 'pending' };

    const now = new Date();
    // Close the link first; only one caller can win this update.
    const closed = await prisma.giftCardClaim.updateMany({ where: { id: c.id, claimedAt: null, cancelledAt: null }, data: { claimedAt: now } });
    if (closed.count !== 1) return { success: false, errorKey: 'claimed' };

    let cardId: string;
    let code: string;
    try {
        code = await uniqueCode();
        const card = await prisma.giftCard.create({
            data: {
                code,
                amountCents: c.amountCents,
                balanceCents: c.amountCents,
                toNames: toNames || null,
                fromNames: fromNames || null,
                recipientEmail,
                purchaserEmail: purchaserEmail || null,
                occasion: design,
                message: message || null,
                toastCheck: c.toastCheck,
                issuedByName: c.issuedByName,
                firmaPath: c.firmaPath,
                firmaBox: c.firmaBox,
                confirmedAt: c.confirmedAt,
                confirmedByName: c.confirmedByName,
                issuedAt: now,
                expiresAt: addYearsNy(now, EXPIRY_YEARS),
                claim: { connect: { id: c.id } },
            },
            select: { id: true },
        });
        cardId = card.id;
    } catch (e) {
        console.error('[giftCardClaim] create failed', e);
        await prisma.giftCardClaim.updateMany({ where: { id: c.id, giftCardId: null }, data: { claimedAt: null } }).catch(() => undefined);
        return { success: false, errorKey: 'failed' };
    }

    const sent = await deliver(cardId);
    return { success: true, code, recipientEmail, emailStatus: sent.ok ? 'ENVIADO' : 'ERROR' };
}
