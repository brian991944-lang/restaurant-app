'use server';

import prisma from '@/lib/prisma';
import { PosSource } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { isAdminSession } from '@/lib/adminGuard';
import { lastToastBusinessDates, dateColumn } from '@/lib/pos/toastBusinessDate';
import { refreshToastSalesIfStale, toastTodayUpdatedAt } from '@/lib/salon/liveStock';
import { runToastConsumptionCore } from '@/lib/pos/toastConsumption';

// Inventario "Ventas hoy": what today's Toast sales took out of every portioned
// item (metric Units), worked out from the stored Toast figures and each dish's
// recipe / modifier ingredients. Read-only. Admins also get a button that runs
// the same Toast deduction the nightly close runs, so stock can be checked
// against tonight's sales without waiting for the cron.

export type VentasHoyRow = {
    ingredientId: string;
    name: string;
    sold: number;
    /** Already taken out of stock for today's sales (by the nightly run or the button). */
    deducted: number;
    /** Wanted but not taken because stock was at 0. */
    clamped: number;
    thawing: number | null;
    frozen: number | null;
    dishes: { name: string; qty: number }[];
};

export type VentasHoy = {
    businessDate: string;
    updatedAt: string | null;
    rows: VentasHoyRow[];
    /** Dishes sold today that take out no portioned item. */
    noPortions: { name: string; qty: number; mapped: boolean }[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function getVentasHoy(locale: 'es' | 'en' = 'es'): Promise<{ success: boolean; error?: string; data?: VentasHoy }> {
    try {
        try { await refreshToastSalesIfStale(); } catch (e) {
            console.error('Ventas hoy: Toast refresh failed:', e instanceof Error ? e.message : e);
        }
        const today = lastToastBusinessDates(1)[0];
        const businessDate = dateColumn(today);
        const sales = await prisma.posDailyItemSales.findMany({
            where: { source: PosSource.TOAST, businessDate },
            select: { kind: true, posItemGuid: true, parentPosItemGuid: true, displayName: true, menuItemId: true, paidQty: true, openQty: true }
        });
        const sold = sales.map(s => ({ ...s, qty: s.paidQty + s.openQty })).filter(s => s.qty > 0);

        const itemGuids = [...new Set(sold.filter(s => s.kind === 'ITEM').map(s => s.posItemGuid))];
        const modKeys = [...new Set(sold.filter(s => s.kind !== 'ITEM').map(s => `${s.posItemGuid}|${s.parentPosItemGuid}`))];
        const mappings = await prisma.posItemMapping.findMany({
            where: { source: PosSource.TOAST, OR: [{ kind: 'ITEM', posGuid: { in: itemGuids } }, { kind: 'MODIFIER', posGuid: { in: modKeys } }] },
            select: { kind: true, posGuid: true, menuItemId: true, menuItemModifierId: true, qtyMultiplier: true }
        });
        const itemMap = new Map(mappings.filter(m => m.kind === 'ITEM').map(m => [m.posGuid, m]));
        const modMap = new Map(mappings.filter(m => m.kind === 'MODIFIER').map(m => [m.posGuid, m]));

        const menuIds = [...new Set(sold.map(s => (s.kind === 'ITEM' ? (itemMap.get(s.posItemGuid)?.menuItemId ?? s.menuItemId) : null)).filter((x): x is string => !!x))];
        const modIds = [...new Set(modKeys.map(k => modMap.get(k)?.menuItemModifierId).filter((x): x is string => !!x))];
        const [recipes, modIngs, menuItems, modifiers] = await Promise.all([
            prisma.recipeIngredient.findMany({ where: { menuItemId: { in: menuIds } }, select: { menuItemId: true, ingredientId: true, quantity: true } }),
            prisma.modifierIngredient.findMany({ where: { modifierId: { in: modIds } }, select: { modifierId: true, ingredientId: true, quantity: true } }),
            prisma.menuItem.findMany({ where: { id: { in: menuIds } }, select: { id: true, name: true, nameEs: true } }),
            prisma.menuItemModifier.findMany({ where: { id: { in: modIds } }, select: { id: true, name: true, menuItemId: true } })
        ]);
        const ingIds = [...new Set([...recipes, ...modIngs].map(r => r.ingredientId))];
        const ingredients = await prisma.ingredient.findMany({
            where: { id: { in: ingIds } },
            select: { id: true, name: true, nameEs: true, metric: true, inventory: { select: { frozenQty: true, thawingQty: true } } }
        });
        const ingById = new Map(ingredients.map(i => [i.id, i]));
        const dishName = new Map(menuItems.map(m => [m.id, (locale === 'es' ? m.nameEs : null) || m.name]));
        const modById = new Map(modifiers.map(m => [m.id, m]));

        const rows = new Map<string, VentasHoyRow>();
        const add = (ingredientId: string, qty: number, dish: string) => {
            const ing = ingById.get(ingredientId);
            if (!ing || ing.metric !== 'Units' || !(qty > 0)) return false;
            let row = rows.get(ingredientId);
            if (!row) {
                row = {
                    ingredientId, name: (locale === 'es' ? ing.nameEs : null) || ing.name, sold: 0, deducted: 0, clamped: 0,
                    thawing: ing.inventory ? r2(ing.inventory.thawingQty) : null, frozen: ing.inventory ? r2(ing.inventory.frozenQty) : null, dishes: []
                };
                rows.set(ingredientId, row);
            }
            row.sold += qty;
            const d = row.dishes.find(x => x.name === dish);
            if (d) d.qty += qty; else row.dishes.push({ name: dish, qty });
            return true;
        };

        const noPortions = new Map<string, { name: string; qty: number; mapped: boolean }>();
        const tookPortion = new Set<string>(); // ITEM posItemGuid that took something (itself or a modifier)
        for (const s of sold) {
            if (s.kind !== 'ITEM') continue;
            const m = itemMap.get(s.posItemGuid);
            const menuItemId = m?.menuItemId ?? s.menuItemId;
            if (!menuItemId) continue;
            const units = s.qty * (m?.qtyMultiplier ?? 1);
            const name = dishName.get(menuItemId) ?? s.displayName;
            for (const r of recipes.filter(x => x.menuItemId === menuItemId)) {
                if (add(r.ingredientId, units * r.quantity, name)) tookPortion.add(s.posItemGuid);
            }
        }
        for (const s of sold) {
            if (s.kind === 'ITEM') continue;
            const modId = modMap.get(`${s.posItemGuid}|${s.parentPosItemGuid}`)?.menuItemModifierId;
            if (!modId) continue;
            const mod = modById.get(modId);
            const parentName = mod ? dishName.get(mod.menuItemId) : undefined;
            const name = parentName ? `${parentName} · ${mod!.name}` : (mod?.name ?? s.displayName);
            for (const r of modIngs.filter(x => x.modifierId === modId)) {
                if (add(r.ingredientId, s.qty * r.quantity, name)) tookPortion.add(s.parentPosItemGuid);
            }
        }
        for (const s of sold) {
            if (s.kind !== 'ITEM' || tookPortion.has(s.posItemGuid)) continue;
            const m = itemMap.get(s.posItemGuid);
            const menuItemId = m?.menuItemId ?? s.menuItemId;
            const name = (menuItemId && dishName.get(menuItemId)) || s.displayName;
            const prev = noPortions.get(name);
            if (prev) prev.qty += s.qty; else noPortions.set(name, { name, qty: s.qty, mapped: !!menuItemId });
        }

        // What the deduction already took for today's sales.
        const deductions = await prisma.posSalesDeduction.findMany({
            where: { ingredientId: { in: [...rows.keys()] }, line: { source: PosSource.TOAST, businessDate } },
            select: { ingredientId: true, qtyDeducted: true, qtyClamped: true }
        });
        for (const d of deductions) {
            const row = rows.get(d.ingredientId);
            if (!row) continue;
            row.deducted += Number(d.qtyDeducted);
            row.clamped += Number(d.qtyClamped);
        }

        const list = [...rows.values()].map(r => ({
            ...r, sold: r2(r.sold), deducted: r2(r.deducted), clamped: r2(r.clamped),
            dishes: r.dishes.map(d => ({ ...d, qty: r2(d.qty) })).sort((a, b) => b.qty - a.qty)
        })).sort((a, b) => b.sold - a.sold || a.name.localeCompare(b.name, locale));
        const updatedAt = await toastTodayUpdatedAt();
        return {
            success: true,
            data: {
                businessDate: today,
                updatedAt: updatedAt ? updatedAt.toISOString() : null,
                rows: list,
                noPortions: [...noPortions.values()].map(n => ({ ...n, qty: r2(n.qty) })).sort((a, b) => b.qty - a.qty)
            }
        };
    } catch (e) {
        console.error('Ventas hoy failed:', e instanceof Error ? e.message : e);
        return { success: false, error: 'No se pudieron leer las ventas de hoy.' };
    }
}

/**
 * Admin: take today's Toast sales out of stock now — the same run the nightly
 * close makes (last 3 business days, nothing before the count baseline,
 * thawed stock first, then frozen). Safe to repeat: each sale moves stock once.
 */
export async function descontarVentasAhora(): Promise<{ success: boolean; error?: string; applied?: number; lines?: number }> {
    if (!(await isAdminSession())) return { success: false, error: 'Solo un administrador puede descontar ventas.' };
    try {
        const reports = await runToastConsumptionCore(lastToastBusinessDates(3), { dryRun: false });
        revalidatePath('/[locale]/inventory', 'page');
        const errors = reports.flatMap(r => r.errors);
        if (errors.length) console.error('Descontar ventas ahora:', errors.slice(0, 5));
        return {
            success: errors.length === 0,
            error: errors.length ? 'Algunas ventas no se pudieron descontar.' : undefined,
            applied: reports.reduce((s, r) => s + (r.applied ?? 0), 0),
            lines: reports.reduce((s, r) => s + (r.lines ?? 0), 0)
        };
    } catch (e) {
        console.error('Descontar ventas ahora failed:', e instanceof Error ? e.message : e);
        return { success: false, error: 'No se pudieron descontar las ventas.' };
    }
}
