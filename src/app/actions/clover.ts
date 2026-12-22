'use server';

import prisma from '@/lib/prisma';
// Moved to lib so route handlers can use the same client: this file is
// 'use server', and anything it exports would become a callable action.
import { requireCloverEnv, cloverFetch } from '@/lib/clover';
import { revalidateMenuPaths } from '@/lib/menuRevalidate';

async function depleteInventory(ingredientId: string, quantity: number, note: string) {
    const inv = await prisma.inventory.findUnique({ where: { ingredientId: ingredientId } });
    if (!inv) return;

    let newThawing = inv.thawingQty;
    let newFrozen = inv.frozenQty;
    let remainingToDeduct = quantity;

    // 1. Calculate FIFO buckets from Descongelado first
    if (newThawing >= remainingToDeduct) {
        newThawing -= remainingToDeduct;
        remainingToDeduct = 0;
    } else {
        remainingToDeduct -= newThawing;
        newThawing = 0;
    }

    // 2. Any leftover deduction comes out of Congelado
    if (remainingToDeduct > 0) {
        newFrozen -= remainingToDeduct;
    }

    // 3. Perform DB deductions onto the strict Inventory tracker
    await prisma.inventory.update({
        where: { ingredientId: ingredientId },
        data: {
            thawingQty: newThawing,
            frozenQty: newFrozen
        }
    }).catch(() => null);

    const deductedUnfrozen = inv.thawingQty - newThawing;
    const deductedTotal = inv.frozenQty - newFrozen;

    // 3. Log comprehensive transaction
    const expandedNote = `${note} (FIFO -> Descongelado: -${deductedUnfrozen}, Congelado: -${deductedTotal})`;
    await prisma.inventoryTransaction.create({
        data: { ingredientId: ingredientId, type: 'SALES_DEDUCT_CLOVER', qty: quantity, note: expandedNote }
    }).catch(() => null);
}

/**
 * Fetch a linked Clover item's live details. Clover is the source of truth
 * for linked menu items: the app mirrors name, price and category from here.
 * Returns null (non-fatal) if Clover is unreachable.
 */
export async function fetchCloverItemDetails(cloverId: string): Promise<{
    name: string;
    price: number;          // dollars
    description: string;
    category: string | null;
} | null> {
    try {
        const item = await cloverFetch(`/items/${cloverId}?expand=categories`);
        return {
            name: item.name || '',
            price: (item.price || 0) / 100,
            description: item.description || '',
            category: item.categories?.elements?.[0]?.name || null
        };
    } catch (e) {
        console.error('fetchCloverItemDetails failed:', e);
        return null;
    }
}

/**
 * Update the description of a Clover item (managed from the app's menu modal).
 * Non-fatal: callers should not fail the DB save if Clover is unreachable.
 */
