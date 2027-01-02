'use server';

import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { recipeQtyToStockQty } from '@/lib/conversion';
import { getBusinessDate, getScheduleWindowUtc, nyWallToUtc } from '@/lib/businessDay';
import { revalidatePath } from 'next/cache';
import { pushSalonItemToClover } from '@/app/actions/clover';
import { getRecentPurchaseWeights } from '@/app/actions/purchases';
import { getPieceSummary } from '@/app/actions/cleaning';
import { isAdminSession } from '@/lib/adminGuard';
import {
    computeSalonLive, countBaseQtyFor, refreshToastSalesIfStale, toastTodayUpdatedAt, type SalonLive
} from '@/lib/salon/liveStock';
import { lastSalonCounts, lastSalonDeductionAt, logSalonCount } from '@/lib/salon/dailyDeduct';

async function translateToSpanish(text: string): Promise<string> {
    if (!text) return text;
    try {
        const response = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=es&dt=t&q=${encodeURIComponent(text)}`);
        const data = await response.json();
        return data[0][0][0] || text;
    } catch (e) {
        console.error("Translation fail:", e);
        return `${text} (ES)`;
    }
}

export async function getInventory(
    { includeInactive = false, scope = 'kitchen' }: { includeInactive?: boolean; scope?: 'kitchen' | 'salon' | 'all' } = {}
) {
    // Built conditionally so we never pass undefined-valued keys to Prisma.
    const where: Prisma.IngredientWhereInput = {
        type: {
            in: ['RAW', 'PROCESSED', 'PREP_RECIPE']
        }
    };
    if (!includeInactive) where.isActive = true;
    if (scope === 'kitchen') where.showInKitchen = true;
    else if (scope === 'salon') where.isSalonItem = true;

    return prisma.ingredient.findMany({
        where,
        include: {
            category: true,
            provider: true,
            inventory: true,
            parent: true,
            vendorMarketItems: true,
            composedOf: {
                include: {
                    ingredient: true
                }
            },
            transactions: {
                where: {
                    // Both POS feeds; Toast voids come back as reversals and
                    // are subtracted by the page.
                    type: { in: ['SALES_DEDUCT_CLOVER', 'SALES_DEDUCT_TOAST', 'SALES_REVERSAL_TOAST'] },
                    createdAt: {
                        // Deductions since the current business day began (NY),
                        // not since server-local midnight (UTC on Vercel).
                        gte: getScheduleWindowUtc(getBusinessDate()).start
                    }
                }
            }
        }
    });
}

/**
 * Salón stock list for the salón admin view. Deliberately unfiltered on
 * isActive: disabled items still need to be visible and manageable there.
 * salonStock is a nullable relation — an ingredient imported before its stock
 * row existed comes back with salonStock null.
 */
export async function getSalonStock() {
    return prisma.ingredient.findMany({
        where: { isSalonItem: true },
        orderBy: { name: 'asc' },
        include: {
            salonStock: true,
            category: true
        }
    });
}

/**
 * The Salón list with live stock: each drink's last count minus the Toast
 * sales (paid + open) since then — see src/lib/salon/liveStock.ts. `live` is
 * null for an item with no stock row, or for every item if the sales could
 * not be read (the page then shows the counted numbers as they are).
 */
export async function getSalonLiveStock(): Promise<{
    rows: (Awaited<ReturnType<typeof getSalonStock>>[number] & { live: SalonLive | null; lastCountAt: string | null })[];
    salesUpdatedAt: string | null;
    /** When Toast sales were last taken off the stored stock (nightly), or null if never. */
    deductedAt: string | null;
}> {
    const rows = await getSalonStock();
    let live = new Map<string, SalonLive>();
    let salesUpdatedAt: Date | null = null;
    let lastCounts = new Map<string, Date | null>();
    let deductedAt: Date | null = null;
    try {
        [lastCounts, deductedAt] = await Promise.all([
            lastSalonCounts(rows.filter(r => r.salonStock).map(r => ({ ingredientId: r.id, countedAt: r.salonStock!.countedAt }))),
            lastSalonDeductionAt()
        ]);
    } catch (e) {
        console.error('Salón count dates failed:', e instanceof Error ? e.message : e);
    }
    try {
        [live, salesUpdatedAt] = await Promise.all([
            computeSalonLive(rows.filter(r => r.salonStock).map(r => ({
                ingredientId: r.id,
                qtyFront: r.salonStock!.qtyFront,
                qtyBodega: r.salonStock!.qtyBodega,
                countedAt: r.salonStock!.countedAt,
                countBaseQty: r.salonStock!.countBaseQty,
                cloverItemId: r.salonStock!.cloverItemId
            }))),
            toastTodayUpdatedAt()
        ]);
    } catch (e) {
        console.error('Salón live stock failed:', e instanceof Error ? e.message : e);
    }
    return {
        rows: rows.map(r => ({
            ...r,
            live: live.get(r.id) ?? null,
            lastCountAt: (lastCounts.get(r.id) ?? r.salonStock?.countedAt ?? null)?.toISOString() ?? null
        })),
        salesUpdatedAt: salesUpdatedAt?.toISOString() ?? null,
        deductedAt: deductedAt?.toISOString() ?? null
    };
}

/**
 * Re-read today's Toast sales if they are more than 10 minutes old. Open to
 * staff as well as admins: it only reads Toast and rewrites the same daily
 * figures the nightly cron does, and the age check keeps it to one read
 * every few minutes however many tablets ask.
 */
export async function refreshSalonSales(): Promise<{ synced: boolean }> {
    try {
        return { synced: await refreshToastSalesIfStale() };
    } catch (e) {
        console.error('Salón Toast refresh failed:', e instanceof Error ? e.message : e);
        return { synced: false };
    }
}

/** 'YYYY-MM-DDTHH:mm' in New York time → the UTC instant, or null if malformed. */
function parseNyLocal(value: string): Date | null {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value ?? '');
    if (!m) return null;
    const hour = Number(m[2]), minute = Number(m[3]);
    if (hour > 23 || minute > 59) return null;
    return nyWallToUtc(m[1], hour, minute);
}

/**
 * Salón row editor. Writes to the database only — nothing is sent to Clover.
 * Fields absent from `data` are left untouched (the `!== undefined` guards),
 * so a partial payload never blanks a stored value.
 *
 * Sending qtyFront or qtyBodega records a new count: it stores the counted
 * numbers with the count time (`countedAt`, New York 'YYYY-MM-DDTHH:mm',
 * default now) and what Toast had already sold that business day before it,
 * so live stock subtracts only the sales after the count. If Toast cannot be
 * read for that, nothing is saved.
 */
export async function updateSalonStock(
    ingredientId: string,
    data: {
        name?: string;
        qtyFront?: number;
        qtyBodega?: number;
        parFront?: number;
        salePrice?: number;
        salonGroup?: string;
        autoManage?: boolean;
        countedAt?: string;
    }
): Promise<{ success: boolean; error?: string; code?: 'COUNT_TIME' | 'COUNT_TOAST' }> {
    const negatives: [string, number | undefined][] = [
        ['Front', data.qtyFront],
        ['Bodega', data.qtyBodega],
        ['Par', data.parFront]
    ];
    for (const [label, value] of negatives) {
        if (value !== undefined && value < 0) {
            return { success: false, error: `El valor de ${label} no puede ser negativo.` };
        }
    }

    // A new count: when it was taken, and what Toast had sold that day before it.
    let count: { countedAt: Date; countBaseQty: number } | null = null;
    let before: { qtyFront: number; qtyBodega: number } | null = null;
    if (data.qtyFront !== undefined || data.qtyBodega !== undefined) {
        const countedAt = data.countedAt ? parseNyLocal(data.countedAt) : new Date();
        if (!countedAt || countedAt.getTime() > Date.now() + 60_000) {
            return { success: false, code: 'COUNT_TIME', error: 'La hora del conteo no es válida o está en el futuro.' };
        }
        try {
            const existing = await prisma.salonStock.findUnique({ where: { ingredientId }, select: { cloverItemId: true, qtyFront: true, qtyBodega: true } });
            before = existing ? { qtyFront: existing.qtyFront, qtyBodega: existing.qtyBodega } : null;
            count = { countedAt, countBaseQty: await countBaseQtyFor(ingredientId, existing?.cloverItemId ?? null, countedAt) };
        } catch (e) {
            console.error('Salón count base failed:', e instanceof Error ? e.message : e);
            return { success: false, code: 'COUNT_TOAST', error: 'No se pudo leer Toast para el día del conteo. No se guardó nada.' };
        }
    }

    try {
        if (data.name !== undefined) {
            await prisma.ingredient.update({
                where: { id: ingredientId },
                data: { name: data.name }
            });
        }

        const touchesStock =
            data.qtyFront !== undefined ||
            data.qtyBodega !== undefined ||
            data.parFront !== undefined ||
            data.salePrice !== undefined ||
            data.salonGroup !== undefined ||
            data.autoManage !== undefined;

        if (touchesStock) {
            // Upsert rather than update: an ingredient can be flagged for the
            // salón without a stock row yet, and editing it should create one
            // instead of failing.
            await prisma.salonStock.upsert({
                where: { ingredientId },
                create: {
                    ingredientId,
                    qtyFront: data.qtyFront ?? 0,
                    qtyBodega: data.qtyBodega ?? 0,
                    parFront: data.parFront ?? 0,
                    salePrice: data.salePrice ?? 0,
                    ...(data.salonGroup !== undefined ? { salonGroup: data.salonGroup } : {}),
                    ...(data.autoManage !== undefined ? { autoManage: data.autoManage } : {}),
                    ...(count ?? {})
                },
                update: {
                    qtyFront: data.qtyFront !== undefined ? data.qtyFront : undefined,
                    qtyBodega: data.qtyBodega !== undefined ? data.qtyBodega : undefined,
                    parFront: data.parFront !== undefined ? data.parFront : undefined,
                    salePrice: data.salePrice !== undefined ? data.salePrice : undefined,
                    salonGroup: data.salonGroup !== undefined ? data.salonGroup : undefined,
                    autoManage: data.autoManage !== undefined ? data.autoManage : undefined,
                    ...(count ?? {})
                }
            });
            if (count) {
                // Keep the date of this count: countedAt itself moves every night.
                const saved = await prisma.salonStock.findUnique({ where: { ingredientId }, select: { qtyFront: true, qtyBodega: true } });
                if (saved) {
                    await prisma.$transaction(tx => logSalonCount(tx, {
                        ingredientId, at: count!.countedAt,
                        frontBefore: before?.qtyFront ?? 0, bodegaBefore: before?.qtyBodega ?? 0,
                        front: saved.qtyFront, bodega: saved.qtyBodega
                    }));
                }
            }
        }

        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true };
    } catch (e: any) {
        console.error('Failed to update salon stock:', e);
        if (e?.code === 'P2002' && JSON.stringify(e?.meta?.target ?? '').includes('name')) {
            return { success: false, error: 'Ya existe un ingrediente con ese nombre.' };
        }
        return { success: false, error: 'Error al guardar los cambios.' };
    }
}

/**
 * Show or hide one Clover employee in the salón staff pickers. Keyed on
 * cloverId so the row survives a name change in Clover; the name is stored
 * alongside only so the admin list reads sensibly.
 */
export async function setStaffVisibility(
    cloverId: string,
    name: string,
    isVisible: boolean
): Promise<{ success: boolean; error?: string }> {
    if (!cloverId) {
        return { success: false, error: 'Falta el identificador del empleado.' };
    }

    try {
        await prisma.salonStaffVisibility.upsert({
            where: { cloverId },
            create: { cloverId, name, isVisible },
            update: { name, isVisible }
        });

        revalidatePath('/[locale]/closing-lists', 'page');
        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true };
    } catch (e) {
        console.error('Failed to set staff visibility:', e);
        return { success: false, error: 'No se pudo guardar la visibilidad del personal.' };
    }
}

/**
 * The managed list of salón groups. On first use the table is seeded from the
 * salonGroup values already stored on SalonStock, so groups created before this
 * list existed are not lost.
 */
export async function getSalonGroups() {
    const existing = await prisma.salonGroup.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }]
    });
    if (existing.length > 0) return existing;

    const used = await prisma.salonStock.findMany({
        select: { salonGroup: true },
        distinct: ['salonGroup']
    });
    const names = used
        .map(u => u.salonGroup?.trim())
        .filter((n): n is string => !!n);

    if (names.length === 0) return existing;

    // skipDuplicates keeps a concurrent first call from failing on the unique
    // name index rather than seeding twice.
    await prisma.salonGroup.createMany({
        data: names.map((name, i) => ({ name, sortOrder: i })),
        skipDuplicates: true
    });

    return prisma.salonGroup.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }]
    });
}

const isDuplicateGroupName = (e: any) => e?.code === 'P2002';

export async function createSalonGroup(name: string): Promise<{ success: boolean; error?: string }> {
    const trimmed = name.trim();
    if (!trimmed) {
        return { success: false, error: 'El nombre del grupo no puede estar vacío.' };
    }

    try {
        await prisma.salonGroup.create({ data: { name: trimmed } });
        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true };
    } catch (e: any) {
        if (isDuplicateGroupName(e)) {
            return { success: false, error: 'Ya existe un grupo con ese nombre.' };
        }
        console.error('Failed to create salon group:', e);
        return { success: false, error: 'Error al crear el grupo.' };
    }
}

export async function renameSalonGroup(id: string, name: string): Promise<{ success: boolean; error?: string }> {
    const trimmed = name.trim();
    if (!trimmed) {
        return { success: false, error: 'El nombre del grupo no puede estar vacío.' };
    }

    try {
        const group = await prisma.salonGroup.findUnique({ where: { id } });
        if (!group) return { success: false, error: 'No se encontró el grupo.' };
        if (group.name === trimmed) return { success: true };

        // Rename and re-point the items in one transaction: an item must never
        // be left pointing at a group name that no longer exists.
        await prisma.$transaction([
            prisma.salonGroup.update({ where: { id }, data: { name: trimmed } }),
            prisma.salonStock.updateMany({
                where: { salonGroup: group.name },
                data: { salonGroup: trimmed }
            })
        ]);

        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true };
    } catch (e: any) {
        if (isDuplicateGroupName(e)) {
            return { success: false, error: 'Ya existe un grupo con ese nombre.' };
        }
        console.error('Failed to rename salon group:', e);
        return { success: false, error: 'Error al renombrar el grupo.' };
    }
}

export async function deleteSalonGroup(id: string): Promise<{ success: boolean; error?: string }> {
    try {
        const group = await prisma.salonGroup.findUnique({ where: { id } });
        if (!group) return { success: false, error: 'No se encontró el grupo.' };

        const inUse = await prisma.salonStock.count({ where: { salonGroup: group.name } });
        if (inUse > 0) {
            return {
                success: false,
                error: `No se puede borrar: ${inUse} producto${inUse === 1 ? '' : 's'} usa${inUse === 1 ? '' : 'n'} este grupo.`
            };
        }

        await prisma.salonGroup.delete({ where: { id } });
        revalidatePath('/[locale]/inventory-salon', 'page');
        return { success: true };
    } catch (e) {
        console.error('Failed to delete salon group:', e);
        return { success: false, error: 'Error al borrar el grupo.' };
    }
}

/**
 * Move stock from the bodega to the front of house.
 *
 * Clover is updated BEFORE the database: the push is verified against Clover's
 * read-back, and only a confirmed match commits the local move. A failed or
 * mismatched push leaves the database completely untouched, so the app never
 * claims a transfer Clover did not accept.
 */
export async function restockSalonItem(
    ingredientId: string,
    quantity: number,
    employeeId: string | null,
    employeeName: string | null
): Promise<{ success: boolean; error: string | null }> {
    if (!Number.isInteger(quantity) || quantity <= 0) {
        return { success: false, error: 'La cantidad debe ser un número entero positivo.' };
    }

    let stock;
    try {
        stock = await prisma.salonStock.findUnique({ where: { ingredientId } });
    } catch (e) {
        return {
            success: false,
            error: `No se pudo leer el stock del salón: ${e instanceof Error ? e.message : String(e)}`
        };
    }

    if (!stock) {
        return { success: false, error: 'Este producto no tiene fila de stock del salón.' };
    }
    if (quantity > stock.qtyBodega) {
        return {
            success: false,
            error: `No hay suficiente en Bodega: se pidieron ${quantity} y hay ${stock.qtyBodega} disponibles.`
        };
    }

    const qtyFrontAfter = stock.qtyFront + quantity;
    const qtyBodegaAfter = stock.qtyBodega - quantity;

    // Clover first. Nothing is written locally unless this confirms.
    const push = await pushSalonItemToClover(ingredientId, qtyFrontAfter);
    if (!push.success) {
        return {
            success: false,
            error: push.error ?? 'Clover no confirmó el cambio; no se guardó nada.'
        };
    }

    try {
        await prisma.$transaction([
            prisma.salonStock.update({
                where: { ingredientId },
                data: { qtyFront: qtyFrontAfter, qtyBodega: qtyBodegaAfter }
            }),
            prisma.salonRestock.create({
                data: {
                    ingredientId,
                    quantity,
                    qtyFrontBefore: stock.qtyFront,
                    qtyFrontAfter,
                    qtyBodegaBefore: stock.qtyBodega,
                    qtyBodegaAfter,
                    employeeId,
                    employeeName
                }
            })
        ]);
    } catch (e) {
        return {
            success: false,
            error: `Clover se actualizó, pero falló el guardado local: ${e instanceof Error ? e.message : String(e)}`
        };
    }

    revalidatePath('/[locale]/inventory-salon', 'page');
    return { success: true, error: null };
}

/**
 * Admin "Inventario" box view: every active RAW with its stock, newest
 * purchase, and its active PROCESSED children (via parentId). Raws with
 * children sort first, then by name. Ingredient has no minimum field; the
 * page applies its existing fixed status rule.
 */
export async function getInventarioOverview() {
    try {
        const raws = await prisma.ingredient.findMany({
            where: { type: 'RAW', isActive: true },
            select: {
                id: true, name: true, nameEs: true, metric: true,
                isPacked: true, unitsPerPack: true, packUnit: true,
                category: { select: { name: true, nameEs: true } },
                provider: { select: { name: true } },
                inventory: { select: { frozenQty: true, thawingQty: true } },
                trackMode: true, spareOpenedAt: true, cleaningMode: true,
                // Only used to derive a yes/no signal below; quantities never leave the server here.
                storageStocks: { where: { qty: { gt: 0 } }, select: { location: true } },
                purchaseLines: {
                    orderBy: { createdAt: 'desc' },
                    take: 1,
                    select: { qty: true, unit: true, totalWeightLb: true, receipt: { select: { purchasedAt: true } } },
                },
                prepItems: {
                    where: { type: 'PROCESSED', isActive: true },
                    select: {
                        id: true, name: true, nameEs: true, metric: true, portionWeightG: true, trackFreezerStatus: true,
                        inventory: { select: { frozenQty: true, thawingQty: true } },
                    },
                    orderBy: { name: 'asc' },
                },
            },
        });

        // Hoja de limpieza: the latest session per raw, admin only (the kitchen never sees yields here).
        type LastCleaning = { createdAt: string; cookNames: string | null; rawUnits: number | null; rawWeightLb: number; wasteWeightLb: number; yieldPct: number; unaccountedLb: number; flag: string; outputs: { name: string; nameEs: string | null; qty: number; isWaste: boolean }[] };
        const lastCleaningByRaw = new Map<string, LastCleaning>();
        const cleaningIds = raws.filter(r => r.cleaningMode).map(r => r.id);
        if (cleaningIds.length > 0 && (await isAdminSession())) {
            const sessions = await prisma.cleaningSession.findMany({
                where: { rawIngredientId: { in: cleaningIds }, rawWeightLb: { gt: 0 } }, // bolas, not portions made from leftovers
                orderBy: { createdAt: 'desc' },
                distinct: ['rawIngredientId'],
                include: { outputs: { include: { ingredient: { select: { name: true, nameEs: true } } } } },
            });
            for (const s of sessions) {
                lastCleaningByRaw.set(s.rawIngredientId, {
                    createdAt: s.createdAt.toISOString(), cookNames: s.cookNames, rawUnits: s.rawUnits, rawWeightLb: s.rawWeightLb, wasteWeightLb: s.wasteWeightLb,
                    yieldPct: s.yieldPct, flag: s.flag,
                    // Best case (portions at their heaviest accepted weight) — what the flag is based on.
                    unaccountedLb: (s.rawWeightLb + s.carryInLb - s.carryOutLb) - s.wasteWeightLb - (s.producedMaxLb ?? s.producedWeightLb),
                    outputs: s.outputs.filter(o => o.isWaste || o.qty > 0).map(o => ({ name: o.ingredient.name, nameEs: o.ingredient.nameEs, qty: o.qty, isWaste: o.isWaste })),
                });
            }
        }

        const items = await Promise.all(raws.map(async r => {
            const last = r.purchaseLines[0];
            const lastPurchase = last
                ? { purchasedAt: last.receipt.purchasedAt, qty: last.qty, unit: last.unit, totalWeightLb: last.totalWeightLb }
                : null;
            // Only needed for the "≈ 3 bolas" sub-line: last bought in a unit other than the metric.
            let avgLbPerUnit: number | null = null;
            if (lastPurchase && lastPurchase.unit.trim().toLowerCase() !== r.metric.trim().toLowerCase()) {
                const w = await getRecentPurchaseWeights(r.id);
                avgLbPerUnit = w.success ? w.avgLbPerUnit ?? null : null;
            }
            const { purchaseLines, prepItems, storageStocks, ...rest } = r;
            // Where a spare exists, if anywhere. Basement wins over home: the cook can go get it.
            const spare: 'BASEMENT' | 'HOME' | 'NONE' = storageStocks.some(s => s.location === 'BASEMENT_KITCHEN')
                ? 'BASEMENT' : storageStocks.some(s => s.location === 'HOME') ? 'HOME' : 'NONE';
            // Hoja de limpieza with registered balls: whole balls left + loose meat (kitchen-visible, no costs).
            let balls: { count: number; wholeLb: number; looseLb: number; numbers: number[] } | null = null;
            if (r.cleaningMode) {
                const s = await getPieceSummary(r.id, r.metric, (r.inventory?.frozenQty ?? 0) + (r.inventory?.thawingQty ?? 0));
                const everRegistered = s.pieces.length > 0 || (await prisma.rawPiece.count({ where: { ingredientId: r.id } })) > 0;
                if (everRegistered) balls = { count: s.pieces.length, wholeLb: s.wholeLb, looseLb: s.looseLb, numbers: s.pieces.map(p => p.number) };
            }
            return { ...rest, lastPurchase, avgLbPerUnit, spare, children: prepItems, lastCleaning: lastCleaningByRaw.get(r.id) ?? null, balls };
        }));

        items.sort((a, b) =>
            (a.children.length > 0 ? 0 : 1) - (b.children.length > 0 ? 0 : 1) || a.name.localeCompare(b.name));
        return { success: true, data: items };
    } catch (e: any) {
        console.error('Error loading inventario overview:', e);
        return { success: false, error: e.message, data: [] };
    }
}

export async function getProviders() {
    return prisma.provider.findMany({
        include: {
            _count: {
                select: { ingredients: true }
            }
        }
    });
}

export async function getCategories(type?: 'INGREDIENT' | 'TASK' | 'RECIPE') {
    return prisma.category.findMany({
        where: type ? { type } : undefined,
        include: {
            _count: {
                select: { ingredients: true }
            }
        }
    });
}

export async function addIngredient(data: any) {
    try {
        let categoryNameEs = data.categoryNameEs || null;
        if (data.autoTranslate && data.categoryName && !categoryNameEs) {
            categoryNameEs = await translateToSpanish(data.categoryName);
        }

        let nameEs = data.nameEs || null;
        if (data.autoTranslate && data.name && !nameEs) {
            nameEs = await translateToSpanish(data.name);
        }

        // Find or create category by name first, so we don't break if the user just typed it
        let category = await prisma.category.findFirst({
            where: { name: data.categoryName }
        });

        if (!category) {
            category = await prisma.category.create({
                data: {
                    name: data.categoryName,
                    nameEs: categoryNameEs,
                    autoTranslate: data.autoTranslate,
                    department: 'FOOD' // Default
                }
            });
        }

        let providerId = null;
        if (data.providerName) {
            let provider = await prisma.provider.findFirst({
                where: { name: data.providerName }
            });
            if (!provider) {
                provider = await prisma.provider.create({ data: { name: data.providerName } });
            }
            providerId = provider.id;
        }

        const ingredient = await prisma.ingredient.create({
            data: {
                name: data.name,
                nameEs: nameEs,
                autoTranslate: data.autoTranslate,
                type: data.type,
                categoryId: category.id,
                metric: data.metric || 'units',
                providerId: providerId,
                portionWeightG: data.portionSize !== null && data.portionSize !== undefined ? parseFloat(data.portionSize) : 1000,
                portionMinG: data.portionMinG > 0 ? Number(data.portionMinG) : null,
                portionMaxG: data.portionMaxG > 0 ? Number(data.portionMaxG) : null,
                yieldPercent: data.yieldPercent !== undefined ? data.yieldPercent : 100,
                trackFreezerStatus: data.trackFreezerStatus !== undefined ? data.trackFreezerStatus : false,
                allowNegativeStock: data.allowNegativeStock !== undefined ? data.allowNegativeStock : false,
                trackMode: data.trackMode === 'SPARE' ? 'SPARE' : 'COUNT',
                cleaningMode: data.cleaningMode === true,
                isSalonItem: data.isSalonItem !== undefined ? data.isSalonItem : false,
                showInKitchen: data.showInKitchen !== undefined ? data.showInKitchen : true,
                isPacked: data.isPacked !== undefined ? data.isPacked : false,
                unitsPerPack: data.unitsPerPack !== undefined ? parseFloat(data.unitsPerPack) : 1.0,
                packUnit: data.packUnit || 'Units',
                unitSize: Number(data.unitSize) > 0 ? Number(data.unitSize) : null,
                unitSizeUnit: Number(data.unitSize) > 0 ? (data.unitSizeUnit || null) : null,
                packsInBox: data.packsInBox !== undefined ? data.packsInBox : undefined,
                totalBoxPrice: data.totalBoxPrice !== undefined ? data.totalBoxPrice : undefined,
                currentPrice: data.currentPrice || 0,
                parentId: data.parentId || null,
                cloverId: data.cloverId || null,
                mappingMultiplier: data.mappingMultiplier !== undefined ? parseFloat(data.mappingMultiplier) : 1.0,
                inventory: {
                    create: {
                        frozenQty: data.initialQty || 0,
                        thawingQty: data.unfrozenQuantity !== undefined ? parseFloat(data.unfrozenQuantity) : 0
                    }
                }
            }
        });

        if (data.components) {
            await prisma.prepRecipeIngredient.createMany({
                data: data.components.map((c: any) => ({
                    prepRecipeId: ingredient.id,
                    ingredientId: c.ingredientId,
                    quantity: parseFloat(c.quantity) || 0,
                    unit: c.unit || null,
                    groupName: c.groupName || null
                }))
            });
        }

        revalidatePath('/[locale]/inventory', 'page');
        revalidatePath('/[locale]/prep-schedule', 'page');
        revalidatePath('/[locale]/compras', 'page');
        return { success: true, ingredient };
    } catch (e: any) {
        console.error('Failed to add ingredient:', e);
        if (e?.code === 'P2002') {
            try {
                const existing = await prisma.ingredient.findUnique({
                    where: { name: data.name },
                    select: { isActive: true }
                });
                if (existing && existing.isActive === false) {
                    return { success: false, error: 'Ya existe un ingrediente deshabilitado con este nombre. Reactívalo desde Inventario.' };
                }
            } catch { /* fall through to generic error */ }
        }
        return { success: false, error: 'Database Error' };
    }
}

export async function editIngredient(id: string, data: any) {
    try {
        let categoryNameEs = data.categoryNameEs || null;
        if (data.autoTranslate && data.categoryName && !categoryNameEs) {
            categoryNameEs = await translateToSpanish(data.categoryName);
        }

        let nameEs = data.nameEs || null;
        if (data.autoTranslate && data.name && !nameEs) {
            nameEs = await translateToSpanish(data.name);
        }

        let category = await prisma.category.findFirst({
            where: { name: data.categoryName }
        });

        if (!category) {
            category = await prisma.category.create({
                data: {
                    name: data.categoryName,
                    nameEs: categoryNameEs,
                    autoTranslate: data.autoTranslate,
                    department: 'FOOD'
                }
            });
        }

        let providerId = undefined;
        if (data.providerName !== undefined) {
            if (data.providerName) {
                let provider = await prisma.provider.findFirst({
                    where: { name: data.providerName }
                });
                if (!provider) {
                    provider = await prisma.provider.create({ data: { name: data.providerName } });
                }
                providerId = provider.id;
            } else {
                providerId = null;
            }
        }

        const existing = await prisma.ingredient.findUnique({ where: { id }, select: { type: true } });

        const ingredient = await prisma.ingredient.update({
            where: { id },
            data: {
                name: data.name,
                nameEs: nameEs,
                autoTranslate: data.autoTranslate,
                type: existing?.type === 'PREP_RECIPE' ? 'PREP_RECIPE' : data.type,
                categoryId: category.id,
                metric: data.metric || 'units',
                providerId: providerId !== undefined ? providerId : undefined,
                portionWeightG: data.portionSize !== null && data.portionSize !== undefined ? parseFloat(data.portionSize) : undefined,
                // Only the edit modal sends the range; other callers leave it as is.
                portionMinG: 'portionMinG' in data ? (data.portionMinG > 0 ? Number(data.portionMinG) : null) : undefined,
                portionMaxG: 'portionMaxG' in data ? (data.portionMaxG > 0 ? Number(data.portionMaxG) : null) : undefined,
                yieldPercent: data.yieldPercent !== undefined ? data.yieldPercent : 100,
                trackFreezerStatus: data.trackFreezerStatus !== undefined ? data.trackFreezerStatus : undefined,
                allowNegativeStock: data.allowNegativeStock !== undefined ? data.allowNegativeStock : undefined,
                trackMode: data.trackMode === 'SPARE' || data.trackMode === 'COUNT' ? data.trackMode : undefined,
                cleaningMode: typeof data.cleaningMode === 'boolean' ? data.cleaningMode : undefined,
                isSalonItem: data.isSalonItem !== undefined ? data.isSalonItem : undefined,
                showInKitchen: data.showInKitchen !== undefined ? data.showInKitchen : undefined,
                isPacked: data.isPacked !== undefined ? data.isPacked : undefined,
                unitsPerPack: data.unitsPerPack !== undefined ? parseFloat(data.unitsPerPack) : undefined,
                packUnit: data.packUnit !== undefined ? data.packUnit : undefined,
                unitSize: data.unitSize !== undefined ? (Number(data.unitSize) > 0 ? Number(data.unitSize) : null) : undefined,
                unitSizeUnit: data.unitSize !== undefined ? (Number(data.unitSize) > 0 ? (data.unitSizeUnit || null) : null) : undefined,
                packsInBox: data.packsInBox !== undefined ? data.packsInBox : undefined,
                totalBoxPrice: data.totalBoxPrice !== undefined ? data.totalBoxPrice : undefined,
                currentPrice: data.currentPrice !== undefined ? data.currentPrice : undefined,
                parentId: data.parentId !== undefined ? data.parentId : undefined,
                cloverId: data.cloverId !== undefined ? (data.cloverId || null) : undefined,
                mappingMultiplier: data.mappingMultiplier !== undefined ? parseFloat(data.mappingMultiplier) : undefined,
                activeMarketItemId: data.activeMarketItemId !== undefined ? (data.activeMarketItemId || null) : undefined,
                isActive: data.isActive !== undefined ? data.isActive : undefined,
            }
        });

        const hasInitialQty = data.initialQty !== undefined && data.initialQty !== null && data.initialQty !== '';
        const hasUnfrozenQty = data.unfrozenQuantity !== undefined && data.unfrozenQuantity !== null && data.unfrozenQuantity !== '';

        if (hasInitialQty || hasUnfrozenQty) {
            const currentTotal = hasInitialQty ? parseFloat(data.initialQty) : undefined;
            const currentThawing = hasUnfrozenQty ? parseFloat(data.unfrozenQuantity) : undefined;

            const existingInv = await prisma.inventory.findUnique({ where: { ingredientId: id } });

            let finalTotal = currentTotal !== undefined ? currentTotal : (existingInv ? (existingInv.thawingQty + existingInv.frozenQty) : 0);
            let finalThawing = currentThawing !== undefined ? currentThawing : (existingInv ? existingInv.thawingQty : finalTotal);
            let finalFrozen = Math.max(0, finalTotal - finalThawing);

            await prisma.inventory.upsert({
                where: { ingredientId: id },
                create: { ingredientId: id, thawingQty: finalThawing, frozenQty: finalFrozen },
                update: { thawingQty: finalThawing, frozenQty: finalFrozen }
            });
        }

        // Set the active market item price directly onto current price
        if (data.activeMarketItemId) {
            const vm = await prisma.vendorMarketItem.findUnique({ where: { id: data.activeMarketItemId } });
            if (vm) {
                await prisma.ingredient.update({
                    where: { id },
                    data: {
                        currentPrice: vm.currentPackPrice / vm.packSize
                    }
                })
            }
        }

        if (data.components) {
            await prisma.prepRecipeIngredient.deleteMany({ where: { prepRecipeId: id } });
            await prisma.prepRecipeIngredient.createMany({
                data: data.components.map((c: any) => ({
                    prepRecipeId: id,
                    ingredientId: c.ingredientId,
                    quantity: parseFloat(c.quantity) || 0,
                    unit: c.unit || null,
                    groupName: c.groupName || null
                }))
            });
        }

        revalidatePath('/[locale]/inventory', 'page');
        revalidatePath('/[locale]/prep-schedule', 'page');
        return { success: true, ingredient };
    } catch (e) {
        console.error('Failed to edit ingredient:', e);
        return { success: false, error: 'Database Error' };
    }
}

export async function savePrepRecipe(id: string | null, data: any) {
    try {
        let categoryNameEs = data.categoryNameEs || null;
        if (data.autoTranslate && data.categoryName && !categoryNameEs) {
            categoryNameEs = await translateToSpanish(data.categoryName);
        }

        let nameEs = data.nameEs || null;
        if (data.autoTranslate && data.name && !nameEs) {
            nameEs = await translateToSpanish(data.name);
        }

        let category = await prisma.category.findFirst({
            where: { name: data.categoryName }
        });

        if (!category) {
            category = await prisma.category.create({
                data: {
                    name: data.categoryName,
                    nameEs: categoryNameEs,
                    department: 'FOOD'
                }
            });
        }

        const existing = id ? await prisma.ingredient.findUnique({ where: { id } }) : null;

        const ingredientData = {
            name: data.name,
            nameEs: nameEs,
            type: 'PREP_RECIPE',
            categoryId: category.id,
            metric: data.metric || 'L',
            portionWeightG: data.batchSize || 1, // Store batch size in portionWeightG!
            yieldPercent: existing ? existing.yieldPercent : 100, // Preserve Waste %, defaults to 100% (0% waste)
            currentPrice: data.currentPrice || 0,
            ...(data.digitalRecipeId !== undefined ? { digitalRecipeId: data.digitalRecipeId } : {}),
            ...(data.unitSize !== undefined ? {
                unitSize: Number(data.unitSize) > 0 ? Number(data.unitSize) : null,
                unitSizeUnit: Number(data.unitSize) > 0 ? (data.unitSizeUnit || null) : null,
            } : {}),
        };

        if (id) {
            const updated = await prisma.ingredient.update({
                where: { id },
                data: ingredientData
            });
            // Update composedOf
            await prisma.prepRecipeIngredient.deleteMany({ where: { prepRecipeId: id } });
            if (data.components && data.components.length > 0) {
                await prisma.prepRecipeIngredient.createMany({
                    data: data.components.map((c: any) => ({
                        prepRecipeId: id,
                        ingredientId: c.ingredientId,
                        quantity: parseFloat(c.quantity) || 0,
                        unit: c.unit || null,
                        groupName: c.groupName || null
                    }))
                });
            }

            // Sync inherited properties to linked Processed Foods
            await prisma.ingredient.updateMany({
                where: { parentId: id, type: 'PROCESSED' },
                data: {
                    metric: ingredientData.metric,
                    currentPrice: ingredientData.currentPrice,
                }
            });

            return { success: true, ingredient: updated };
        } else {
            const ingredient = await prisma.ingredient.create({
                data: {
                    ...ingredientData,
                    inventory: {
                        create: { frozenQty: 0, thawingQty: 0 }
                    }
                }
            });
            if (data.components && data.components.length > 0) {
                await prisma.prepRecipeIngredient.createMany({
                    data: data.components.map((c: any) => ({
                        prepRecipeId: ingredient.id,
                        ingredientId: c.ingredientId,
                        quantity: parseFloat(c.quantity) || 0,
                        unit: c.unit || null,
                        groupName: c.groupName || null
                    }))
                });
            }

            // Sync inherited properties to linked Processed Foods
            await prisma.ingredient.updateMany({
                where: { parentId: ingredient.id, type: 'PROCESSED' },
                data: {
                    metric: ingredientData.metric,
                    currentPrice: ingredientData.currentPrice,
                }
            });

            return { success: true, ingredient };
        }
    } catch (e) {
        console.error('Failed to save prep recipe:', e);
        return { success: false, error: 'Database Error' };
    }
}

export async function bulkAddIngredients(ingredients: any[]) {
    try {
        let addedCount = 0;
        for (const data of ingredients) {
            try {
                // Simplified lookup or create category
                let category = await prisma.category.findFirst({
                    where: { name: data.categoryName }
                });
                if (!category) {
                    category = await prisma.category.create({
                        data: { name: data.categoryName || 'Uncategorized', department: 'FOOD' }
                    });
                }

                // Simplified lookup or create provider
                let providerId = null;
                if (data.providerName) {
                    let provider = await prisma.provider.findFirst({
                        where: { name: data.providerName }
                    });
                    if (!provider) {
                        provider = await prisma.provider.create({ data: { name: data.providerName } });
                    }
                    providerId = provider.id;
                }

                await prisma.ingredient.create({
                    data: {
                        name: data.name,
                        nameEs: data.nameEs || null,
                        type: data.type || 'RAW',
                        categoryId: category.id,
                        metric: data.metric || 'units',
                        providerId: providerId,
                        portionWeightG: 1000,
                        yieldPercent: data.yieldPercent !== undefined ? data.yieldPercent : 100,
                        allowNegativeStock: false,
                        inventory: {
                            create: {
                                frozenQty: data.initialQty || 0,
                                thawingQty: 0
                            }
                        }
                    }
                });
                addedCount++;
            } catch (err) {
                console.error('Failed to import specific ingredient row:', data.name, err);
            }
        }
        return { success: true, count: addedCount };
    } catch (error) {
        console.error('Failed bulk import:', error);
        return { success: false, error: 'Failed bulk import' };
    }
}

export async function addCategory(name: string, department: string = 'FOOD', nameEs?: string, type: 'INGREDIENT' | 'TASK' = 'INGREDIENT') {
    try {
        const category = await prisma.category.create({
            data: { name, department, nameEs: nameEs || null, type }
        });
        return { success: true, category };
    } catch (error) {
        console.error('Failed to create category:', error);
        return { success: false, error: 'Failed to create category' };
    }
}

export async function editCategory(id: string, name: string, nameEs?: string) {
    try {
        const category = await prisma.category.update({
            where: { id },
            data: { name, nameEs: nameEs || null }
        });
        revalidatePath('/[locale]/inventory', 'page');
        revalidatePath('/[locale]/compras', 'page');
        return { success: true, category };
    } catch (error) {
        console.error('Failed to edit category:', error);
        return { success: false, error: 'Failed to edit category' };
    }
}

export async function deleteCategory(id: string) {
    try {
        const count = await prisma.ingredient.count({ where: { categoryId: id } });
        if (count > 0) {
            return { success: false, error: 'Cannot delete a category that contains ingredients.' };
        }
        await prisma.category.delete({
            where: { id }
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to delete category:', error);
        return { success: false, error: 'Failed to delete category' };
    }
}

export async function addProvider(name: string) {
    try {
        const provider = await prisma.provider.create({
            data: { name }
        });
        return { success: true, provider };
    } catch (error) {
        console.error('Failed to create provider:', error);
        return { success: false, error: 'Failed to create provider' };
    }
}

export async function editProvider(id: string, name: string) {
    try {
        const provider = await prisma.provider.update({
            where: { id },
            data: { name }
        });
        return { success: true, provider };
    } catch (error) {
        console.error('Failed to edit provider:', error);
        return { success: false, error: 'Failed to edit provider' };
    }
}

export async function deleteProvider(id: string) {
    try {
        const count = await prisma.ingredient.count({ where: { providerId: id } });
        if (count > 0) {
            return { success: false, error: 'Cannot delete a provider linked to ingredients.' };
        }
        await prisma.provider.delete({
            where: { id }
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to delete provider:', error);
        return { success: false, error: 'Failed to delete provider' };
    }
}

export async function deleteIngredient(id: string) {
    try {
        // First delete dependent inventory record if it exists
        await prisma.inventory.deleteMany({
            where: { ingredientId: id }
        });

        await prisma.ingredient.delete({
            where: { id }
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to delete ingredient:', error);
        return { success: false, error: 'Failed to delete ingredient' };
    }
}

export async function depleteInventoryForMenuItem(menuItemId: string, qtySold: number) {
    try {
        const menuItem = await prisma.menuItem.findUnique({
            where: { id: menuItemId },
            include: {
                recipeIngredients: {
                    include: { ingredient: { include: { inventory: true } } }
                }
            }
        });

        if (!menuItem) return { success: false, error: 'Menu item not found' };

        for (const recipeIng of menuItem.recipeIngredients) {
            const dbIng = recipeIng.ingredient;
            if (!dbIng.inventory) continue;

            const baseUnit = dbIng.metric || 'Units';
            const recipeUnit = recipeIng.unit || 'Units';
            const stockQty = recipeQtyToStockQty(recipeIng.quantity, recipeUnit, dbIng);
            if (stockQty == null) {
                console.error(`Cannot convert recipe unit ${recipeUnit} to inventory unit ${baseUnit}`);
                continue; // Skip or handle error
            }
            const qtyToDeduct = stockQty * qtySold;

            const currentUnfrozen = dbIng.unfrozenQuantity || 0;
            let deductedUnfrozen = 0;
            let deductedTotal = 0;

            if (currentUnfrozen >= qtyToDeduct) {
                deductedUnfrozen = qtyToDeduct;
            } else {
                deductedUnfrozen = currentUnfrozen;
                deductedTotal = qtyToDeduct - currentUnfrozen;
            }

            if (deductedUnfrozen > 0) {
                await prisma.ingredient.update({
                    where: { id: dbIng.id },
                    data: { unfrozenQuantity: Math.max(0, currentUnfrozen - deductedUnfrozen) }
                });
            }

            // Decrement Total Stock ALWAYS
            await prisma.inventory.update({
                where: { ingredientId: dbIng.id },
                data: { frozenQty: { decrement: qtyToDeduct } }
            });

            await prisma.inventoryTransaction.create({
                data: {
                    ingredientId: dbIng.id,
                    type: 'SALES_DEDUCT',
                    qty: qtyToDeduct,
                    note: `Sold ${qtySold} x ${menuItem.name} (FIFO -> Descongelado: -${deductedUnfrozen}, Congelado: -${deductedTotal})`
                }
            });
        }
        return { success: true };
    } catch (error) {
        console.error('Failed to deplete inventory:', error);
        return { success: false, error: 'Failed to deplete inventory' };
    }
}

export async function logWaste(ingredientId: string, qty: number, note?: string) {
    try {
        await prisma.inventory.update({
            where: { ingredientId },
            data: { frozenQty: { decrement: qty } }
        });

        await prisma.inventoryTransaction.create({
            data: {
                ingredientId,
                type: 'WASTE',
                qty,
                note: note || 'Waste correction'
            }
        });
        revalidatePath('/[locale]/inventory', 'page');
        revalidatePath('/[locale]/prep-schedule', 'page');
        return { success: true };
    } catch (e) {
        console.error("Failed to log waste:", e);
        return { success: false, error: "Database error logging waste" };
    }
}

export async function logInventoryAdjustment(ingredientId: string, qtyChange: number, userId: string) {
    try {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        const userName = user?.name || 'Unknown User';

        await prisma.inventory.update({
            where: { ingredientId },
            data: { frozenQty: { increment: qtyChange } }
        });

        await prisma.inventoryTransaction.create({
            data: {
                ingredientId,
                type: qtyChange > 0 ? 'MANUAL_ADD' : 'MANUAL_DEDUCT',
                qty: Math.abs(qtyChange),
                note: `Manual adjustment by ${userName}`
            }
        });
        revalidatePath('/[locale]/inventory', 'page');
        revalidatePath('/[locale]/prep-schedule', 'page');
        return { success: true };
    } catch (e) {
        console.error("Failed to log inventory adjustment:", e);
        return { success: false, error: 'Database error logging adjustment' };
    }
}

export async function setIngredientActive(id: string, isActive: boolean) {
    try {
        await prisma.ingredient.update({
            where: { id },
            data: { isActive }
        });
        revalidatePath('/[locale]/inventory', 'page');
        return { success: true };
    } catch (e: any) {
        console.error('Failed to set ingredient active state:', e);
        return { success: false, error: e?.message || String(e) };
    }
}

export async function setUnfrozenQuantityAction(id: string, newQty: number) {
    try {
        const ingredient = await prisma.ingredient.findUnique({
            where: { id }
        });

        if (!ingredient) {
            return { success: false, error: 'Ingredient not found' };
        }

        const newUnfrozen = Math.max(0, newQty);

        await prisma.ingredient.update({
            where: { id },
            data: { unfrozenQuantity: newUnfrozen }
        });

        return { success: true, updatedValue: newUnfrozen };
    } catch (e) {
        console.error('Failed to set unfrozen quantity:', e);
        return { success: false, error: 'Failed to set unfrozen quantity' };
    }
}


