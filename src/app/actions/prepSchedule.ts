'use server';

import prisma from '@/lib/prisma';
import { unstable_noStore as noStore } from 'next/cache';
import { revalidatePath } from 'next/cache';
import { getBusinessDate, getBusinessDayOfWeek, getBusinessDayWindowUtc, getScheduleAnchorUtc, getScheduleWindowUtc } from '@/lib/businessDay';
import { isDeepCleanCategory } from '@/lib/deepClean';

export interface PrepTask {
    ingredientId: string;
    ingredientName: string;
    parentName: string | null;
    metric: string;
    /** A portioned product (hangs off a PROCESSED item, or is measured in portions): always counted in units. */
    isPortioned?: boolean;
    /** Counted in tandas: one tanda = batchSize batchUnit (e.g. 2 L), so "por 2" = 4 L. null = not a batch item. */
    batchSize?: number | null;
    batchUnit?: string | null;
    category: string;
    assignedAmount: number; // Put by night shift
    recurringAmount: number; // Fixed day of week rule
    actualAmount: number | null;
    completed: boolean;
    assignmentId?: string; // If it was explicitly assigned
    hasNightShift: boolean;
    hasRecurring: boolean;
    isUrgent: boolean;
    completedBy?: string;
    assignedCookId?: string;
    assignedCookName?: string;
    completionCookIds?: string[];
    completionCookNames?: string[];
    digitalRecipeId?: string | null;
    digitalRecipeName?: string | null;
    suggestedBaseIngredientName?: string | null;
    suggestedBaseAmount?: number | null;
    isEmergency?: boolean;
    airTightSuggestedAmount?: number;
    /** Set when the task's product hangs off a RAW with cleaningMode: "Completar" opens the Hoja de limpieza for that raw. */
    cleaningRawId?: string | null;
    cleaningRawName?: string | null;
    /** Set when today's completion came from a Hoja de limpieza; undo must reverse the whole session. */
    cleaningSessionId?: string | null;
    /** Limpieza Profunda: completed with before/after photos, no label, no inventory. */
    isDeepClean?: boolean;
    /** Photo thumbnails of today's completion (Limpieza Profunda only). */
    deepCleanBeforeThumbUrl?: string | null;
    deepCleanAfterThumbUrl?: string | null;
}

/**
 * Gets the prep tasks for a specific date, merging explicit assignments 
 * with the recurring rules.
 */