export async function updateCloverItemDescription(cloverId: string, description: string) {
    try {
        await cloverFetch(`/items/${cloverId}`, {
            method: 'POST',
            body: JSON.stringify({ description })
        });
        return { success: true };
    } catch (e) {
        console.error('updateCloverItemDescription failed:', e);
        return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
}

export async function fetchCloverMenuItems() {
    const CLOVER_MERCHANT_ID = requireCloverEnv('CLOVER_MERCHANT_ID');
    const CLOVER_TOKEN = requireCloverEnv('CLOVER_API_TOKEN');
    try {
        const url = `https://api.clover.com/v3/merchants/${CLOVER_MERCHANT_ID}/items?limit=1000`;
        const res = await fetch(url, {
            headers: { 'Authorization': `Bearer ${CLOVER_TOKEN}`, 'Content-Type': 'application/json' }
        });
        const data = await res.json();
        return data.elements?.map((el: any) => ({ id: el.id, name: el.name })) || [];
    } catch (e) {
        console.error(e);
        return [];
    }
}

/**
 * Read-only Clover item list for the Salón stock module. Unlike
 * fetchCloverMenuItems (which returns only id/name via a bare fetch), this goes
 * through cloverFetch so it inherits the 429 retry, and it preserves the fields
 * the Salón UI needs — notably stockCount, which stays null when Clover omits
 * it rather than being flattened to 0.
 *
 * Writes nothing to Clover and nothing to the database.
 */
export async function fetchCloverItemsForSalon(): Promise<{
    items: {
        id: string;
        name: string;
        price: number;            // raw integer cents, as Clover sends it
        stockCount: number | null; // null = Clover omitted the field
        autoManage: boolean;
        available: boolean;
        hidden: boolean;
        deleted: boolean;
        sku: string | null;
        categoryName: string | null;
    }[];
    alreadyLinked: string[];
    error: string | null;
}> {
    let error: string | null = null;

    // Which Clover ids are already claimed by an Ingredient row.
    let alreadyLinked: string[] = [];
    try {
        const linked = await prisma.ingredient.findMany({
            where: { cloverId: { not: null } },
            select: { cloverId: true }
        });
        alreadyLinked = linked.map(i => i.cloverId as string);
    } catch (e) {
        error = `No se pudieron leer los ingredientes vinculados: ${e instanceof Error ? e.message : String(e)}`;
    }

    let rawItems: any[] = [];
    try {
        const data = await cloverFetch('/items?limit=1000&expand=itemStock');
        rawItems = data.elements || [];
    } catch (e) {
        const msg = `No se pudieron obtener los artículos de Clover: ${e instanceof Error ? e.message : String(e)}`;
        return { items: [], alreadyLinked, error: error ? `${error} | ${msg}` : msg };
    }

    // itemId -> categoryName, same shape as syncCloverSales builds. A failure
    // here is reported rather than swallowed: items still come back, with
    // categoryName null across the board.
    const catMap = new Map<string, string>();
    try {
        const catData = await cloverFetch('/categories?expand=items&limit=1000');
        for (const c of catData.elements || []) {
            for (const i of c.items?.elements || []) {
                catMap.set(i.id, c.name);
            }
        }
    } catch (e) {
        const msg = `No se pudieron obtener las categorías de Clover: ${e instanceof Error ? e.message : String(e)}`;
        error = error ? `${error} | ${msg}` : msg;
    }

    const items = rawItems
        .filter((el: any) => el.deleted !== true)
        .map((el: any) => ({
            id: el.id,
            name: el.name || '',
            price: typeof el.price === 'number' ? el.price : 0,
            // The live count lives on the expanded itemStock relation; el.stockCount
            // on the bare item is always 0 and must not be read.
            stockCount: typeof el.itemStock?.stockCount === 'number' ? el.itemStock.stockCount : null,
            autoManage: el.autoManage === true,
            available: el.available === true,
            hidden: el.hidden === true,
            deleted: el.deleted === true,
            sku: el.sku || null,
            categoryName: catMap.get(el.id) ?? null
        }));

    return { items, alreadyLinked, error };
}

export async function fetchCloverModifiers() {
    const CLOVER_MERCHANT_ID = requireCloverEnv('CLOVER_MERCHANT_ID');
    const CLOVER_TOKEN = requireCloverEnv('CLOVER_API_TOKEN');
    try {
        const url = `https://api.clover.com/v3/merchants/${CLOVER_MERCHANT_ID}/modifier_groups?expand=modifiers&limit=1000`;
        const res = await fetch(url, {
            headers: { 'Authorization': `Bearer ${CLOVER_TOKEN}`, 'Content-Type': 'application/json' }
        });
        const data = await res.json();
        let allMods: any[] = [];
        data.elements?.forEach((group: any) => {
            group.modifiers?.elements?.forEach((mod: any) => {
                allMods.push({ id: mod.id, name: mod.name, group: group.name, price: mod.price || 0 });
            });
        });
        // also get standalone modifiers if any, but clover API separates them. Let's fallback to /modifiers endpoint
        const url2 = `https://api.clover.com/v3/merchants/${CLOVER_MERCHANT_ID}/modifiers?limit=1000`;
        const res2 = await fetch(url2, { headers: { 'Authorization': `Bearer ${CLOVER_TOKEN}`, 'Content-Type': 'application/json' } });
        const data2 = await res2.json();
        data2.elements?.forEach((mod: any) => {
            if (!allMods.find(m => m.id === mod.id)) {
                allMods.push({ id: mod.id, name: mod.name, group: 'Misc', price: mod.price || 0 });
            }
        });
        return allMods;
    } catch (e) {
        console.error(e);
        return [];
    }
}

export async function syncCloverSales() {
    const CLOVER_MERCHANT_ID = requireCloverEnv('CLOVER_MERCHANT_ID');
    const CLOVER_TOKEN = requireCloverEnv('CLOVER_API_TOKEN');
    try {
        // 1. Delete records older than 3 days (72 hours)
        const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
        await prisma.processedCloverLineItem.deleteMany({
            where: { createdTime: { lt: threeDaysAgo } }
        });

        // 2. Fetch mapped MenuItems and old mapped Ingredients (legacy support)
        const mappedMenuItems = await prisma.menuItem.findMany({
            where: { cloverId: { not: null } },
            include: { recipeIngredients: true, modifiers: { include: { ingredients: true } } }
        });
        const menuItemsByCloverId = new Map(mappedMenuItems.map(i => [i.cloverId, i]));

        // Check if there are ANY mapped ingredients directly (to not break old features)
        const mappedIngredients = await prisma.ingredient.findMany({
            where: { cloverId: { not: null } }
        });
        const ingredientsByCloverId = new Map(mappedIngredients.map(i => [i.cloverId, i]));

        // Fetch clover categories to map itemId -> categoryName
        const catMap = new Map();
        try {
            const url = `https://api.clover.com/v3/merchants/${CLOVER_MERCHANT_ID}/categories?expand=items&limit=1000`;
            const catRes = await fetch(url, { headers: { 'Authorization': `Bearer ${CLOVER_TOKEN}`, 'Content-Type': 'application/json' } });
            const catData = await catRes.json();
            if (catData.elements) {
                catData.elements.forEach((c: any) => {
                    if (c.items?.elements) {
                        c.items.elements.forEach((i: any) => catMap.set(i.id, c.name));
                    }
                });
            }
        } catch (e) { }

        // 3. Fetch Orders from last 3 days
        const limit = 100;
        let offset = 0;
        let hasMore = true;
        const cloverThreeDaysAgoMillis = threeDaysAgo.getTime();
        let newlyProcessedCount = 0;

        while (hasMore) {
            const url = `https://api.clover.com/v3/merchants/${CLOVER_MERCHANT_ID}/orders?expand=lineItems,lineItems.modifications&filter=createdTime>=${cloverThreeDaysAgoMillis}&limit=${limit}&offset=${offset}`;
            const res = await fetch(url, { headers: { 'Authorization': `Bearer ${CLOVER_TOKEN}`, 'Content-Type': 'application/json' } });
            if (!res.ok) break;

            const data = await res.json();
            const orders = data.elements || [];

            for (const order of orders) {
                if (!order.lineItems?.elements) continue;

                for (const li of order.lineItems.elements) {
                    if (!li.id || !li.item?.id) continue;
                    const orderDate = order.createdTime ? new Date(order.createdTime) : new Date();

                    // Check uniqueness
                    const exists = await prisma.processedCloverLineItem.findUnique({
                        where: { cloverLineItemId: li.id }
                    });
                    if (exists) continue; // Skip

                    const cloverItemId = li.item.id;
                    const itemName = li.name || 'Unknown Item';
                    let categoryName = catMap.get(cloverItemId) || 'Uncategorized';

                    // Create Line Item Log for Sales Audit
                    const loggedLineItem = await prisma.processedCloverLineItem.create({
                        data: {
                            cloverLineItemId: li.id,
                            orderId: order.id,
                            itemName,
                            categoryName,
                            createdTime: orderDate,
                            qty: 1
                        }
                    });

                    // Log Modifiers for Audit Board globally (regardless of mapping)
                    if (li.modifications?.elements) {
                        for (const mod of li.modifications.elements) {
                            if (!mod.modifier?.id) continue;
                            await prisma.processedCloverModifier.create({
                                data: {
                                    cloverModifierId: mod.id, // instance ID for uniqueness
                                    lineItemId: loggedLineItem.id,
                                    modifierName: mod.name,
                                    qty: 1
                                }
                            }).catch(() => null);
                        }
                    }

                    // Depletion logic - Menu mapping
                    //
                    // OFF unless CLOVER_CONSUMPTION_ENABLED === 'true'. Every
                    // sale is now rung in Toast (Uber included), which consumes
                    // inventory itself; deducting here as well would count it
                    // twice, and depleteInventory does not convert units.
                    // Logging above still runs, so the Clover sales audit stays.
                    // Checked here rather than in the cron so the manual
                    // "Sync" buttons are gated too. A line processed while off
                    // is never deducted later, even if the flag is turned on.
                    const cloverConsumes = process.env.CLOVER_CONSUMPTION_ENABLED === 'true';
                    const mappedMenu = menuItemsByCloverId.get(cloverItemId);
                    if (cloverConsumes && mappedMenu) {
                        // Deplete base ingredients
                        for (const reqIng of mappedMenu.recipeIngredients) {
                            await depleteInventory(reqIng.ingredientId, reqIng.quantity, `Menu Sale: ${itemName}`);
                        }

                        // Process Modifiers Inventory Deletions
                        if (li.modifications?.elements) {
                            for (const mod of li.modifications.elements) {
                                if (!mod.modifier?.id) continue;

                                // Check map
                                const dbModifier = mappedMenu.modifiers.find((m: any) => m.cloverModifierId === mod.modifier.id);
                                if (dbModifier) {
                                    for (const modIng of dbModifier.ingredients) {
                                        await depleteInventory(modIng.ingredientId, modIng.quantity, `Modifier: ${mod.name}`);
                                    }
                                }
                            }
                        }
                    } else if (cloverConsumes) {
                        // Fallback to legacy single ingredient mapping
                        const mappedIng = ingredientsByCloverId.get(cloverItemId);
                        if (mappedIng) {
                            const qtyToDeduct = mappedIng.mappingMultiplier || 1;
                            await depleteInventory(mappedIng.id, qtyToDeduct, `Legacy Sale: ${itemName}`);
                        }
                    }

                    newlyProcessedCount++;
                }
            }

            if (data.elements?.length < limit) {
                hasMore = false;
            } else {
                offset += limit;
            }
        }

        return { success: true, count: newlyProcessedCount };
    } catch (error) {
        console.error("Clover Sync failed:", error);
        return { success: false, error: 'Clover Sync failed' };
    }
}

export async function getLastSyncTime() {
    try {
        const lastLog = await prisma.processedCloverLineItem.findFirst({
            orderBy: { processedAt: 'desc' }
        });
        return lastLog ? lastLog.processedAt.toISOString() : null;
    } catch (e) {
        return null;
    }
}

/**
 * Push one salón item's name, price and front-of-house count to Clover, then
 * read both records back so the caller sees what Clover actually stored rather
 * than what was sent.
 *
 * Only qtyFront is written to stockCount — the bodega count is deliberately
 * excluded, since Clover tracks what is sellable on the floor.
 *
 * `stockCountOverride` lets a caller push a count the database does not hold
 * yet — used by the restock flow, which must confirm Clover before committing
 * locally. Omitted, the stored qtyFront is used and behaviour is unchanged.
 */
export async function pushSalonItemToClover(ingredientId: string, stockCountOverride?: number): Promise<{
    success: boolean;
    error: string | null;
    echo: {
        name: string;
        price: number;
        stockCount: number | null;
        available: boolean;
        autoManage: boolean;
    } | null;
}> {
    let ingredient;
    try {
        ingredient = await prisma.ingredient.findUnique({
            where: { id: ingredientId },
            include: { salonStock: true }
        });
    } catch (e) {
        return {
            success: false,
            error: `No se pudo leer el ingrediente: ${e instanceof Error ? e.message : String(e)}`,
            echo: null
        };
    }

    if (!ingredient) {
        return { success: false, error: 'No se encontró el ingrediente.', echo: null };
    }
    if (!ingredient.salonStock) {
        return {
            success: false,
            error: 'Este producto no tiene fila de stock del salón. Guárdalo primero desde el salón.',
            echo: null
        };
    }
    if (!ingredient.cloverId) {
        return {
            success: false,
            error: 'Este producto no está vinculado a Clover (falta el cloverId).',
            echo: null
        };
    }

    const cloverId = ingredient.cloverId;
    const stock = ingredient.salonStock;
    // The count actually sent and verified — the override when given, otherwise
    // whatever the database currently holds.
    const targetStockCount = stockCountOverride !== undefined ? stockCountOverride : stock.qtyFront;

    // Step 1 — name, price and stock-control mode. salePrice is already
    // integer cents, sent as-is.
    try {
        await cloverFetch(`/items/${cloverId}`, {
            method: 'POST',
            body: JSON.stringify({
                name: ingredient.name,
                price: stock.salePrice,
                autoManage: stock.autoManage
            })
        });
    } catch (e) {
        return {
            success: false,
            error: `Falló el envío de nombre y precio a Clover: ${e instanceof Error ? e.message : String(e)}`,
            echo: null
        };
    }

    // Step 2 — front-of-house count only. PUT, not POST: Clover only honours
    // the stock write on PUT for this endpoint.
    try {
        await cloverFetch(`/item_stocks/${cloverId}`, {
            method: 'PUT',
            body: JSON.stringify({ stockCount: targetStockCount })
        });
    } catch (e) {
        return {
            success: false,
            error: `Falló el envío del stock a Clover: ${e instanceof Error ? e.message : String(e)}`,
            echo: null
        };
    }

    // Step 3 — read back the item.
    let itemBack: any;
    try {
        itemBack = await cloverFetch(`/items/${cloverId}`);
    } catch (e) {
        return {
            success: false,
            error: `Los datos se enviaron, pero falló la lectura del artículo en Clover: ${e instanceof Error ? e.message : String(e)}`,
            echo: null
        };
    }

    // Step 4 — read back the stock record.
    let stockBack: any;
    try {
        stockBack = await cloverFetch(`/item_stocks/${cloverId}`);
    } catch (e) {
        return {
            success: false,
            error: `Los datos se enviaron, pero falló la lectura del stock en Clover: ${e instanceof Error ? e.message : String(e)}`,
            echo: null
        };
    }

    const echo = {
        name: itemBack?.name || '',
        price: typeof itemBack?.price === 'number' ? itemBack.price : 0,
        stockCount: typeof stockBack?.stockCount === 'number' ? stockBack.stockCount : null,
        available: itemBack?.available === true,
        autoManage: itemBack?.autoManage === true
    };

    // Clover can answer 200 to a write it silently discards, so the read-back is
    // compared field by field against what was sent. Anything short of an exact
    // match on all three is a failed push.
    const mismatches: string[] = [];
    if (echo.name !== ingredient.name) {
        mismatches.push(`nombre (enviado "${ingredient.name}", Clover devolvió "${echo.name}")`);
    }
    if (echo.price !== stock.salePrice) {
        mismatches.push(`precio (enviado ${stock.salePrice}, Clover devolvió ${echo.price})`);
    }
    if (echo.stockCount !== targetStockCount) {
        mismatches.push(`stock (enviado ${targetStockCount}, Clover devolvió ${echo.stockCount === null ? 'null' : echo.stockCount})`);
    }
    if (echo.autoManage !== stock.autoManage) {
        mismatches.push(`control de stock (enviado ${stock.autoManage}, Clover devolvió ${echo.autoManage})`);
    }

    if (mismatches.length > 0) {
        return {
            success: false,
            error: `Clover no guardó los mismos valores: ${mismatches.join('; ')}.`,
            echo
        };
    }

    try {
        await prisma.salonStock.update({
            where: { ingredientId },
            data: { lastCloverSyncAt: new Date() }
        });
    } catch (e) {
        return {
            success: false,
            error: `Clover se actualizó, pero no se pudo guardar la fecha de sincronización: ${e instanceof Error ? e.message : String(e)}`,
            echo
        };
    }

    return { success: true, error: null, echo };
}

/**
 * Wait Staff as Clover holds them, before any visibility filtering.
 *
 * Each object is constructed from scratch with exactly two fields, so no other
 * part of the Clover employee record — pin, email, customId or anything Clover
 * adds later — can reach a caller. Module-private: both public actions go
 * through here so the PII rule is enforced in one place.
 */
async function fetchWaitStaffFromClover(): Promise<{ id: string; name: string }[]> {
    const data = await cloverFetch('/employees?limit=100&expand=roles');
    const employees: any[] = data?.elements || [];

    const isWaitStaff = (emp: any) =>
        (emp?.roles?.elements || []).some(
            (r: any) => typeof r?.name === 'string' && r.name.trim().toLowerCase() === 'wait staff'
        );

    return employees
        .filter(isWaitStaff)
        .map((emp: any) => ({
            id: String(emp?.id ?? ''),
            name: String(emp?.nickname || emp?.name || '')
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/**
 * The merchant's wait staff, read from Clover, excluding anyone an admin has
 * hidden. Read-only with respect to Clover.
 *
 * STRICTLY Clover's Wait Staff role. It does NOT include people flagged
 * includeInTips — that is getTipEligibleStaff below, and the two are separate on
 * purpose. This list fills the opening and closing checklist pills, which have
 * nothing to do with tips.
 */
export async function getWaitStaff(): Promise<{
    staff: { id: string; name: string }[];
    error: string | null;
}> {
    try {
        const staff = await fetchWaitStaffFromClover();

        // Only rows explicitly turned off are excluded; anyone without a row —
        // including a new Clover hire — stays visible.
        const hidden = await prisma.salonStaffVisibility.findMany({
            where: { isVisible: false },
            select: { cloverId: true }
        });
        const hiddenIds = new Set(hidden.map(h => h.cloverId));

        return { staff: staff.filter(s => !hiddenIds.has(s.id)), error: null };
    } catch (e) {
        return {
            staff: [],
            error: `No se pudo obtener el personal de salón desde Clover: ${e instanceof Error ? e.message : String(e)}`
        };
    }
}

/**
 * Who may be recorded on a TIP SHEET: Clover's Wait Staff, plus anyone flagged
 * includeInTips, minus anyone an admin has hidden.
 *
 * ── Why this is separate from getWaitStaff ──
 *
 * getWaitStaff also fills the staff pills on the opening and closing
 * checklists. If the includeInTips flag were folded into it, a column named for
 * tips would silently decide who can be recorded as having done closing work —
 * a coupling with nothing at either end to hint it exists, and one nobody
 * debugging the closing lists would think to trace back to a tips column.
 *
 * Two functions, each naming the list it returns, is the cost of keeping that
 * visible. Both go through fetchWaitStaffFromClover, so the rule that a caller
 * only ever sees { id, name } stays enforced in one place.
 *
 * Hiding still wins over the flag. SalonStaffVisibility is the admin's explicit
 * "not this person", and includeInTips is a reason to be on the list, not an
 * exemption from being taken off it.
 */
export async function getTipEligibleStaff(): Promise<{
    staff: { id: string; name: string }[];
    error: string | null;
}> {
    try {
        // DB only: Clover is no longer reachable, so the list is built from
        // EmployeeRate (the cached Clover role, plus the includeInTips flag).
        const [rates, hidden] = await Promise.all([
            prisma.employeeRate.findMany({
                select: { cloverEmployeeId: true, employeeName: true, cloverRole: true, includeInTips: true },
            }),
            prisma.salonStaffVisibility.findMany({
                where: { isVisible: false },
                select: { cloverId: true },
            }),
        ]);

        const byId = new Map<string, string>();
        for (const row of rates) {
            if (!row.cloverEmployeeId) continue;
            const isWaitStaff = (row.cloverRole ?? '').trim().toLowerCase() === 'wait staff';
            if (isWaitStaff || row.includeInTips) {
                byId.set(row.cloverEmployeeId, row.employeeName);
            }
        }

        const hiddenIds = new Set(hidden.map(h => h.cloverId));

        const staff = [...byId.entries()]
            .filter(([id]) => !hiddenIds.has(id))
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name, 'es'));

        return { staff, error: null };
    } catch (e) {
        return {
            staff: [],
            error: `No se pudo obtener el personal para propinas: ${e instanceof Error ? e.message : String(e)}`,
        };
    }
}

/**
 * Every Wait Staff member with their current visibility, for the admin toggle
 * list. Unlike getWaitStaff this hides nobody — it is the editor for that flag.
 */
export async function getWaitStaffForAdmin(): Promise<{
    staff: { id: string; name: string; isVisible: boolean }[];
    error: string | null;
}> {
    try {
        const staff = await fetchWaitStaffFromClover();

        const rows = await prisma.salonStaffVisibility.findMany({
            select: { cloverId: true, isVisible: true }
        });
        const byId = new Map(rows.map(r => [r.cloverId, r.isVisible]));

        return {
            staff: staff.map(s => ({
                id: s.id,
                name: s.name,
                // No row means visible, so nobody disappears before an admin
                // has ever touched the list.
                isVisible: byId.get(s.id) ?? true
            })),
            error: null
        };
    } catch (e) {
        return {
            staff: [],
            error: `No se pudo obtener el personal de salón desde Clover: ${e instanceof Error ? e.message : String(e)}`
        };
    }
}

/**
 * Import the requested Clover items as Salón ingredients. Reads Clover through
 * fetchCloverItemsForSalon and writes only to the database — nothing is sent
 * back to Clover.
 *
 * Every item is isolated in its own try/catch: a single bad row is recorded in
 * `skipped` and the rest of the batch still lands.
 */
export async function importSalonDrinksFromClover(cloverIds: string[]): Promise<{
    created: number;
    updated: number;
    skipped: { name: string; reason: string }[];
}> {
    let created = 0;
    let updated = 0;
    const skipped: { name: string; reason: string }[] = [];

    // Prisma's unique-constraint violation, narrowed to the Ingredient.name index.
    const isDuplicateNameError = (e: any) =>
        e?.code === 'P2002' && JSON.stringify(e?.meta?.target ?? '').includes('name');

    const { items, error } = await fetchCloverItemsForSalon();
    if (items.length === 0) {
        const reason = error ?? 'Clover no devolvió artículos';
        return { created, updated, skipped: cloverIds.map(id => ({ name: id, reason })) };
    }

    const byId = new Map(items.map(i => [i.id, i]));

    // One category for the whole batch, created before the loop and reused.
    let categoryId: string;
    try {
        const existingCategory = await prisma.category.findFirst({
            where: { name: 'Bebidas Salón', type: 'INGREDIENT' }
        });
        categoryId = existingCategory
            ? existingCategory.id
            : (await prisma.category.create({
                data: {
                    name: 'Bebidas Salón',
                    nameEs: 'Bebidas Salón',
                    type: 'INGREDIENT',
                    department: 'DRINKS'
                }
            })).id;
    } catch (e) {
        const reason = `No se pudo preparar la categoría Bebidas Salón: ${e instanceof Error ? e.message : String(e)}`;
        return { created, updated, skipped: cloverIds.map(id => ({ name: id, reason })) };
    }

    for (const cloverId of cloverIds) {
        const item = byId.get(cloverId);
        try {
            if (!item) {
                skipped.push({ name: cloverId, reason: 'No se encontró el artículo en Clover' });
                continue;
            }

            // cloverId is not unique in the schema, so this is a findFirst.
            const existing = await prisma.ingredient.findFirst({ where: { cloverId } });

            let ingredientId: string;
            if (existing) {
                await prisma.ingredient.update({
                    where: { id: existing.id },
                    data: { name: item.name }
                });
                ingredientId = existing.id;
                updated++;
            } else {
                try {
                    const ingredient = await prisma.ingredient.create({
                        data: {
                            name: item.name,
                            cloverId,
                            categoryId,
                            type: 'RAW',
                            isSalonItem: true,
                            showInKitchen: false,
                            isActive: true,
                            metric: 'units',
                            parentId: null
                        }
                    });
                    ingredientId = ingredient.id;
                    created++;
                } catch (e) {
                    if (isDuplicateNameError(e)) {
                        skipped.push({ name: item.name, reason: 'Ya existe un ingrediente con ese nombre' });
                        continue;
                    }
                    throw e;
                }
            }

            // Quantities on an existing row are the salón's live counts — only
            // the price is refreshed from Clover.
            const stock = await prisma.salonStock.findUnique({ where: { ingredientId } });
            if (stock) {
                await prisma.salonStock.update({
                    where: { ingredientId },
                    data: { salePrice: item.price }
                });
            } else {
                await prisma.salonStock.create({
                    data: {
                        ingredientId,
                        qtyFront: 0,
                        qtyBodega: 0,
                        parFront: 0,
                        unitsPerPack: 24,
                        cloverItemId: cloverId,
                        salePrice: item.price
                    }
                });
            }
        } catch (e) {
            skipped.push({
                name: item?.name || cloverId,
                reason: isDuplicateNameError(e)
                    ? 'Ya existe un ingrediente con ese nombre'
                    : (e instanceof Error ? e.message : String(e))
            });
        }
    }

    return { created, updated, skipped };
}

/**
 * Refresh every linked salón item from Clover: name, front-of-house count and
 * price. Clover is treated as the source of truth for those three fields only —
 * qtyBodega, parFront, unitsPerPack and salonGroup are never written here,
 * since they are managed in the app and have no Clover counterpart.
 *
 * Writes nothing to Clover.
 */
export async function syncSalonFromClover(): Promise<{
    updated: number;
    skipped: { name: string; reason: string }[];
}> {
    let updated = 0;
    const skipped: { name: string; reason: string }[] = [];

    const isDuplicateNameError = (e: any) =>
        e?.code === 'P2002' && JSON.stringify(e?.meta?.target ?? '').includes('name');

    const { items, error } = await fetchCloverItemsForSalon();
    if (items.length === 0) {
        return {
            updated,
            skipped: [{ name: 'Clover', reason: error ?? 'Clover no devolvió artículos' }]
        };
    }

    let linked;
    try {
        linked = await prisma.ingredient.findMany({
            where: { isSalonItem: true, cloverId: { not: null } },
            include: { salonStock: true }
        });
    } catch (e) {
        return {
            updated,
            skipped: [{ name: 'Base de datos', reason: `No se pudieron leer los productos del salón: ${e instanceof Error ? e.message : String(e)}` }]
        };
    }

    const byId = new Map(items.map(i => [i.id, i]));

    for (const ingredient of linked) {
        try {
            const item = byId.get(ingredient.cloverId as string);
            if (!item) {
                skipped.push({ name: ingredient.name, reason: 'No se encontró el artículo en Clover' });
                continue;
            }

            try {
                await prisma.ingredient.update({
                    where: { id: ingredient.id },
                    data: { name: item.name }
                });
            } catch (e) {
                if (isDuplicateNameError(e)) {
                    skipped.push({ name: ingredient.name, reason: 'Ya existe un ingrediente con ese nombre' });
                    continue;
                }
                throw e;
            }

            // A null stockCount means Clover did not report a count; the stored
            // qtyFront is left exactly as it is rather than being zeroed.
            const hasCount = typeof item.stockCount === 'number';
            if (!hasCount) {
                skipped.push({
                    name: item.name,
                    reason: 'Clover no reportó stockCount; la cantidad de Front no se modificó'
                });
            }

            if (ingredient.salonStock) {
                await prisma.salonStock.update({
                    where: { ingredientId: ingredient.id },
                    data: {
                        salePrice: item.price,
                        ...(hasCount ? { qtyFront: item.stockCount as number } : {})
                    }
                });
            } else {
                await prisma.salonStock.create({
                    data: {
                        ingredientId: ingredient.id,
                        qtyFront: hasCount ? (item.stockCount as number) : 0,
                        qtyBodega: 0,
                        parFront: 0,
                        salePrice: item.price
                    }
                });
            }

            updated++;
        } catch (e) {
            skipped.push({
                name: ingredient.name,
                reason: isDuplicateNameError(e)
                    ? 'Ya existe un ingrediente con ese nombre'
                    : (e instanceof Error ? e.message : String(e))
            });
        }
    }

    return { updated, skipped };
}

/**
 * ─────────────────────────────────────────────────────────────
 * Clover POS  ->  digital menu
 *
 * Pulls Clover's catalogue into MenuCategory / MenuItem under an explicit
 * ownership split. Clover is the source of truth for IDENTITY and COMMERCE;
 * the app is the source of truth for everything a guest reads.
 *
 *   Clover-owned on MenuItem   cloverId, name, salePrice, menuCategoryId
 *   App-owned after create     isAvailable: a NEW dish starts from Clover's
 *                              flag, and from then on only the app changes it.
 *                              The restaurant sells through Toast, so Clover's
 *                              flags are stale and used to switch live dishes
 *                              off on every run
 *   App-owned, never written   nameEn, nameEs, descriptionEn (seeded once on
 *                              create, then app-owned), descriptionEs,
 *                              whyEn/Es, componentsEn/Es, tags, taglineEn/Es,
 *                              allergens, allergenNotesEn/Es, servedRaw —
 *                              Clover has no concept of any of them and a
 *                              sync that touched them could silently drop an
 *                              allergy warning, so they are never written
 *                              here on create OR update,
 *                              every photo/focal/zoom/fit field — photoUrl,
 *                              photoUrls, photoUrlFull, photoUrlsFull,
 *                              photoFocalX/Y, photoZoom, photoFit, videoUrl —
 *                              featuredRank,
 *                              isFeatured, hiddenInApp, soldOutAt,
 *                              targetFoodCostPct, hasInventoryModifiers,
 *                              recipes, modifiers
 *   MenuCategory               cloverCategoryId is Clover-owned; nameEn,
 *                              nameEs, subtitleEn/Es, sortOrder and isActive
 *                              are seeded on CREATE and never touched again
 *
 * Media is app-owned end to end: Clover supplies no photos and no video, and
 * this sync writes none of those columns on create or on update.
 *
 * Rows are never deleted. Recipes, modifiers and food-costing hang off
 * MenuItem, so an item that vanishes from Clover is only flagged
 * (cloverMissingAt). It stays on the menu until someone switches it off here.
 */

// An item must clear all four bars to take part in the sync.
function itemSkipReason(el: any): string | null {
    if (el.deleted === true) return 'eliminado en Clover';
    if (el.hidden === true) return 'oculto en Clover';
    if (!(el.categories?.elements?.length > 0)) return 'sin categoría en Clover';
    if (!el.price) return 'precio 0 en Clover';
    return null;
}

export async function syncMenuFromClover(): Promise<{
    created: number;
    adopted: number;
    updated: number;
    unchanged: number;
    orphaned: number;
    skipped: { name: string; reason: string }[];
    categoriesCreated: number;
    categoriesLinked: number;
    error: string | null;
}> {
    const empty = {
        created: 0, adopted: 0, updated: 0, unchanged: 0, orphaned: 0,
        skipped: [] as { name: string; reason: string }[],
        categoriesCreated: 0, categoriesLinked: 0,
    };

    // ── 1. Read Clover. Credentials are read inside cloverFetch, per call. ──
    let cloverCats: any[];
    let cloverItems: any[];
    try {
        const [catData, itemData] = await Promise.all([
            cloverFetch('/categories?limit=1000'),
            cloverFetch('/items?limit=1000&expand=categories'),
        ]);
        cloverCats = (catData.elements || []).filter((c: any) => c.deleted !== true);
        cloverItems = (itemData.elements || []).filter((i: any) => i.deleted !== true);
    } catch (e) {
        return { ...empty, error: `No se pudo leer el catálogo de Clover: ${e instanceof Error ? e.message : String(e)}` };
    }

    const skipped: { name: string; reason: string }[] = [];

    // ── 2. Split Clover's items into eligible and skipped. ──
    const eligible: any[] = [];
    for (const el of cloverItems) {
        const reason = itemSkipReason(el);
        if (reason) skipped.push({ name: (el.name || '').trim() || '(sin nombre)', reason });
        else eligible.push(el);
    }

    // Two Clover items with the same name cannot both land: MenuItem.name is
    // unique. First wins; the rest are reported rather than failing the batch.
    const seenNames = new Set<string>();
    const queue: any[] = [];
    for (const el of eligible) {
        const key = (el.name || '').trim().toLowerCase();
        if (seenNames.has(key)) {
            skipped.push({ name: (el.name || '').trim(), reason: 'nombre duplicado dentro de Clover' });
            continue;
        }
        seenNames.add(key);
        queue.push(el);
    }

    // ── 3. Categories. Only sections that actually receive an eligible item
    // are created, which keeps Clover's non-food sections (storage, glassware)
    // off the digital menu without hardcoding their names. ──
    const usedCatIds = new Set<string>(queue.map(el => el.categories.elements[0].id));

    let dbCats;
    try {
        dbCats = await prisma.menuCategory.findMany();
    } catch (e) {
        return { ...empty, skipped, error: `No se pudieron leer las categorías: ${e instanceof Error ? e.message : String(e)}` };
    }

    const catByCloverId = new Map(dbCats.filter(c => c.cloverCategoryId).map(c => [c.cloverCategoryId as string, c]));
    const catByName = new Map(dbCats.map(c => [c.nameEn.trim().toLowerCase(), c]));

    // Clover category id -> MenuCategory id
    const catTargets = new Map<string, string>();
    let categoriesCreated = 0;
    let categoriesLinked = 0;

    for (const c of cloverCats) {
        if (!usedCatIds.has(c.id)) continue;
        const name = (c.name || '').trim();

        const already = catByCloverId.get(c.id);
        if (already) { catTargets.set(c.id, already.id); continue; }

        // First run: an existing section whose English name matches is the same
        // section. Claim it by writing the identity column — never a duplicate.
        const byName = catByName.get(name.toLowerCase());
        if (byName && !byName.cloverCategoryId) {
            try {
                await prisma.menuCategory.update({
                    where: { id: byName.id },
                    data: { cloverCategoryId: c.id },
                });
                catTargets.set(c.id, byName.id);
                categoriesLinked++;
            } catch (e) {
                skipped.push({ name, reason: `no se pudo vincular la categoría: ${e instanceof Error ? e.message : String(e)}` });
            }
            continue;
        }

        // New section. nameEs is seeded with Clover's English name so nothing
        // renders blank; an admin renames it in the app and the sync never
        // overwrites that.
        try {
            const created = await prisma.menuCategory.create({
                data: {
                    cloverCategoryId: c.id,
                    nameEn: name,
                    nameEs: name,
                    sortOrder: typeof c.sortOrder === 'number' ? c.sortOrder : 0,
                },
            });
            catTargets.set(c.id, created.id);
            categoriesCreated++;
        } catch (e) {
            skipped.push({ name, reason: `no se pudo crear la categoría: ${e instanceof Error ? e.message : String(e)}` });
        }
    }

    // ── 4. Plan every item write against current state. ──
    let dbItems;
    try {
        dbItems = await prisma.menuItem.findMany({
            select: {
                id: true, name: true, cloverId: true, salePrice: true,
                menuCategoryId: true, descriptionEn: true,
                cloverMissingAt: true,
            },
        });
    } catch (e) {
        return { ...empty, skipped, categoriesCreated, categoriesLinked, error: `No se pudieron leer los platos: ${e instanceof Error ? e.message : String(e)}` };
    }

    const itemByCloverId = new Map(dbItems.filter(i => i.cloverId).map(i => [i.cloverId as string, i]));
    const itemByName = new Map(dbItems.map(i => [i.name.trim().toLowerCase(), i]));

    type Op = { kind: 'create' | 'adopt' | 'update' | 'orphan'; run: any };
    const ops: Op[] = [];
    let unchanged = 0;
    const now = new Date();

    for (const el of queue) {
        const name = (el.name || '').trim();
        const cloverId: string = el.id;
        const salePrice = el.price / 100;
        const menuCategoryId = catTargets.get(el.categories.elements[0].id) ?? null;
        const description = typeof el.description === 'string' ? el.description.trim() : '';

        const linked = itemByCloverId.get(cloverId);

        if (linked) {
            const same =
                linked.name === name &&
                linked.salePrice === salePrice &&
                linked.menuCategoryId === menuCategoryId &&
                linked.cloverMissingAt === null;
            if (same) { unchanged++; continue; }
            ops.push({
                kind: 'update',
                run: prisma.menuItem.update({
                    where: { id: linked.id },
                    // Clover-owned fields only: never isAvailable, never the
                    // app-written guest copy.
                    data: { name, salePrice, menuCategoryId, cloverSyncedAt: now, cloverMissingAt: null },
                }),
            });
            continue;
        }

        // Not linked. A row already carrying this exact name is the same dish,
        // hand-created before the sync existed — adopt it rather than create a
        // duplicate or fail on the unique index.
        const byName = itemByName.get(name.toLowerCase());
        if (byName) {
            if (byName.cloverId) {
                skipped.push({ name, reason: `el nombre ya pertenece a otro plato vinculado a Clover (${byName.cloverId})` });
                continue;
            }
            ops.push({
                kind: 'adopt',
                run: prisma.menuItem.update({
                    where: { id: byName.id },
                    data: {
                        cloverId, name, salePrice, menuCategoryId,
                        cloverSyncedAt: now, cloverMissingAt: null,
                        // Seed the description only if the row has none; an
                        // existing app-written description is app-owned.
                        ...(description && !byName.descriptionEn ? { descriptionEn: description } : {}),
                    },
                }),
            });
            continue;
        }

        ops.push({
            kind: 'create',
            run: prisma.menuItem.create({
                data: {
                    name, cloverId, salePrice, menuCategoryId,
                    // Seeded once; app-owned from here on.
                    isAvailable: el.available !== false,
                    cloverSyncedAt: now,
                    ...(description ? { descriptionEn: description } : {}),
                },
            }),
        });
    }

    // ── 5. Orphans: linked rows Clover no longer returns. Only flagged: their
    // availability is the app's, and recipes and food-costing hang off them. ──
    const liveIds = new Set<string>(cloverItems.map((i: any) => i.id));
    const orphans = dbItems.filter(i => i.cloverId && !liveIds.has(i.cloverId) && !i.cloverMissingAt);
    for (const o of orphans) {
        ops.push({
            kind: 'orphan',
            run: prisma.menuItem.update({
                where: { id: o.id },
                data: { cloverMissingAt: now },
            }),
        });
    }

    // ── 6. Execute in batches of 50. ──
    let created = 0, adopted = 0, updated = 0, orphaned = 0;
    const BATCH = 50;
    for (let i = 0; i < ops.length; i += BATCH) {
        const slice = ops.slice(i, i + BATCH);
        try {
            await prisma.$transaction(slice.map(o => o.run));
            for (const o of slice) {
                if (o.kind === 'create') created++;
                else if (o.kind === 'adopt') adopted++;
                else if (o.kind === 'orphan') orphaned++;
                else updated++;
            }
        } catch (e) {
            return {
                created, adopted, updated, unchanged, orphaned,
                skipped, categoriesCreated, categoriesLinked,
                error: `Falló un lote de escritura (${slice.length} filas, ninguna aplicada): ${e instanceof Error ? e.message : String(e)}`,
            };
        }
    }

    // ── 7. History. rowsImported counts rows the sync actually landed. ──
    try {
        await prisma.importLog.create({
            data: { kind: 'CLOVER_MENU', rowsImported: created + adopted + updated },
        });
    } catch (e) {
        console.error('syncMenuFromClover: no se pudo escribir el ImportLog:', e);
    }

    revalidateMenuPaths();

    return { created, adopted, updated, unchanged, orphaned, skipped, categoriesCreated, categoriesLinked, error: null };
}
