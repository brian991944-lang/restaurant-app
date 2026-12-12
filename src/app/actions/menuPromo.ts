'use server';

import prisma from '@/lib/prisma';
import { revalidateMenuPaths } from '@/lib/menuRevalidate';
import { newForceToken } from '@/lib/menuSnapshot';
import { isAdminSession } from '@/lib/adminGuard';

// The iPad menu pop-up the admin uploads (Menú > Popup iPad). One MenuPromo
// row, id 1. Saving rotates MenuPublishState.forceToken so every installed
// iPad re-downloads the snapshot (and caches the image) on its next poll,
// within about two minutes, instead of waiting for the 9 AM data window.

export type MenuPromoAdmin = {
    enabled: boolean;
    imageUrl: string | null;
    labelEn: string;
    labelEs: string;
    endsAt: string | null;
    updatedAt: string | null;
};

const DEFAULTS = { labelEn: 'Christmas Catering', labelEs: 'Catering de Navidad' };

export async function getMenuPromoAdmin(): Promise<MenuPromoAdmin> {
    const row = await prisma.menuPromo.findUnique({ where: { id: 1 } }).catch(e => {
        console.error('getMenuPromoAdmin failed:', e);
        return null;
    });
    return {
        enabled: row?.enabled ?? false,
        imageUrl: row?.imageUrl ?? null,
        labelEn: row?.labelEn ?? DEFAULTS.labelEn,
        labelEs: row?.labelEs ?? DEFAULTS.labelEs,
        endsAt: row?.endsAt ? row.endsAt.toISOString() : null,
        updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
    };
}

export async function saveMenuPromo(data: {
    enabled: boolean;
    imageUrl: string | null;
    labelEn: string;
    labelEs: string;
    /** ISO time, or null for no end. */
    endsAt: string | null;
}) {
    try {
        if (!(await isAdminSession())) {
            return { success: false, error: 'Solo un administrador puede cambiar el popup.' };
        }
        const imageUrl = data.imageUrl?.trim() || null;
        if (imageUrl && !/^https:\/\//.test(imageUrl)) {
            return { success: false, error: 'La imagen no es válida.' };
        }
        if (data.enabled && !imageUrl) {
            return { success: false, error: 'Sube una imagen antes de encender el popup.' };
        }
        let endsAt: Date | null = null;
        if (data.endsAt) {
            endsAt = new Date(data.endsAt);
            if (Number.isNaN(endsAt.getTime())) {
                return { success: false, error: 'La fecha de fin no es válida.' };
            }
        }
        const fields = {
            enabled: data.enabled,
            imageUrl,
            labelEn: data.labelEn.trim().slice(0, 40) || DEFAULTS.labelEn,
            labelEs: data.labelEs.trim().slice(0, 40) || DEFAULTS.labelEs,
            endsAt,
        };
        const token = newForceToken();
        await prisma.$transaction([
            prisma.menuPromo.upsert({ where: { id: 1 }, update: fields, create: { id: 1, ...fields } }),
            prisma.menuPublishState.upsert({
                where: { id: 1 },
                update: { forceToken: token },
                create: { id: 1, forceToken: token },
            }),
        ]);
        revalidateMenuPaths();
        return { success: true, promo: await getMenuPromoAdmin() };
    } catch (e) {
        console.error('saveMenuPromo failed:', e);
        return { success: false, error: 'No se pudo guardar el popup.' };
    }
}