export async function getDailyPrepTasks(targetDate: Date): Promise<PrepTask[]> {
    try {
        const businessDate = getBusinessDate(targetDate);
        const { start: startOfDay, end: endOfDay } = getScheduleWindowUtc(businessDate);

        // Fetch Schedule + prepAssignments
        const schedules = await prisma.schedule.findMany({
            where: {
                date: { gte: startOfDay, lte: endOfDay }
            },
            include: {
                prepAssignments: {
                    include: {
                        ingredient: {
                            include: { category: true }
                        },
                        user: true,
                        completedByCooks: { include: { user: true } }
                    }
                }
            }
        });

        const assignedTasksMap = new Map<string, any>();

        for (const sched of schedules) {
            for (const assignment of sched.prepAssignments) {
                const existingEntry = assignedTasksMap.get(assignment.ingredientId);
                if (!existingEntry) {
                    assignedTasksMap.set(assignment.ingredientId, assignment);
                    continue;
                }
                const isCompleted = (a: any) => a.completed === true || (a.completedByCooks?.length ?? 0) > 0;
                // Completion data wins over a pending row; ties keep the first entry.
                if (isCompleted(assignment) && !isCompleted(existingEntry)) {
                    assignedTasksMap.set(assignment.ingredientId, assignment);
                }
            }
        }

        // 2. Fetch recurring rules for TODAY'S day of week (0=Sun, 1=Mon, etc)
        const dayOfWeek = getBusinessDayOfWeek(businessDate);
        const recurringRules = await prisma.recurringPrepRule.findMany({
            where: { dayOfWeek },
            include: { baseIngredient: true }
        });

        const recurringMap = new Map<string, any>();
        for (const rule of recurringRules) {
            recurringMap.set(rule.ingredientId, rule);
        }

        // 3. Fetch all ingredients
        const rawIngredients = await prisma.ingredient.findMany({
            where: { type: { in: ['RAW', 'PREP', 'PROCESSED', 'TASK'] }, trackFreezerStatus: false, isActive: true, showInKitchen: true, storesBags: false }, // Guardar sobras tasks live in their own strip
            include: { category: true, parent: true, digitalRecipe: true, inventory: true, prepRules: true }
        });

        // 4. Calculate Average Daily Demand from last 14 days of inventory deductions
        const fourteenDaysAgo = new Date(targetDate);
        fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 14);
        const transactions = await prisma.inventoryTransaction.findMany({
            where: {
                createdAt: { gte: fourteenDaysAgo },
                type: { in: ['SALES_DEDUCT', 'SALES_DEDUCT_CLOVER', 'SALES_DEDUCT_TOAST', 'SALES_REVERSAL_TOAST', 'PULL_PREP', 'PREP_COMPLETE'] }
            }
        });
        const SALES = new Set(['SALES_DEDUCT', 'SALES_DEDUCT_CLOVER', 'SALES_DEDUCT_TOAST']);
        const demandMap = new Map<string, number>();
        for (const tx of transactions) {
            const current = demandMap.get(tx.ingredientId) || 0;
            if (tx.type === 'SALES_REVERSAL_TOAST') {
                // A Toast void gives back what its sale took.
                demandMap.set(tx.ingredientId, current - Math.abs(tx.qty));
            } else if (tx.qty < 0 || SALES.has(tx.type) || tx.type === 'PULL_PREP') {
                // we only care about negative shifts roughly mapping consumption
                demandMap.set(tx.ingredientId, current + Math.abs(tx.qty));
            }
        }
        // A void inside the window for a sale before it can leave a negative.
        for (const [id, v] of demandMap) if (v < 0) demandMap.set(id, 0);

        // Hoja de limpieza: product id → the raw whose sheet closes its task, and
        // today's sessions so a session-closed task undoes as a whole.
        const sessionDay = getBusinessDayWindowUtc(businessDate); // 5 AM to 5 AM: bolas cleaned after midnight count tonight
        const [cleaningRaws, todaySessions] = await Promise.all([
            prisma.ingredient.findMany({
                where: { cleaningMode: true, isActive: true },
                select: { id: true, name: true, nameEs: true, prepItems: { where: { type: 'PROCESSED' }, select: { id: true } } },
            }),
            prisma.cleaningSession.findMany({ where: { createdAt: { gte: sessionDay.start, lte: sessionDay.end } }, select: { id: true, assignmentIds: true } }),
        ]);
        const cleaningByProduct = new Map<string, { id: string; name: string; nameEs: string | null }>();
        for (const r of cleaningRaws) for (const p of r.prepItems) cleaningByProduct.set(p.id, { id: r.id, name: r.name, nameEs: r.nameEs });
        const sessionByAssignment = new Map<string, string>();
        for (const s of todaySessions) for (const a of s.assignmentIds) sessionByAssignment.set(a, s.id);

        const mergedTasks: PrepTask[] = [];

        // RAW and PROCESSED items are products, not work: when one runs low the alert
        // goes on the PREP task that makes it (linked by parentId), never on a row of its own.
        const isProduct = (ing: { type: string }) => ing.type === 'RAW' || ing.type === 'PROCESSED';
        const productById = new Map(rawIngredients.filter(isProduct).map(p => [p.id, p]));

        /** Plan B (Emergency): amount needed when stock < (Avg Daily * Threshold), or null when there is no emergency. */
        const emergencyNeed = (ing: any): number | null => {
            const rules: any[] = ing.prepRules || [];
            const stock = (ing.inventory?.frozenQty || 0) + (ing.inventory?.thawingQty || 0);
            const demand = (demandMap.get(ing.id) || 0) / 14;
            const emergRule = rules.find((r: any) => r.ruleType === 'EMERGENCY') || { emergencyDays: 3, emergencyThreshold: 1.5 };
            if (!(demand > 0 && stock < demand * emergRule.emergencyThreshold)) return null;
            const tomorrowDOW = (dayOfWeek + 1) % 7;
            if (rules.some((r: any) => r.ruleType === 'REGULAR' && r.activeDays?.includes(tomorrowDOW))) return null;
            return Math.round(Math.max(0, demand * (emergRule.emergencyDays || 3) * 1.2 - stock));
        };

        for (let i = 0; i < rawIngredients.length; i++) {
            const ingredient = rawIngredients[i];
            const assignment = assignedTasksMap.get(ingredient.id);
            const rule = recurringMap.get(ingredient.id);
            const recurringAmount = rule?.amount || 0;
            const hasNightShift = !!assignment;
            const hasRecurring = recurringAmount > 0;

            const isUrgent = assignment ? assignment.isUrgent : false;

            let isEmergency = false;
            let airTightSuggestedAmount = 0;
            const currentStock = ((ingredient as any).inventory?.frozenQty || 0) + ((ingredient as any).inventory?.thawingQty || 0);
            const avgDemand = (demandMap.get(ingredient.id) || 0) / 14;
            let hasAirTightRuleToday = false;

            const rules: any[] = (ingredient as any).prepRules || [];

            // Plan A (Regular / Manual)
            for (const rule of rules) {
                if (rule.ruleType === 'REGULAR' && (rule.activeDays && rule.activeDays.includes(dayOfWeek))) {
                    
                    let shouldTrigger = true;
                    if (rule.triggerThreshold !== null && rule.triggerThreshold !== undefined) {
                        if (currentStock > rule.triggerThreshold) {
                            shouldTrigger = false;
                        }
                    }

                    if (shouldTrigger) {
                        hasAirTightRuleToday = true;
                        if (rule.calculationMode === 'MANUAL') {
                            airTightSuggestedAmount = Math.max(airTightSuggestedAmount, rule.fixedAmount || 0);
                        } else {
                            const totalDaysCovered = rule.coverageDays.length > 0 ? rule.coverageDays.length : 1;
                            const needed = (avgDemand * totalDaysCovered * 1.2) - currentStock;
                            airTightSuggestedAmount = Math.max(airTightSuggestedAmount, Math.round(Math.max(0, needed)));
                        }
                    }
                }
            }

            // Plan B (Emergency)
            if (!hasAirTightRuleToday && !isProduct(ingredient)) {
                let needed = emergencyNeed(ingredient);
                if (needed === null && ingredient.type === 'PREP' && ingredient.parentId && !ingredient.subtractFromInventory) {
                    const product = productById.get(ingredient.parentId);
                    needed = product ? emergencyNeed(product) : null;
                    // Pounds of product are not units of the task: only carry the amount when both count the same way.
                    if (product && needed !== null && product.metric?.toLowerCase() !== ingredient.metric?.toLowerCase()) needed = 0;
                }
                if (needed !== null) {
                    isEmergency = true;
                    hasAirTightRuleToday = true;
                    airTightSuggestedAmount = needed;
                }
            }

            // If no data points to prepping this ingredient today, skip (including airtight triggers)
            if (!hasNightShift && !hasRecurring && !hasAirTightRuleToday) continue;

            let suggestedBaseAmount: number | null = null;
            let suggestedBaseIngredientName: string | null = null;

            if (hasRecurring && rule && rule.baseIngredient) {
                suggestedBaseIngredientName = rule.baseIngredient.name;
                const mathResult = ((recurringAmount * 1.2) - currentStock) * 0.1 / 0.95;
                const roundedResult = Math.round(mathResult);
                suggestedBaseAmount = Math.max(0, roundedResult);
            }

            mergedTasks.push({
                ingredientId: ingredient.id,
                ingredientName: ingredient.name,
                parentName: (ingredient as any).parent?.name || null,
                metric: ingredient.metric || 'units',
                isPortioned: (ingredient as any).parent?.type === 'PROCESSED' || /porci/i.test(ingredient.metric || ''),
                batchSize: ingredient.batchSize && ingredient.batchSize > 0 ? ingredient.batchSize : null,
                batchUnit: ingredient.batchSize && ingredient.batchSize > 0 ? (ingredient.batchUnit || 'L') : null,
                category: (ingredient as any).category.nameEs || (ingredient as any).category.name,
                assignedAmount: assignment ? assignment.portionsAssigned : 0,
                recurringAmount: recurringAmount,
                actualAmount: assignment ? assignment.portionsActual : null,
                completed: assignment ? assignment.completed : false,
                assignmentId: assignment?.id,
                hasNightShift,
                hasRecurring: hasRecurring || hasAirTightRuleToday,
                isUrgent: isUrgent || isEmergency,
                completedBy: assignment?.completedByCooks?.length
                    ? assignment.completedByCooks.map((c: any) => c.user?.name).filter(Boolean).join(', ')
                    : assignment?.user?.name || undefined,
                assignedCookId: assignment?.userId || undefined,
                assignedCookName: assignment?.user?.name || undefined,
                completionCookIds: assignment?.completedByCooks?.map((c: any) => c.userId) ?? undefined,
                completionCookNames: assignment?.completedByCooks?.map((c: any) => c.user?.name).filter(Boolean) ?? undefined,
                digitalRecipeId: (ingredient as any).digitalRecipeId || null,
                digitalRecipeName: (ingredient as any).digitalRecipe?.name || null,
                suggestedBaseIngredientName,
                suggestedBaseAmount,
                isEmergency,
                airTightSuggestedAmount,
                cleaningRawId: ingredient.parentId ? cleaningByProduct.get(ingredient.parentId)?.id ?? null : null,
                cleaningRawName: ingredient.parentId ? cleaningByProduct.get(ingredient.parentId)?.name ?? null : null,
                cleaningSessionId: assignment ? sessionByAssignment.get(assignment.id) ?? null : null,
                isDeepClean: isDeepCleanCategory(ingredient.category?.nameEs) || isDeepCleanCategory(ingredient.category?.name),
            });
        }

        // Limpieza Profunda photos of today's completions. Read on its own so a
        // missing PrepTaskPhoto table (before it is created) never empties the list.
        const deepDoneIds = mergedTasks.filter(t => t.isDeepClean && t.completed && t.assignmentId).map(t => t.assignmentId!);
        if (deepDoneIds.length > 0) {
            try {
                const photos = await prisma.prepTaskPhoto.findMany({
                    where: { assignmentId: { in: deepDoneIds } },
                    select: { assignmentId: true, beforeUrl: true, beforeThumbUrl: true, afterUrl: true, afterThumbUrl: true },
                });
                const byId = new Map(photos.map(p => [p.assignmentId, p]));
                for (const t of mergedTasks) {
                    const p = t.assignmentId ? byId.get(t.assignmentId) : undefined;
                    if (!p) continue;
                    t.deepCleanBeforeThumbUrl = p.beforeThumbUrl || p.beforeUrl;
                    t.deepCleanAfterThumbUrl = p.afterThumbUrl || p.afterUrl;
                }
            } catch (e) {
                console.error('Limpieza Profunda photos not available:', e);
            }
        }

        return mergedTasks;
    } catch (error) {
        console.error('Failed to get daily prep tasks:', error);
        return [];
    }
}

// A save whose answer never reached the tablet (wifi drop, app closed) can be sent
// again by the cook. Inside this window an identical save counts once.
const RETRY_WINDOW_MS = 3 * 60 * 1000;

/**
 * Saves a completed prep task, logging the actual amount & creating a transaction
 */
export async function completePrepTask(
    ingredientId: string,
    actualAmount: number,
    userIds: string[],
    assignmentId?: string,
    note?: string
) {
    try {
        if (!userIds || userIds.length === 0) return { success: false, error: 'NO_COOKS' };

        const today = new Date();
        const businessDate = getBusinessDate(today);

        // Reads that change nothing stay outside the transaction.
        const taskIngredient = await prisma.ingredient.findUnique({
            where: { id: ingredientId },
            include: { category: true }
        });

        let anyCookId: string | null = null;
        if (!assignmentId) {
            // Any Cook dummy marks the PrepAssignment as originally unassigned;
            // real completing cooks go in the join table
            const anyCook = await prisma.user.findFirst({ where: { email: 'anycook@system.local' } });
            if (!anyCook) return { success: false, error: 'ANY_COOK_MISSING' };
            anyCookId = anyCook.id;

            // Same item, same amount, saved moments ago: this is the cook retrying a save
            // that went through but whose answer was lost. Don't count it twice.
            const recent = await prisma.prepAssignment.findFirst({
                where: {
                    ingredientId,
                    completed: true,
                    portionsActual: actualAmount,
                    completedAt: { gte: new Date(today.getTime() - RETRY_WINDOW_MS) },
                },
                select: { id: true },
            });
            if (recent) return { success: true };
        }

        // Everything below is one transaction: a save cut off halfway leaves nothing behind.
        const outcome = await prisma.$transaction(async tx => {
            let finalAssignmentId = assignmentId;

            if (assignmentId) {
                // Only an open task can be completed: a second tap or a retry finds it done and stops here.
                const { count } = await tx.prepAssignment.updateMany({
                    where: { id: assignmentId, completed: false },
                    // Preserve userId (assigned cook) — no longer overwritten at completion
                    data: { portionsActual: actualAmount, completed: true, completedAt: today }
                });
                if (count === 0) {
                    const existing = await tx.prepAssignment.findUnique({ where: { id: assignmentId }, select: { completed: true } });
                    return existing?.completed ? 'ALREADY_DONE' as const : 'NOT_FOUND' as const;
                }

                // Clean slate for re-completes, then write completion cooks to join table
                await tx.prepAssignmentCompletedBy.deleteMany({ where: { assignmentId } });
                await tx.prepAssignmentCompletedBy.createMany({
                    data: userIds.map(uid => ({ assignmentId, userId: uid })),
                    skipDuplicates: true,
                });
            } else {
                const { start: startOfDay, end: endOfDay } = getScheduleWindowUtc(businessDate);

                let schedule = await tx.schedule.findFirst({
                    where: { date: { gte: startOfDay, lte: endOfDay } }
                });
                if (!schedule) {
                    schedule = await tx.schedule.create({
                        data: {
                            date: getScheduleAnchorUtc(businessDate),
                            createdBy: 'System (Auto-Complete)',
                            assignedTo: 'MorningCrew'
                        }
                    });
                }

                const newAssignment = await tx.prepAssignment.create({
                    data: {
                        scheduleId: schedule.id,
                        userId: anyCookId!,
                        ingredientId,
                        portionsAssigned: 0,
                        portionsActual: actualAmount,
                        completed: true,
                        completedAt: today
                    }
                });
                finalAssignmentId = newAssignment.id;

                await tx.prepAssignmentCompletedBy.createMany({
                    data: userIds.map(uid => ({ assignmentId: finalAssignmentId!, userId: uid })),
                    skipDuplicates: true,
                });
            }

            // 2. Handle Base Ingredient Linking (Enlace a Ingrediente Base)
            // Limpieza Profunda is cleaning, not food: it never moves inventory.
            const isDeepClean = isDeepCleanCategory(taskIngredient?.category?.nameEs) || isDeepCleanCategory(taskIngredient?.category?.name);

            if (taskIngredient && taskIngredient.parentId && !isDeepClean) {
                const taskName = (taskIngredient.name || '').toLowerCase();
                const baseIngredientId = taskIngredient.parentId;

                let inventory = await tx.inventory.findUnique({
                    where: { ingredientId: baseIngredientId }
                });

                if (!inventory) {
                    inventory = await tx.inventory.create({
                        data: { ingredientId: baseIngredientId, frozenQty: 0, thawingQty: 0 }
                    });
                }

                let frozenInc = actualAmount;
                let thawingInc = 0;

                const isDescongelar = taskName.includes('descongelar') ||
                    (taskIngredient.category && taskIngredient.category.name.toLowerCase().includes('descongelar'));

                if (isDescongelar) {
                    // "Descongelar" -> Shifts from Frozen to Thawing. Total Stock (Frozen+Thawing) remains strictly identical.
                    frozenInc = -actualAmount;
                    thawingInc = actualAmount;
                } else if (taskName.includes('congelar')) {
                    // "Congelar" -> only increments FrozenQty (Total)
                    thawingInc = 0;
                    if ((taskIngredient as any).subtractFromInventory) {
                        frozenInc = -frozenInc;
                    }
                } else {
                    // Standard Prep Processing Rule (e.g. Chopping)
                    if ((taskIngredient as any).subtractFromInventory) {
                        frozenInc  = -frozenInc;
                        thawingInc = -thawingInc;
                    }
                }

                const newFrozenQty     = Math.max(0, inventory.frozenQty  + frozenInc);
                const cappedThawingQty = Math.max(0, inventory.thawingQty + thawingInc);

                await tx.inventory.update({
                    where: { id: inventory.id },
                    data: { frozenQty: newFrozenQty, thawingQty: cappedThawingQty }
                });

                await tx.ingredient.update({
                    where: { id: baseIngredientId },
                    data: { unfrozenQuantity: cappedThawingQty }
                });

                await tx.inventoryTransaction.create({
                    data: {
                        ingredientId: baseIngredientId,
                        type: 'PREP_COMPLETE',
                        qty: actualAmount,
                        note: note || `Prep task completed: ${taskIngredient.name}`
                    }
                });
            }
            return 'SAVED' as const;
        });

        if (outcome === 'NOT_FOUND') return { success: false, error: 'NOT_FOUND' };
        return { success: true }; // SAVED, or ALREADY_DONE (Prevent Duplicate Processing)
    } catch (error) {
        console.error('Failed to complete prep task:', error);
        return { success: false, error: 'Database error' };
    }
}

/**
 * Undoes a completed prep task, revering the inventory move
 */
export async function undoPrepTask(
    ingredientId: string,
    actualAmount: number,
    assignmentId?: string
) {
    try {
        const taskIngredient = await prisma.ingredient.findUnique({
            where: { id: ingredientId },
            include: { category: true }
        });

        const isDeepCleanUndo = isDeepCleanCategory(taskIngredient?.category?.nameEs) || isDeepCleanCategory(taskIngredient?.category?.name);

        // One transaction: an undo cut off halfway leaves nothing behind.
        await prisma.$transaction(async tx => {
            if (assignmentId) {
                // Only a completed task can be undone: a second tap or a retry finds it open and stops here.
                const { count } = await tx.prepAssignment.updateMany({
                    where: { id: assignmentId, completed: true },
                    data: {
                        portionsActual: null,
                        completed: false,
                        completedAt: null
                    }
                });
                if (count === 0) return; // Already undone
            }

            if (taskIngredient && taskIngredient.parentId && !isDeepCleanUndo) {
                const taskName = (taskIngredient.name || '').toLowerCase();
                const baseIngredientId = taskIngredient.parentId;

                let inventory = await tx.inventory.findUnique({ where: { ingredientId: baseIngredientId } });

                if (inventory) {
                    let frozenDec = actualAmount;
                    let thawingDec = 0;

                    const isDescongelar = taskName.includes('descongelar') ||
                        (taskIngredient.category && taskIngredient.category.name.toLowerCase().includes('descongelar'));

                    if (isDescongelar) {
                        // Reversing "Descongelar": adding back to frozen, subtracting from thawed perfectly
                        frozenDec = -actualAmount; // Math: inventory.frozenQty - (-actualAmount) = adds to frozen
                        thawingDec = actualAmount; // Math: inventory.thawingQty - actualAmount = subtracts from thawed
                    }

                    // Invert the decrement logic if 'subtractFromInventory' is true
                    if ((taskIngredient as any).subtractFromInventory && !isDescongelar) {
                        frozenDec = -frozenDec;
                        thawingDec = -thawingDec;
                    }

                    const newFrozenQty = Math.max(0, inventory.frozenQty - frozenDec);
                    const newThawingQty = Math.max(0, inventory.thawingQty - thawingDec);

                    await tx.inventory.update({
                        where: { id: inventory.id },
                        data: {
                            frozenQty: newFrozenQty,
                            thawingQty: newThawingQty
                        }
                    });

                    await tx.ingredient.update({
                        where: { id: baseIngredientId },
                        data: {
                            unfrozenQuantity: newThawingQty
                        }
                    });

                    await tx.inventoryTransaction.create({
                        data: {
                            ingredientId: baseIngredientId,
                            type: 'UNDO_PREP',
                            qty: -actualAmount,
                            note: `Prep task undone: ${taskIngredient.name}`
                        }
                    });
                }
            }
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to undo prep task:', error);
        return { success: false, error: 'Failed to undo prep task' };
    }
}

/**
 * Creates a manual prep task for a specific date (usually today).
 */
export async function createManualPrepAssignment(
    ingredientId: string,
    targetDate: Date,
    isUrgent: boolean,
    amount: number,
    preferredUserId?: string
) {
    try {
        const businessDate = getBusinessDate(targetDate);
        const { start: startOfDay, end: endOfDay } = getScheduleWindowUtc(businessDate);

        let schedule = await prisma.schedule.findFirst({
            where: {
                date: { gte: startOfDay, lte: endOfDay }
            }
        });

        if (!schedule) {
            schedule = await prisma.schedule.create({
                data: {
                    date: getScheduleAnchorUtc(businessDate),
                    createdBy: 'System (Manual Add)',
                    assignedTo: 'MorningCrew'
                }
            });
        }

        let defaultUser = preferredUserId
            ? await prisma.user.findFirst({ where: { id: preferredUserId, isActive: true } })
            : null;
        if (!defaultUser) defaultUser = await prisma.user.findFirst({ where: { role: 'KITCHEN', isActive: true } });
        if (!defaultUser) defaultUser = await prisma.user.findFirst();

        if (!defaultUser) {
            throw new Error("No users exist in the database to assign manual tasks");
        }

        const existingAssignment = await prisma.prepAssignment.findFirst({
            where: {
                ingredientId,
                schedule: { date: { gte: startOfDay, lte: endOfDay } },
            },
        });

        if (existingAssignment) {
            // Already scheduled for this day — do not create a duplicate row,
            // which would mask an existing completion in the list.
            if (isUrgent && !existingAssignment.isUrgent) {
                await prisma.prepAssignment.update({
                    where: { id: existingAssignment.id },
                    data: { isUrgent: true },
                });
            }
            return { success: true, alreadyExisted: true };
        }

        await prisma.prepAssignment.create({
            data: {
                scheduleId: schedule.id,
                userId: defaultUser.id, // Fixed invalid foreign key reference
                ingredientId,
                portionsAssigned: amount || 0,
                isUrgent
            }
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to create manual prep task:', error);
        return { success: false };
    }
}

/**
 * Gets a history of completed prep tasks (for a specific date range or all time limit 50).
 */
export async function getCompletedPrepLogs() {
    try {
        const completedAssignments = await prisma.prepAssignment.findMany({
            where: {
                completed: true,
                completedAt: { not: null }
            },
            include: {
                ingredient: {
                    include: { category: true }
                },
                user: true
            },
            orderBy: {
                completedAt: 'desc'
            },
            take: 50
        });

        return completedAssignments.map(a => ({
            id: a.id,
            ingredientName: a.ingredient.name,
            category: a.ingredient.category.name,
            actualAmount: a.portionsActual,
            assignedAmount: a.portionsAssigned,
            completedAt: a.completedAt,
            completedBy: a.user?.name || 'Unknown User'
        }));
    } catch (error) {
        console.error('Failed to fetch prep logs:', error);
        return [];
    }
}

export async function deletePrepAssignment(assignmentId: string) {
    try {
        await prisma.prepAssignment.delete({
            where: { id: assignmentId }
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to delete prep assignment:', error);
        return { success: false, error: 'Database error' };
    }
}

/**
 * Gets the ingredient data for static defrosting presets by exact name match.
 */
export async function getDefrostingPresets(names: string[]) {
    noStore();
    try {
        const ingredients = await prisma.ingredient.findMany({
            where: {
                name: { in: names }
            },
            include: { category: true }
        });

        // Return a map of name to id along with any needed metadata
        return ingredients.map(ing => ({
            id: ing.id,
            name: ing.name,
            metric: ing.metric,
            category: ing.category?.name
        }));
    } catch (error) {
        console.error('Failed to fetch defrosting presets:', error);
        return [];
    }
}

// ----------------------------------------------------
// AIR-TIGHT PREP RULES CRUD
// ----------------------------------------------------

export async function getAirTightRules() {
    try {
        const rules = await (prisma as any).prepRule.findMany({
            include: { ingredient: { include: { category: true } } }
        });
        return rules;
    } catch (error) {
        console.error('getAirTightRules error:', error);
        return [];
    }
}

export async function createOrUpdatePrepRule(data: { ingredientId: string, ruleType: string, activeDays: number[], calculationMode: string, fixedAmount: number | null, coverageDays: number[], emergencyDays: number, emergencyThreshold: number, triggerThreshold?: number | null }) {
    try {
        const existing = await (prisma as any).prepRule.findFirst({
            where: { ingredientId: data.ingredientId, ruleType: data.ruleType }
        });

        if (existing) {
            await (prisma as any).prepRule.update({
                where: { id: existing.id },
                data: {
                    activeDays: data.activeDays,
                    calculationMode: data.calculationMode,
                    fixedAmount: data.fixedAmount,
                    coverageDays: data.coverageDays,
                    emergencyDays: data.emergencyDays,
                    emergencyThreshold: data.emergencyThreshold || 1.5,
                    triggerThreshold: data.triggerThreshold !== undefined ? data.triggerThreshold : null
                }
            });
        } else {
            await (prisma as any).prepRule.create({
                data: {
                    ingredientId: data.ingredientId,
                    ruleType: data.ruleType,
                    activeDays: data.activeDays,
                    calculationMode: data.calculationMode,
                    fixedAmount: data.fixedAmount,
                    coverageDays: data.coverageDays,
                    emergencyDays: data.emergencyDays,
                    emergencyThreshold: data.emergencyThreshold || 1.5,
                    triggerThreshold: data.triggerThreshold !== undefined ? data.triggerThreshold : null
                }
            });
        }
        revalidatePath('/[locale]/prep-schedule', 'page');
        return { success: true };
    } catch (error) {
        console.error('createOrUpdatePrepRule error:', error);
        return { success: false, error: 'Failed to create or update Prep Rule' };
    }
}

export async function applyRulesToCategory(categoryId: string, data: { activeDays: number[], calculationMode: string, fixedAmount: number | null, coverageDays: number[], triggerThreshold?: number | null }) {
    try {
        // Enforce cascading the rule application to all RAW/PREP/PROCESSED components within this category
        const ingredients = await prisma.ingredient.findMany({
            where: { categoryId: categoryId, type: { in: ['RAW', 'PREP', 'PROCESSED'] } }
        });

        for (const ing of ingredients) {
            const existing = await (prisma as any).prepRule.findFirst({
                where: { ingredientId: ing.id, ruleType: 'REGULAR' }
            });

            if (existing) {
                await (prisma as any).prepRule.update({
                    where: { id: existing.id },
                    data: {
                        activeDays: data.activeDays,
                        calculationMode: data.calculationMode,
                        fixedAmount: data.fixedAmount,
                        coverageDays: data.coverageDays,
                        triggerThreshold: data.triggerThreshold !== undefined ? data.triggerThreshold : null
                    }
                });
            } else {
                await (prisma as any).prepRule.create({
                    data: {
                        ingredientId: ing.id,
                        ruleType: 'REGULAR',
                        activeDays: data.activeDays,
                        calculationMode: data.calculationMode,
                        fixedAmount: data.fixedAmount,
                        coverageDays: data.coverageDays,
                        emergencyDays: 3,
                        emergencyThreshold: 1.5,
                        triggerThreshold: data.triggerThreshold !== undefined ? data.triggerThreshold : null
                    }
                });
            }
        }

        revalidatePath('/[locale]/prep-schedule', 'page');
        return { success: true };
    } catch (error) {
        console.error('applyRulesToCategory error:', error);
        return { success: false, error: 'Failed to apply rules to category' };
    }
}

export async function deleteAirTightRule(ruleId: string) {
    try {
        await (prisma as any).prepRule.delete({ where: { id: ruleId } });
        revalidatePath('/[locale]/prep-schedule', 'page');
        return { success: true };
    } catch (error) {
        console.error('deleteAirTightRule error:', error);
        return { success: false, error: 'Failed to delete Air-Tight rule' };
    }
}
