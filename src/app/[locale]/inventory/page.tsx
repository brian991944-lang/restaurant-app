'use client';

import { Search, Plus, Filter, Calendar, Settings, Pencil, Trash2, Upload, Minus, Check, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { useAdmin } from '@/components/AdminContext';
import Papa from 'papaparse';
import AddIngredientModal from '@/components/modals/AddIngredientModal';
import InventarioBoxes from './InventarioBoxes';
import ConteoSheet from './ConteoSheet';
import VentasHoy from './VentasHoy';
import ManageOptionsModal from '@/components/modals/ManageOptionsModal';
import RecipeBuilderModal from '@/components/modals/RecipeBuilderModal';
import AdjustStockModal from '@/components/modals/AdjustStockModal';
import { getCategories, getInventory, addCategory, editCategory, deleteCategory, addIngredient, editIngredient, deleteIngredient, bulkAddIngredients, logWaste, logInventoryAdjustment, setUnfrozenQuantityAction, getProviders, addProvider, editProvider, deleteProvider } from '@/app/actions/inventory';
import { getPrepUsers } from '@/app/actions/users';
import { syncCloverSales, getLastSyncTime } from '@/app/actions/clover';
import { getDropdownOptions } from '@/app/actions/dropdownOptions';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { getConversionFactor } from '@/lib/conversion';

interface Ingredient {
    id: string;
    name: string;
    parentId?: string | null;
    provider?: any;
    providerName?: string;
    initialQty?: number;
    portionWeightG?: number;
    rawName?: string;
    nameEs?: string | null;
    autoTranslate?: boolean;
    category: string;
    rawCategory?: string;
    categoryNameEs?: string | null;
    type: 'RAW' | 'PROCESSED' | 'PREP_RECIPE';
    total: number;
    metric: string;
    yieldPercent: number;
    status: 'GOOD' | 'LOW' | 'OUT';
    currentPrice: number;
    parent?: any;
    calculatedCost?: number;
    cloverId?: string | null;
    posSoldToday?: number;
    unfrozenQuantity?: number;
    trackFreezerStatus?: boolean;
    trackMode?: string;
    cleaningMode?: boolean;
    isPacked?: boolean;
    unitsPerPack?: number;
    packUnit?: string;
    packsInBox?: number | null;
    totalBoxPrice?: number | null;
    isActive?: boolean;
    nestDepth?: number;
    crossGroupParent?: any;
}

const MOCK_INVENTORY: Ingredient[] = [
    { id: '1', name: 'Raw Shrimp', category: 'Seafood', type: 'RAW', total: 12, metric: 'kg', yieldPercent: 80, status: 'GOOD', currentPrice: 15.0 },
    { id: '2', name: 'Octopus (Pulpo)', category: 'Seafood', type: 'RAW', total: 2.5, metric: 'kg', yieldPercent: 85, status: 'LOW', currentPrice: 20.0 },
    { id: '3', name: 'Purple Corn', category: 'Dry Goods', type: 'RAW', total: 0.5, metric: 'kg', yieldPercent: 95, status: 'OUT', currentPrice: 2.5 },
    { id: '4', name: 'Chicha Base', category: 'Prep', type: 'PROCESSED', total: 15, metric: 'L', yieldPercent: 100, status: 'GOOD', currentPrice: 0 },
    { id: '5', name: 'Ceviche Marinade', category: 'Prep', type: 'PROCESSED', total: 1.2, metric: 'L', yieldPercent: 98, status: 'LOW', currentPrice: 0 },
];

interface ProductionSchedule {
    id: string;
    name: string;
    targetAmount: number;
    metric: string;
    nextProductionDate: string;
}

const MOCK_PRODUCTION: ProductionSchedule[] = [
    { id: '1', name: 'Chicha Base', targetAmount: 20, metric: 'L', nextProductionDate: '2026-02-21' },
    { id: '2', name: 'Ceviche Marinade', targetAmount: 8, metric: 'L', nextProductionDate: '2026-02-20' },
    { id: '3', name: 'Octopus (Pulpo) Thawing', targetAmount: 3, metric: 'kg', nextProductionDate: '2026-02-20' },
];

export default function InventoryPage() {
    const { isAdmin } = useAdmin();
    const [activeTab, setActiveTab] = useState<'BOXES' | 'ALL' | 'ALL_INGREDIENTS' | 'CONTAR' | 'MAPA' | 'VENTAS' | 'CATEGORIES' | 'PRODUCTION' | 'PREP_RECIPES'>('CONTAR');
    const tInventario = useTranslations('Inventario');
    const [boxSearch, setBoxSearch] = useState('');
    const [boxGroups, setBoxGroups] = useState<number | null>(null);
    const [categoryTab, setCategoryTab] = useState<'CATEGORIES' | 'PROVEEDORES'>('CATEGORIES');
    const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set());
    const [expandedProviders, setExpandedProviders] = useState<Set<string>>(new Set());

    const toggleCategoryExpand = (id: string) => {
        setExpandedCategories(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const toggleProviderExpand = (id: string) => {
        setExpandedProviders(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };
    const [overviewTab, setOverviewTab] = useState<'PIVOT' | 'FREEZER'>('PIVOT');
    const [pivotCategoryFilter, setPivotCategoryFilter] = useState('');
    const [pivotIngredientFilter, setPivotIngredientFilter] = useState('');
    const [allIngredientsCategoryFilter, setAllIngredientsCategoryFilter] = useState('');
    const [allIngredientsNameFilter, setAllIngredientsNameFilter] = useState('');
    const [allIngredientsTypeFilter, setAllIngredientsTypeFilter] = useState<'ALL' | 'PARENT' | 'CHILD'>('ALL');
    const [prepRecipeNameFilter, setPrepRecipeNameFilter] = useState('');

    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [isRecipeModalOpen, setIsRecipeModalOpen] = useState(false);
    const [editingIngredient, setEditingIngredient] = useState<any>(null);
    const [adjustingIngredient, setAdjustingIngredient] = useState<any>(null);
    const [isManageOptionsOpen, setIsManageOptionsOpen] = useState(false);
    const t = useTranslations('Inventory');
    const tOptions = useTranslations('Options');
    const locale = useLocale();
    const router = useRouter();
    const [schedules, setSchedules] = useState<ProductionSchedule[]>(MOCK_PRODUCTION);

    const [dbIngredients, setDbIngredients] = useState<any[]>([]);
    const [dbCategories, setDbCategories] = useState<any[]>([]);
    const [dbProviders, setDbProviders] = useState<any[]>([]);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const [isUploading, setIsUploading] = useState(false);
    const [isSyncing, setIsSyncing] = useState(false);
    const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
    const [wastes, setWastes] = useState<Record<string, string>>({});

    // Inventory adjustments state
    const [prepUsers, setPrepUsers] = useState<any[]>([]);
    const [adjustments, setAdjustments] = useState<Record<string, number>>({});
    const [confirmingAdjust, setConfirmingAdjust] = useState<string | null>(null);
    const [adjustCook, setAdjustCook] = useState<string>('');
    const [draftUnfrozen, setDraftUnfrozen] = useState<Record<string, number>>({});

    useEffect(() => {
        loadData();
    }, []);

    const loadData = async () => {
        const [invRes, catRes, provRes, syncRes, usersRes] = await Promise.all([getInventory({ includeInactive: true }), getCategories('INGREDIENT'), getProviders(), getLastSyncTime(), getPrepUsers()]);
        setDbIngredients(invRes);
        setDbCategories(catRes);
        setDbProviders(provRes);
        setLastSyncTime(syncRes);
        setPrepUsers(usersRes);
    };

    const handleSyncClover = async () => {
        setIsSyncing(true);
        const res = await syncCloverSales();
        if (res.success) {
            alert(t('clover_sync_success', { count: res.count ?? 0 }));
            loadData();
        } else {
            alert(t('clover_sync_failed'));
        }
        setIsSyncing(false);
    };

    const handleWasteSubmit = async (id: string) => {
        const qty = parseFloat(wastes[id]);
        if (!qty || qty <= 0) return;

        const res = await logWaste(id, Math.abs(qty));
        if (res.success) {
            setWastes(prev => ({ ...prev, [id]: '' }));
            loadData();
        } else {
            alert(t('err_log_waste'));
        }
    };

    const handleAdjustChange = (item: Ingredient, delta: number) => {
        setAdjustments(prev => {
            const current = prev[item.id] || 0;
            return { ...prev, [item.id]: current + delta };
        });
    };

    const handleConfirmAdjustSubmit = async (item: Ingredient) => {
        if (!adjustCook) {
            alert(t('err_select_cook'));
            return;
        }
        const delta = adjustments[item.id] || 0;
        if (delta === 0) {
            setConfirmingAdjust(null);
            return;
        }

        const res = await logInventoryAdjustment(item.id, delta, adjustCook);
        if (res.success) {
            setAdjustments(prev => ({ ...prev, [item.id]: 0 }));
            setConfirmingAdjust(null);
            setAdjustCook('');
            loadData();
        } else {
            alert(res.error || t('err_adjust_inventory'));
        }
    };

    const handleConfirmUnfrozen = async (item: Ingredient) => {
        const draftValue = draftUnfrozen[item.id];
        if (draftValue === undefined) return;

        const res = await setUnfrozenQuantityAction(item.id, draftValue);
        if (res.success) {
            setDraftUnfrozen(prev => {
                const next = { ...prev };
                delete next[item.id];
                return next;
            });
            await loadData();
            router.refresh();
        } else {
            alert(res.error || t('err_update_unfrozen'));
        }
    };

    const handleSaveIngredient = async (data: any) => {
        setIsAddModalOpen(false);
        let res;
        if (editingIngredient) {
            res = await editIngredient(editingIngredient.id, data);
            setEditingIngredient(null);
        } else {
            res = await addIngredient(data);
        }

        if (res.success) {
            loadData();
        } else {
            alert(res.error || t('err_save_ingredient'));
        }
    };

    const handleAdjustStock = async (data: { type: 'ADD' | 'REMOVE', amount: number, notes: string }) => {
        if (!adjustingIngredient) return;
        const multiplier = adjustingIngredient.isPacked ? (adjustingIngredient.unitsPerPack || 1) : 1;
        const actualQty = data.type === 'ADD' ? (data.amount * multiplier) : -(data.amount * multiplier);

        const res = await logInventoryAdjustment(adjustingIngredient.id, actualQty, "Admin_Override");
        if (res.success) {
            setAdjustingIngredient(null);
            loadData();
        } else {
            alert(res.error || t('err_adjust_stock'));
        }
    };

    const handleDeleteIngredient = async (id: string) => {
        if (!confirm(t('confirm_delete_ingredient'))) return;
        const res = await deleteIngredient(id);
        if (res.success) {
            loadData();
        } else {
            alert(res.error || t('err_delete_ingredient'));
        }
    };

    const handleDeleteCategory = async (id: string) => {
        if (!confirm(t('confirm_delete_category'))) return;
        const res = await deleteCategory(id);
        if (res.success) {
            loadData();
        } else {
            alert(res.error || t('err_delete_category'));
        }
    };

    const handleEditCategory = async (id: string, oldName: string) => {
        const name = prompt(t('prompt_new_name'), oldName);
        if (!name || name === oldName) return;
        const res = await editCategory(id, name);
        if (res.success) {
            loadData();
        } else {
            alert(res.error || t('err_edit_category'));
        }
    };

    const handleAddProvider = async () => {
        const name = prompt(t('prompt_provider_name'));
        if (!name) return;
        await addProvider(name);
        loadData();
    };

    const handleEditProvider = async (id: string, oldName: string) => {
        const name = prompt(t('prompt_new_name'), oldName);
        if (!name || name === oldName) return;
        await editProvider(id, name);
        loadData();
    };

    const handleDeleteProvider = async (id: string) => {
        if (!confirm(t('confirm_delete_provider'))) return;
        await deleteProvider(id);
        loadData();
    };

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setIsUploading(true);
        Papa.parse(file, {
            header: true,
            skipEmptyLines: true,
            complete: async (results) => {
                const data = results.data as any[];
                const formattedData = data.map(item => {
                    let rawType = (item.type || item.Type || 'RAW').toString().toUpperCase();
                    let finalType = 'RAW';
                    if (rawType.includes('PROCESS') || rawType === 'PROCESSED') finalType = 'PROCESSED';
                    else if (rawType === 'RAW') finalType = 'RAW';
                    else finalType = rawType; // fallback if they defined custom types

                    return {
                        name: item.name || item.Name,
                        categoryName: item.categoryName || item.Category || 'Uncategorized',
                        providerName: item.providerName || item.Provider || '',
                        type: finalType,
                        metric: item.metric || item.Metric || 'units',
                        initialQty: parseFloat(item.initialQty || item.Qty || item.Quantity || 0),
                        yieldPercent: parseFloat(item.yieldPercent || item.Yield || 100),
                    };
                }).filter(item => item.name); // basic validation

                if (formattedData.length > 0) {
                    const res = await bulkAddIngredients(formattedData);
                    if (res?.success) {
                        alert(t('csv_import_success', { count: res.count ?? 0 }));
                        loadData();
                    } else {
                        alert(t('csv_import_error'));
                    }
                } else {
                    alert(t('csv_no_valid'));
                }
                setIsUploading(false);
                if (fileInputRef.current) fileInputRef.current.value = '';
            },
            error: (error: any) => {
                console.error(error);
                alert(t('csv_parse_failed'));
                setIsUploading(false);
                if (fileInputRef.current) fileInputRef.current.value = '';
            }
        });
    };

    const resolveCost = (item: any, visited = new Set<string>()): number => {
        if (!item) return 0;
        if (visited.has(item.id)) return 0;
        const newVisited = new Set(visited);
        newVisited.add(item.id);

        if (item.type === 'RAW') {
            return item.currentPrice || 0;
        }
        if (item.type === 'PROCESSED') {
            if (item.metric?.toLowerCase() === 'units') return item.currentPrice || 0;
            const parent = dbIngredients?.find(dbI => dbI?.id === item.parent?.id) || item.parent;
            const parentCost = parent ? resolveCost(parent, newVisited) : (item.currentPrice || 0);
            return parentCost / Math.max(0.01, ((item.yieldPercent || 100) / 100));
        }
        if (item.type === 'PREP_RECIPE') {
            return (item.currentPrice || 0) / Math.max(0.01, ((item.yieldPercent || 100) / 100));
        }
        return item.currentPrice || 0;
    };

    const mappedInventory: Ingredient[] = dbIngredients.map(item => ({
        id: item.id,
        name: locale === 'es' && item.nameEs ? item.nameEs : item.name,
        rawName: item.name,
        nameEs: item.nameEs,
        autoTranslate: item.autoTranslate,
        category: locale === 'es' && item.category?.nameEs ? item.category.nameEs : (item.category?.name || tInventario('uncategorized')),
        rawCategory: item.category?.name || 'Uncategorized',
        categoryNameEs: item.category?.nameEs,
        type: item.type as any,
        total: (item.inventory?.frozenQty || 0) + (item.inventory?.thawingQty || 0),
        metric: item.metric || 'units',
        yieldPercent: item.yieldPercent,
        status: ((item.inventory?.frozenQty || 0) + (item.inventory?.thawingQty || 0)) > 5 ? 'GOOD' : (((item.inventory?.frozenQty || 0) + (item.inventory?.thawingQty || 0)) > 0 ? 'LOW' : 'OUT'),
        currentPrice: item.currentPrice || 0,
        parent: item.parent,
        parentId: item.parentId,
        provider: item.provider,
        providerName: item.provider?.name,
        initialQty: (item.inventory?.frozenQty || 0) + (item.inventory?.thawingQty || 0),
        portionWeightG: item.portionWeightG,
        cloverId: item.cloverId,
        // Clover and Toast sales today, net of Toast voids.
        posSoldToday: item.transactions?.reduce(
            (sum: number, tx: any) => sum + (tx.type === 'SALES_REVERSAL_TOAST' ? -tx.qty : tx.qty), 0
        ) || 0,
        inventory: item.inventory,
        unfrozenQuantity: item.inventory?.thawingQty || 0,
        trackFreezerStatus: item.trackFreezerStatus || false,
        allowNegativeStock: item.allowNegativeStock || false,
        trackMode: item.trackMode || 'COUNT',
        cleaningMode: item.cleaningMode === true,
        isPacked: item.isPacked || false,
        unitsPerPack: item.unitsPerPack || 1,
        packUnit: item.packUnit || 'Units',
        packsInBox: item.packsInBox,
        totalBoxPrice: item.totalBoxPrice,
        composedOf: item.composedOf || [],
        isActive: item.isActive !== false,
        calculatedCost: resolveCost(item)
    }));

    const filteredInventory = mappedInventory.filter(item => true /* all */);

    // Group by the raw (English) category name so distinct categories whose
    // localized labels collide (e.g. "Meat & Poultry" with nameEs "Carnes" vs.
    // a category literally named "Carnes") don't merge; section headers still
    // show the localized name.
    const groupedInventory = filteredInventory.reduce((acc, item) => {
        const key = item.rawCategory || item.category;
        if (!acc[key]) acc[key] = [];
        acc[key].push(item);
        return acc;
    }, {} as Record<string, Ingredient[]>);

    const getStatusColor = (status: string) => {
        if (status === 'GOOD') return 'var(--success)';
        if (status === 'LOW') return 'var(--warning)';
        return 'var(--danger)';
    };

    // Absent key = show the raw name. Most values here are user-created category
    // names, which are already in the user's language and were never meant to be
    // translated; `has` asks instead of provoking a MISSING_MESSAGE error.
    const getOptName = (name: string) => {
        if (!name) return name;
        return tOptions.has(name as any) ? tOptions(name as any) : name;
    };

    const formatDisplayQty = (item: any, rawTotal: number) => {
        if (!rawTotal && rawTotal !== 0) return '';
        if (item.isPacked) {
            let qty = rawTotal;
            if (item.metric && item.packUnit && item.metric.toLowerCase() !== item.packUnit.toLowerCase()) {
                const factor = getConversionFactor(item.metric, item.packUnit);
                if (factor) qty = qty * factor;
            }
            const packs = qty / (item.unitsPerPack || 1);
            return Math.round(packs).toString();
        } else {
            return Number(rawTotal.toFixed(2)).toString();
        }
    };

    const getDisplayMetric = (item: any) => {
        if (item.isPacked) return locale === 'es' ? 'Bolsas' : 'Packs';
        if (item.type === 'PROCESSED' && item.isPortioned) return locale === 'es' ? 'Porciones' : 'Portions';
        return getOptName(item.metric);
    };

    const renderIngredientBox = (item: Ingredient) => {
        const adj = adjustments[item.id] || 0;
        const totalWithAdj = item.total + adj;

        return (
            <div key={item.id} className="glass-panel" style={{ width: '100%', padding: '1.25rem 1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                    <h3 style={{ fontSize: '1.2rem', fontWeight: 600, margin: 0 }}>{item.name}</h3>
                    {item.type === 'PROCESSED' && item.parent && (
                        <span style={{ fontSize: '0.85rem', color: 'var(--accent-primary)', marginTop: '0.2rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            ↳ Formed from: <strong>{item.parent.name}</strong>
                        </span>
                    )}
                    {(item as any).provider?.name && (
                        <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>{(item as any).provider.name}</span>
                    )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <button
                        onClick={(e) => { e.stopPropagation(); setAdjustingIngredient(item); }}
                        style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem', borderRadius: '6px', background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', transition: 'all 0.2s' }}
                        onMouseOver={(e) => e.currentTarget.style.color = 'var(--text-primary)'}
                        onMouseOut={(e) => e.currentTarget.style.color = 'var(--text-secondary)'}
                    >
                        {locale === 'es' ? 'Ajustar' : 'Adjust'}
                    </button>
                    {/* Read-Only mode: manual adjustments disabled per strict DB policy */}

                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem' }}>
                        {item.isPacked ? (
                            <>
                                <div style={{ fontSize: '1.75rem', fontWeight: 700, lineHeight: 1, color: adj !== 0 ? 'var(--accent-primary)' : 'inherit' }}>
                                    {adj !== 0 ? formatDisplayQty(item, totalWithAdj) : formatDisplayQty(item, item.total)}
                                </div>
                                <div style={{ color: 'var(--text-secondary)', fontSize: '1.1rem', fontWeight: 500 }}>
                                    {getDisplayMetric(item)} <span style={{ fontSize: '0.85rem', opacity: 0.8 }}>({locale === 'es' ? 'Total de' : 'Total of'} {adj !== 0 ? Number(totalWithAdj.toFixed(2)) : Number(item.total.toFixed(2))} {getOptName(item.metric)})</span>
                                </div>
                            </>
                        ) : (
                            <>
                                <div style={{ fontSize: '1.75rem', fontWeight: 700, lineHeight: 1, color: adj !== 0 ? 'var(--accent-primary)' : 'inherit' }}>{adj !== 0 ? formatDisplayQty(item, totalWithAdj) : formatDisplayQty(item, item.total)}</div>
                                <div style={{ color: 'var(--text-secondary)', fontSize: '1.1rem', fontWeight: 500 }}>{getDisplayMetric(item)}</div>
                            </>
                        )}
                    </div>
                </div>
            </div>
        );
    };

    // Pivot view: RAW ingredient as anchor row, its PROCESSED (portioned) forms nested
    // beneath in blue, and standalone PREP_RECIPE bases (Pesto, Fondos, etc.) in yellow.
    // This replaces the old separate Ingredientes Crudos / Alimentos Procesados / Ingredient
    // Relationships tabs with one combined view for shopping-decision purposes.
    const renderPivot = (catFilter: string, ingFilter: string) => {
        let rawItems = filteredInventory.filter(i => i.type === 'RAW');
        let prepItems = filteredInventory.filter(i => i.type === 'PREP_RECIPE');

        if (catFilter) {
            rawItems = rawItems.filter(i => i.category === catFilter);
            prepItems = prepItems.filter(i => i.category === catFilter);
        }
        if (ingFilter) {
            rawItems = rawItems.filter(i => i.name === ingFilter);
            prepItems = prepItems.filter(i => i.name === ingFilter);
        }

        // Every loaded item renders exactly once: RAW and PREP_RECIPE anchors
        // carry their PROCESSED descendant chains (multi-level, visited-guarded).
        // A PROCESSED item not reachable from any anchor rendered in this pass
        // (parent missing, or its anchor filtered out) falls back to a top-level
        // row in its own category with a "↳ de:" note instead of vanishing.
        type PivotChild = { item: Ingredient; depth: number };
        type PivotRow = { anchor: Ingredient; children: PivotChild[]; crossParent?: any };

        const buildRow = (anchor: Ingredient, crossParent?: any): PivotRow => {
            const children: PivotChild[] = [];
            const visited = new Set<string>([anchor.id]);
            const walk = (parentId: string, depth: number) => {
                filteredInventory
                    .filter(c => c.type === 'PROCESSED' && (c as any).parent?.id === parentId)
                    .sort((a, b) => a.name.localeCompare(b.name, locale))
                    .forEach(c => {
                        if (visited.has(c.id)) return;
                        visited.add(c.id);
                        children.push({ item: c, depth });
                        walk(c.id, depth + 1);
                    });
            };
            walk(anchor.id, 1);
            return { anchor, children, crossParent };
        };

        const rawRows: PivotRow[] = rawItems.map(parent => buildRow(parent));
        const prepRows: PivotRow[] = prepItems.map(parent => buildRow(parent));

        const reachable = new Set<string>();
        [...rawRows, ...prepRows].forEach(r => r.children.forEach(c => reachable.add(c.item.id)));
        const unreachable = new Set(filteredInventory.filter(i => i.type === 'PROCESSED' && !reachable.has(i.id)).map(i => i.id));
        // Orphan roots: unreachable PROCESSED whose parent is not itself an
        // unreachable PROCESSED (those nest under their orphaned parent's row).
        let orphanItems = filteredInventory.filter(i =>
            unreachable.has(i.id) && !((i as any).parent && unreachable.has((i as any).parent.id))
        );
        if (catFilter) orphanItems = orphanItems.filter(i => i.category === catFilter);
        if (ingFilter) orphanItems = orphanItems.filter(i => i.name === ingFilter);
        const orphanRows: PivotRow[] = orphanItems.map(item => buildRow(item, (item as any).parent || null));

        const grouped: Record<string, { raws: PivotRow[]; preps: PivotRow[]; orphans: PivotRow[] }> = {};
        const groupFor = (cat: string) => (grouped[cat] = grouped[cat] || { raws: [], preps: [], orphans: [] });
        rawRows.forEach(row => groupFor(row.anchor.category).raws.push(row));
        prepRows.forEach(row => groupFor(row.anchor.category).preps.push(row));
        orphanRows.forEach(row => groupFor(row.anchor.category).orphans.push(row));

        const renderChildRow = ({ item: child, depth }: PivotChild) => (
            <div key={child.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: `0.8rem 1.5rem 0.8rem ${1.5 + depth * 1.5}rem`, borderBottom: '1px solid var(--border)', background: 'rgba(59, 130, 246, 0.08)', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span style={{ opacity: 0.6 }}>↳</span>
                    <span style={{ fontWeight: 500 }}>{child.name}</span>
                    <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#60a5fa', background: 'rgba(59,130,246,0.15)', padding: '0.15rem 0.5rem', borderRadius: '10px' }}>
                        {locale === 'es' ? 'PORCIONADO' : 'PORTIONED'}
                    </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
                    <span style={{ fontWeight: 600 }}>{formatDisplayQty(child, child.total)}</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{getDisplayMetric(child)}</span>
                </div>
            </div>
        );

        const sortedCategories = Object.keys(grouped).sort((a, b) => a.localeCompare(b, locale));

        if (sortedCategories.length === 0) {
            return <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{locale === 'es' ? 'No se encontraron ingredientes.' : 'No items found.'}</div>;
        }

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', marginTop: '1rem' }}>
                {sortedCategories.map(cat => {
                    const { raws, preps, orphans } = grouped[cat];
                    raws.sort((a, b) => a.anchor.name.localeCompare(b.anchor.name, locale));
                    preps.sort((a, b) => a.anchor.name.localeCompare(b.anchor.name, locale));
                    orphans.sort((a, b) => a.anchor.name.localeCompare(b.anchor.name, locale));

                    return (
                        <div key={cat} className="glass-panel" style={{ padding: 0, overflow: 'hidden' }}>
                            <div style={{ padding: '1rem 1.5rem', background: 'rgba(255,255,255,0.02)', borderBottom: '1px solid var(--border)' }}>
                                <h3 style={{ fontSize: '1.2rem', fontWeight: 600, margin: 0 }}>{getOptName(cat)}</h3>
                            </div>
                            <div>
                                {raws.map(({ anchor, children }) => (
                                    <div key={anchor.id}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem 1.5rem', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', gap: '0.5rem' }}>
                                            <div>
                                                <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>{anchor.name}</div>
                                                {(anchor as any).providerName && <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{(anchor as any).providerName}</div>}
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
                                                <span style={{ fontWeight: 700, fontSize: '1.2rem' }}>{formatDisplayQty(anchor, anchor.total)}</span>
                                                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{getDisplayMetric(anchor)}</span>
                                            </div>
                                        </div>
                                        {children.map(renderChildRow)}
                                    </div>
                                ))}
                                {orphans.map(({ anchor: item, children, crossParent }) => (
                                    <div key={item.id}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem 1.5rem', borderBottom: '1px solid var(--border)', background: 'rgba(59, 130, 246, 0.08)', flexWrap: 'wrap', gap: '0.5rem' }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                    <span style={{ fontWeight: 700 }}>{item.name}</span>
                                                    <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#60a5fa', background: 'rgba(59,130,246,0.15)', padding: '0.15rem 0.5rem', borderRadius: '10px' }}>
                                                        {locale === 'es' ? 'PORCIONADO' : 'PORTIONED'}
                                                    </span>
                                                </div>
                                                {crossParent && (
                                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                                                        {t('from_parent', { name: locale === 'es' && crossParent.nameEs ? crossParent.nameEs : crossParent.name })}
                                                    </div>
                                                )}
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
                                                <span style={{ fontWeight: 600 }}>{formatDisplayQty(item, item.total)}</span>
                                                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{getDisplayMetric(item)}</span>
                                            </div>
                                        </div>
                                        {children.map(renderChildRow)}
                                    </div>
                                ))}
                                {preps.map(({ anchor: item, children }) => (
                                    <div key={item.id}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem 1.5rem', borderBottom: '1px solid var(--border)', background: 'rgba(245, 158, 11, 0.10)', flexWrap: 'wrap', gap: '0.5rem' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                <span style={{ fontWeight: 700 }}>{item.name}</span>
                                                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#f59e0b', background: 'rgba(245,158,11,0.15)', padding: '0.15rem 0.5rem', borderRadius: '10px' }}>
                                                    {locale === 'es' ? 'PREPARADO' : 'PREP BASE'}
                                                </span>
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
                                                <span style={{ fontWeight: 700, fontSize: '1.1rem' }}>{formatDisplayQty(item, item.total)}</span>
                                                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{getDisplayMetric(item)}</span>
                                            </div>
                                        </div>
                                        {children.map(renderChildRow)}
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>

            {/* Command row: title + view switcher, search (Tarjetas only), actions */}
            <style>{`
                .inv-cmd { display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; }
                .inv-cmd-controls { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
                .inv-seg { display: inline-flex; gap: 2px; height: 34px; padding: 2px; border-radius: 8px; background: rgba(15,23,42,0.06); }
                .dark .inv-seg { background: rgba(255,255,255,0.08); }
                .inv-seg button { height: 30px; padding: 0 0.85rem; border: none; border-radius: 6px; background: transparent; color: var(--text-secondary);
                    font-size: 0.9rem; font-weight: 500; cursor: pointer; white-space: nowrap; }
                .inv-seg button.active { background: var(--bg-primary); color: var(--text-primary); box-shadow: 0 1px 2px rgba(15,23,42,0.15); }
                .dark .inv-seg button.active { background: #334155; }
                @media (max-width: 900px) {
                    .inv-cmd { flex-direction: column; align-items: flex-start; }
                }
            `}</style>
            <div className="inv-cmd">
                <div>
                    <h1 style={{ fontSize: '2rem', margin: 0 }}>{t('title')}</h1>
                    <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
                        {activeTab === 'BOXES' && boxGroups !== null
                            ? tInventario('headerCountGroups', { count: dbIngredients.length, groups: boxGroups })
                            : tInventario('headerCount', { count: dbIngredients.length })}
                    </p>
                </div>
                <div className="inv-cmd-controls">
                    <div className="inv-seg" role="tablist">
                        {[
                            { id: 'CONTAR', label: tInventario('tabList') },
                            { id: 'MAPA', label: tInventario('tabMap') },
                            { id: 'VENTAS', label: tInventario('tabSalesToday') },
                            ...(isAdmin ? [
                                { id: 'ALL_INGREDIENTS', label: tInventario('tabIngredients') },
                                { id: 'PREP_RECIPES', label: locale === 'es' ? 'Costeo de Receta' : 'Recipe Costing' },
                                { id: 'CATEGORIES', label: locale === 'es' ? 'Categorías y Proveedores' : 'Categories & Suppliers' }
                            ] : [])
                        ].map(tab => (
                            <button key={tab.id} role="tab" aria-selected={activeTab === tab.id} className={activeTab === tab.id ? 'active' : ''}
                                onClick={() => setActiveTab(tab.id as any)}>
                                {tab.label}
                            </button>
                        ))}
                    </div>
                    {activeTab === 'BOXES' && (
                        <input value={boxSearch} onChange={e => setBoxSearch(e.target.value)} placeholder={tInventario('search')}
                            style={{ width: '260px', maxWidth: '100%', height: '40px', padding: '0 0.75rem', borderRadius: '10px', border: '1px solid var(--border)',
                                background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: '1rem' }} />
                    )}
                    {activeTab === 'PREP_RECIPES' && (
                        <select
                            value={prepRecipeNameFilter}
                            onChange={(e) => setPrepRecipeNameFilter(e.target.value)}
                            style={{
                                padding: '0.6rem 1rem',
                                borderRadius: '8px',
                                fontSize: '0.9rem',
                                minHeight: '44px',
                                color: 'var(--text-primary)',
                                background: 'var(--bg-primary)',
                                border: '1px solid var(--border)',
                                cursor: 'pointer'
                            }}
                        >
                            <option value="">{locale === 'es' ? 'Todas las Recetas' : 'All Recipes'}</option>
                            {Array.from(new Set(filteredInventory.filter(i => i.type === 'PREP_RECIPE').map(i => i.name)))
                                .sort((a, b) => a.localeCompare(b, locale))
                                .map(name => (
                                    <option key={name} value={name}>{name}</option>
                                ))}
                        </select>
                    )}
                    {activeTab === 'ALL_INGREDIENTS' && (
                        <button className="btn-secondary" onClick={() => setIsManageOptionsOpen(true)} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', borderRadius: '8px', padding: '0.6rem 1rem', background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)' }}>
                            <Settings size={18} />
                            <span>{t('manage_options')}</span>
                        </button>
                    )}
                    <button className="btn-primary" onClick={() => {
                        if (activeTab === 'CATEGORIES') {
                            if (categoryTab === 'CATEGORIES') {
                                setIsManageOptionsOpen(true);
                            } else {
                                handleAddProvider();
                            }
                        } else if (activeTab === 'PREP_RECIPES') {
                            setEditingIngredient(null);
                            setIsRecipeModalOpen(true);
                        } else {
                            setEditingIngredient(null);
                            setIsAddModalOpen(true);
                        }
                    }} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', borderRadius: '8px', padding: '0.6rem 1rem' }}>
                        <Plus size={18} />
                        <span>{activeTab === 'PRODUCTION' ? t('add_production') : activeTab === 'PREP_RECIPES' ? (locale === 'es' ? 'Añadir Receta' : 'Add Prep Recipe') : activeTab === 'CATEGORIES' ? (categoryTab === 'CATEGORIES' ? (locale === 'es' ? 'Gestionar Categorías' : 'Manage Categories') : (locale === 'es' ? 'Añadir Proveedor' : 'Add Supplier')) : t('add_ingredient')}</span>
                    </button>
                </div>
            </div>

            {/* Main View */}
            {activeTab === 'BOXES' && (
                <InventarioBoxes
                    locale={locale === 'en' ? 'en' : 'es'}
                    reloadKey={dbIngredients}
                    search={boxSearch}
                    onCounts={c => setBoxGroups(c.groups)}
                    onEdit={!isAdmin ? undefined : rawId => {
                        const item = mappedInventory.find(i => i.id === rawId);
                        if (!item) return;
                        setEditingIngredient(item);
                        setIsAddModalOpen(true);
                    }}
                />
            )}

            {(activeTab === 'CONTAR' || activeTab === 'MAPA') && (
                <ConteoSheet locale={locale === 'en' ? 'en' : 'es'} isAdmin={isAdmin} view={activeTab === 'MAPA' ? 'MAP' : 'LIST'} />
            )}

            {activeTab === 'VENTAS' && (
                <VentasHoy locale={locale === 'en' ? 'en' : 'es'} isAdmin={isAdmin} />
            )}

            {activeTab === 'ALL' && (
                <div style={{ marginTop: '2.5rem', display: 'flex', flexDirection: 'column', gap: '2rem' }}>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', borderBottom: '1px solid var(--border)', paddingBottom: '1rem', marginBottom: '1rem' }}>
                        <button onClick={() => setOverviewTab('PIVOT')} className={overviewTab === 'PIVOT' ? 'btn-primary' : ''} style={{ padding: '0.75rem 2rem', fontSize: '1rem', fontWeight: 500, borderRadius: '8px', border: overviewTab === 'PIVOT' ? 'none' : '1px solid var(--glass-border)', color: overviewTab === 'PIVOT' ? 'white' : 'var(--text-secondary)' }}>{locale === 'es' ? 'Inventario' : 'Inventory'}</button>
                        <button onClick={() => setOverviewTab('FREEZER')} className={overviewTab === 'FREEZER' ? 'btn-primary' : ''} style={{ padding: '0.75rem 2rem', fontSize: '1rem', fontWeight: 500, borderRadius: '8px', border: overviewTab === 'FREEZER' ? 'none' : '1px solid var(--glass-border)', color: overviewTab === 'FREEZER' ? 'white' : 'var(--text-secondary)' }}>{t('freezer_control')}</button>
                    </div>

                    {lastSyncTime && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '0.5rem' }}>
                            <button onClick={handleSyncClover} disabled={isSyncing} className="btn-primary" style={{ padding: '0.6rem 1.2rem', fontSize: '0.9rem', borderRadius: '8px', background: '#1e3a8a', border: '1px solid var(--border)', color: 'white', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '0.5rem', transition: 'background 0.2s', cursor: isSyncing ? 'not-allowed' : 'pointer', boxShadow: '0 4px 12px rgba(0,0,0,0.2)' }} onMouseOver={(e) => { if (!isSyncing) e.currentTarget.style.background = '#1e40af'; }} onMouseOut={(e) => { if (!isSyncing) e.currentTarget.style.background = '#1e3a8a'; }}>
                                <RefreshCw size={16} className={isSyncing ? 'spin-anim' : ''} />
                                {isSyncing ? (locale === 'es' ? 'Actualizando...' : 'Syncing...') : (locale === 'es' ? 'Actualizar' : 'Sync Now')}
                            </button>
                            <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                                {locale === 'es' ? 'Última Actualización:' : 'Last Clover Sync:'} {new Date(lastSyncTime).toLocaleString()}
                            </span>
                        </div>
                    )}

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2rem', marginTop: '2rem', width: '100%', alignItems: 'flex-start' }}>
                        {overviewTab === 'FREEZER' && (
                            <div style={{ flex: 1, minWidth: '100%', display: 'flex', flexDirection: 'column', overflowX: 'auto' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', position: 'relative', zIndex: 60, marginBottom: '1.5rem' }}>
                                    <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>{t('freezer_control')}</h2>
                                    <p style={{ color: 'var(--text-secondary)', margin: '-0.5rem 0 0.5rem 0', fontSize: '0.9rem' }}>{t('freezer_control_desc')}</p>
                                </div>
                                <div className="glass-panel" style={{ padding: '0', overflowX: 'auto' }}>
                                    <table style={{ width: '100%', textAlign: 'left', borderCollapse: 'collapse', minWidth: '800px' }}>
                                        <thead>
                                            <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                                                <th style={{ padding: '1rem', fontWeight: 500 }}>{locale === 'es' ? 'Categoría' : 'Category'}</th>
                                                <th style={{ padding: '1rem', fontWeight: 500 }}>{locale === 'es' ? 'Nombre' : 'Name'}</th>
                                                <th style={{ padding: '1rem', fontWeight: 500, textAlign: 'center' }}>{locale === 'es' ? 'Stock Total' : 'Total Stock'}</th>
                                                <th style={{ padding: '1rem', fontWeight: 500, textAlign: 'center', color: '#60a5fa' }}>{locale === 'es' ? 'Congelado ❄️' : 'Frozen ❄️'}</th>
                                                <th style={{ padding: '1rem', fontWeight: 500, textAlign: 'center', color: 'var(--warning)' }}>{locale === 'es' ? 'Descongelado 🌡️' : 'Unfrozen 🌡️'}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(() => {
                                                const frozenItems = filteredInventory.filter(i => (i.type === 'PROCESSED' || i.type === 'PREP_RECIPE') && i.trackFreezerStatus);
                                                const grouped: Record<string, typeof frozenItems> = {};
                                                frozenItems.forEach(item => {
                                                    const catName = getOptName(item.category || 'Uncategorized');
                                                    if (!grouped[catName]) grouped[catName] = [];
                                                    grouped[catName].push(item);
                                                });

                                                return Object.keys(grouped)
                                                    .sort((a, b) => a.localeCompare(b))
                                                    .map(cat => {
                                                        const catItems = grouped[cat].sort((a, b) => a.name.localeCompare(b.name));
                                                        return catItems.map((item, index) => {
                                                            const baseUnfrozen = item.unfrozenQuantity || 0;
                                                            const draftVal = draftUnfrozen[item.id];
                                                            const hasDraft = draftVal !== undefined && draftVal !== baseUnfrozen;
                                                            const displayUnfrozen = draftVal !== undefined ? draftVal : baseUnfrozen;

                                                            const totalStock = item.total || 0;
                                                            const frozenAmt = Math.max(0, totalStock - displayUnfrozen);

                                                            return (
                                                                <tr key={item.id} style={{ borderBottom: '1px solid var(--border)', background: index % 2 === 0 ? 'transparent' : 'rgba(0,0,0,0.03)' }}>
                                                                    {index === 0 && (
                                                                        <td rowSpan={catItems.length} style={{ padding: '1rem', fontWeight: 600, verticalAlign: 'middle', width: '200px', borderRight: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                                                                            {cat}
                                                                        </td>
                                                                    )}
                                                                    <td style={{ padding: '1rem', fontWeight: 'bold' }}>
                                                                        {item.name}
                                                                        {item.providerName && <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 'normal' }}>{item.providerName}</span>}
                                                                    </td>
                                                                    <td style={{ padding: '1rem', textAlign: 'center', fontSize: '1.1rem', fontWeight: 600 }}>{totalStock} <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 'normal' }}>{item.metric}</span></td>
                                                                    <td style={{ padding: '1rem', textAlign: 'center', fontSize: '1.1rem', color: '#60a5fa', fontWeight: 600 }}>{frozenAmt}</td>
                                                                    <td style={{ padding: '1rem', textAlign: 'center' }}>
                                                                        <span style={{ fontWeight: 'bold', fontSize: '1.2rem', color: 'var(--warning)' }}>{baseUnfrozen}</span>
                                                                    </td>
                                                                </tr>
                                                            );
                                                        });
                                                    });
                                            })()}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}

                        {overviewTab === 'PIVOT' && (
                            <div style={{ flex: 1, minWidth: '350px', display: 'flex', flexDirection: 'column' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', position: 'relative', zIndex: 50, marginBottom: '1.5rem' }}>
                                    <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>{locale === 'es' ? 'Inventario' : 'Inventory'}</h2>
                                    <p style={{ color: 'var(--text-secondary)', margin: 0, fontSize: '0.9rem' }}>
                                        {locale === 'es'
                                            ? 'Crudo → Porcionado, y bases preparadas, en una sola vista.'
                                            : 'Raw → Portioned, and prepared bases, in one view.'}
                                    </p>
                                    <div style={{ display: 'flex', flexWrap: 'nowrap', gap: '1rem', width: '100%' }}>
                                        <SearchableSelect
                                            value={pivotCategoryFilter}
                                            onChange={(val) => {
                                                setPivotCategoryFilter(val);
                                                setPivotIngredientFilter('');
                                            }}
                                            placeholder={t('filter_categories')}
                                            options={[{ value: '', label: t('filter_categories') }, ...Array.from(new Set(filteredInventory.filter(i => i.type === 'RAW' || i.type === 'PREP_RECIPE').map(i => i.category))).sort((a, b) => a.localeCompare(b)).map(c => ({ value: c, label: getOptName(c) }))]}
                                            wrapperStyle={{ flex: 1, minWidth: '150px' }}
                                        />
                                        <SearchableSelect
                                            value={pivotIngredientFilter}
                                            onChange={(val) => setPivotIngredientFilter(val)}
                                            placeholder={t('filter_ingredients')}
                                            options={[{ value: '', label: t('filter_ingredients') }, ...Array.from(new Set(filteredInventory.filter(i => (i.type === 'RAW' || i.type === 'PREP_RECIPE') && (!pivotCategoryFilter || i.category === pivotCategoryFilter)).map(i => i.name))).sort((a, b) => a.localeCompare(b)).map(n => ({ value: n, label: n }))]}
                                            wrapperStyle={{ flex: 1, minWidth: '150px' }}
                                        />
                                    </div>
                                </div>
                                {renderPivot(pivotCategoryFilter, pivotIngredientFilter)}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* activeTab === PRODUCTION block removed temporarily or handled manually if it was still there */}

            {activeTab === 'PRODUCTION' && (
                <div className="glass-panel" style={{ padding: 0, overflow: 'hidden' }}>
                    <div style={{ padding: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                            <Calendar size={20} style={{ color: 'var(--accent-primary)' }} />
                            <h2 style={{ fontSize: '1.25rem', margin: 0 }}>Friday</h2>
                            <span style={{ color: 'var(--text-secondary)' }}>Feb 20, 2026</span>
                        </div>
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                        <thead>
                            <tr style={{ background: 'rgba(255,255,255,0.02)', borderBottom: '1px solid var(--border)' }}>
                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('name')}</th>
                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('to_produce')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {schedules.map((item, index) => (
                                <tr key={item.id} style={{
                                    borderBottom: index === schedules.length - 1 ? 'none' : '1px solid rgba(255,255,255,0.05)',
                                }}>
                                    <td style={{ padding: '1rem 1.5rem', fontWeight: 500 }}>{item.name}</td>
                                    <td style={{ padding: '1rem 1.5rem' }}>
                                        <div style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '0.5rem',
                                            padding: '0.4rem 0.8rem',
                                            borderRadius: '8px',
                                            background: `color-mix(in srgb, var(--accent-primary) 20%, transparent)`,
                                            color: 'var(--accent-primary)',
                                            fontWeight: 700,
                                            border: `1px solid color-mix(in srgb, var(--accent-primary) 30%, transparent)`
                                        }}>
                                            {item.targetAmount} {item.metric}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {activeTab === 'PREP_RECIPES' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
                    <div className="glass-panel" style={{ padding: 0, overflow: 'hidden' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                            <thead>
                                <tr style={{ background: 'rgba(255,255,255,0.02)', borderBottom: '1px solid var(--border)' }}>
                                    <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('recipe_name')}</th>
                                    <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('recipe_yield_batch')}</th>
                                    <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('recipe_cost_batch')}</th>
                                    <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('recipe_cost_unit')}</th>
                                    <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)', textAlign: 'right' }}>{t('actions')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(() => {
                                    let recipeRows = filteredInventory.filter(i => i.type === 'PREP_RECIPE');
                                    if (prepRecipeNameFilter) {
                                        recipeRows = recipeRows.filter(i => i.name === prepRecipeNameFilter);
                                    }

                                    if (recipeRows.length === 0) {
                                        return (
                                            <tr>
                                                <td colSpan={5} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                                    {locale === 'es' ? 'No se encontraron recetas.' : 'No prep recipes found. Click "Add Prep Recipe" to create one.'}
                                                </td>
                                            </tr>
                                        );
                                    }

                                    // Flat list sorted alphabetically by recipe name (A→Z).
                                    const sortedRows = [...recipeRows].sort((a: any, b: any) => a.name.localeCompare(b.name, locale));

                                    return sortedRows.map((item: any) => (
                                        <tr key={item.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                            <td style={{ padding: '1rem 1.5rem', fontWeight: 600 }}>{item.name}</td>
                                            <td style={{ padding: '1rem 1.5rem' }}>{item.portionWeightG || 1} {getOptName(item.metric)}</td>
                                            <td style={{ padding: '1rem 1.5rem', color: 'var(--success)' }}>${((item.calculatedCost || 0) * ((item.portionWeightG || 1) * (item.yieldPercent || 100) / 100)).toFixed(2)}</td>
                                            <td style={{ padding: '1rem 1.5rem', color: 'var(--text-secondary)' }}>${(item.calculatedCost || 0).toFixed(2)} / {getOptName(item.metric)}</td>
                                            <td style={{ padding: '1rem 1.5rem', textAlign: 'right' }}>
                                                <button onClick={(e) => { e.stopPropagation(); setAdjustingIngredient(item); }} style={{ color: 'var(--text-secondary)', padding: '0.25rem 0.5rem', fontSize: '0.9rem', fontWeight: 500, marginRight: '1rem', border: '1px solid var(--border)', borderRadius: '6px' }}>
                                                    {locale === 'es' ? 'Ajustar' : 'Adjust'}
                                                </button>
                                                <button onClick={() => { setEditingIngredient(item); setIsRecipeModalOpen(true); }} style={{ color: 'var(--accent-primary)', padding: '0.25rem 0.5rem', fontSize: '0.9rem', fontWeight: 500 }}>{t('edit')}</button>
                                                <button onClick={() => handleDeleteIngredient(item.id)} style={{ color: 'var(--danger)', padding: '0.25rem 0.5rem', fontSize: '0.9rem', fontWeight: 500, marginLeft: '1rem' }}>{t('delete')}</button>
                                            </td>
                                        </tr>
                                    ));
                                })()}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {activeTab === 'ALL_INGREDIENTS' && (
                <div style={{ marginTop: '2.5rem', display: 'flex', flexDirection: 'column', gap: '2rem' }}>

                    {/* Filters for ALL_INGREDIENTS */}
                    <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', background: 'rgba(255,255,255,0.02)', padding: '1rem', borderRadius: '12px', border: '1px solid var(--border)' }}>
                        <SearchableSelect
                            value={allIngredientsCategoryFilter}
                            onChange={(val) => {
                                setAllIngredientsCategoryFilter(val);
                                setAllIngredientsNameFilter('');
                            }}
                            placeholder={t('filter_categories')}
                            options={[{ value: '', label: t('filter_categories') }, ...Object.keys(groupedInventory).sort((a, b) => a.localeCompare(b)).map(c => ({ value: c, label: getOptName(groupedInventory[c][0]?.category || c) }))]}
                            wrapperStyle={{ flex: 1, minWidth: '200px' }}
                        />
                        <SearchableSelect
                            value={allIngredientsNameFilter}
                            onChange={(val) => setAllIngredientsNameFilter(val)}
                            placeholder={t('filter_ingredients')}
                            options={[{ value: '', label: t('filter_ingredients') }, ...Array.from(new Set(filteredInventory.filter(i => (!allIngredientsCategoryFilter || (i.rawCategory || i.category) === allIngredientsCategoryFilter) && (allIngredientsTypeFilter === 'ALL' || (allIngredientsTypeFilter === 'PARENT' ? !i.parent : i.parent))).map(i => i.name))).sort((a, b) => a.localeCompare(b)).map(n => ({ value: n, label: n }))]}
                            wrapperStyle={{ flex: 1, minWidth: '200px' }}
                        />
                        <SearchableSelect
                            value={allIngredientsTypeFilter}
                            onChange={(val) => setAllIngredientsTypeFilter(val as any)}
                            placeholder={t('filter_types')}
                            options={[
                                { value: 'ALL', label: t('type_filter_all') },
                                { value: 'PARENT', label: t('type_filter_parent') },
                                { value: 'CHILD', label: t('type_filter_child') }
                            ]}
                            wrapperStyle={{ flex: 1, minWidth: '200px' }}
                        />
                    </div>

                    {Object.entries(groupedInventory)
                        .filter(([category]) => !allIngredientsCategoryFilter || category === allIngredientsCategoryFilter)
                        .sort(([catA], [catB]) => catA.localeCompare(catB))
                        .map(([category, items]) => {
                            let filteredItems = items
                                .filter(i => !allIngredientsNameFilter || i.name === allIngredientsNameFilter)
                                .filter(i => allIngredientsTypeFilter === 'ALL' || (allIngredientsTypeFilter === 'PARENT' ? !i.parent : i.parent));

                            // 1. A row is top-level if it has no parent, or its parent is not
                            //    rendered in this group (cross-category orphan) — those must not
                            //    fake a nesting under an unrelated row.
                            const idsInGroup = new Set(filteredItems.map(i => i.id));
                            const topLevelItems = filteredItems.filter(i => !(i.parent && idsInGroup.has(i.parent.id)));
                            topLevelItems.sort((a, b) => a.name.localeCompare(b.name));

                            // 2. Walk each top-level row and insert its descendants directly
                            //    beneath it, following multi-level chains (RAW → PROCESSED → PREP)
                            //    so a child anchors under its parent even when the parent is
                            //    itself a child.
                            const finalSortedItems = [] as typeof items;
                            const visited = new Set<string>();
                            const pushWithDescendants = (item: Ingredient, depth: number) => {
                                if (visited.has(item.id)) return;
                                visited.add(item.id);
                                finalSortedItems.push({ ...item, nestDepth: depth, crossGroupParent: depth === 0 ? item.parent : null });
                                filteredItems
                                    .filter(c => c.parent?.id === item.id)
                                    .sort((a, b) => a.name.localeCompare(b.name))
                                    .forEach(c => pushWithDescendants(c, depth + 1));
                            };
                            topLevelItems.forEach(item => pushWithDescendants(item, 0));

                            filteredItems = finalSortedItems;

                            if (filteredItems.length === 0) return null;

                            return (
                                <div key={category} className="glass-panel" style={{ padding: 0, overflow: 'hidden' }}>
                                    <div style={{ padding: '1rem 1.5rem', background: 'rgba(255,255,255,0.02)', borderBottom: '1px solid var(--border)' }}>
                                        <h3 style={{ fontSize: '1.2rem', fontWeight: 600, margin: 0 }}>{getOptName(items[0]?.category || category)}</h3>
                                    </div>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                                        <thead>
                                            <tr style={{ borderBottom: '1px solid var(--border)' }}>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)', width: '120px' }}>{t('total')}</th>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('metric')}</th>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('name')}</th>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('type')}</th>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('yield_percent') || 'Yield %'}</th>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{locale === 'es' ? 'Merma %' : 'Waste %'}</th>
                                                <th style={{ padding: '1rem 1.5rem', fontWeight: 500, color: 'var(--text-secondary)', textAlign: 'right' }}>{t('actions')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredItems.map((item, index) => (
                                                <tr key={item.id} style={{
                                                    borderBottom: index === items.length - 1 ? 'none' : '1px solid rgba(255,255,255,0.05)',
                                                    transition: 'background 0.2s',
                                                }}
                                                    onMouseOver={(e) => e.currentTarget.style.background = 'rgba(255,255,255,0.02)'}
                                                    onMouseOut={(e) => e.currentTarget.style.background = 'transparent'}>
                                                    <td style={{ padding: '1rem 1.5rem' }}>
                                                        <div style={{
                                                            padding: '0.4rem 0.8rem',
                                                            borderRadius: '8px',
                                                            background: `color-mix(in srgb, ${getStatusColor(item.status)} 20%, transparent)`,
                                                            color: getStatusColor(item.status),
                                                            fontWeight: 700,
                                                            fontSize: '1.1rem',
                                                            border: `1px solid color-mix(in srgb, ${getStatusColor(item.status)} 30%, transparent)`,
                                                            display: 'inline-block'
                                                        }}>
                                                            {formatDisplayQty(item, item.total)}
                                                        </div>
                                                    </td>
                                                    <td style={{ padding: '1rem 1.5rem', color: 'var(--text-secondary)' }}>
                                                        <span style={{ background: 'rgba(255,255,255,0.1)', padding: '0.2rem 0.6rem', borderRadius: '6px', fontSize: '0.85rem' }}>
                                                            {getDisplayMetric(item)}
                                                        </span>
                                                    </td>
                                                    <td style={{ padding: '1rem 1.5rem', paddingLeft: item.nestDepth ? `calc(1.5rem + ${item.nestDepth * 24}px)` : '1.5rem', fontWeight: item.nestDepth ? 400 : 700, color: item.nestDepth ? 'var(--text-secondary)' : 'var(--text-primary)' }}>
                                                        {(item.nestDepth || 0) > 0 && <span style={{ marginRight: '8px', opacity: 0.5 }}>└</span>}
                                                        <span style={{ opacity: item.isActive === false ? 0.45 : 1 }}>{item.name}</span>
                                                        {item.isActive === false && (
                                                            <span style={{ marginLeft: '0.5rem', fontSize: '0.7rem', fontWeight: 700, color: 'var(--danger)', background: 'rgba(239,68,68,0.15)', padding: '0.15rem 0.5rem', borderRadius: '10px', verticalAlign: 'middle' }}>
                                                                {t('disabled_badge')}
                                                            </span>
                                                        )}
                                                        {item.crossGroupParent && (
                                                            <div style={{ fontSize: '0.75rem', fontWeight: 400, color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                                                                {t('from_parent', { name: locale === 'es' && item.crossGroupParent.nameEs ? item.crossGroupParent.nameEs : item.crossGroupParent.name })}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td style={{ padding: '1rem 1.5rem' }}>
                                                        <span style={{
                                                            padding: '0.2rem 0.6rem', borderRadius: '12px', fontSize: '0.75rem', fontWeight: 600,
                                                            background: item.type === 'RAW' ? 'rgba(59, 130, 246, 0.2)' : 'rgba(139, 92, 246, 0.2)',
                                                            color: item.type === 'RAW' ? 'var(--accent-primary)' : 'var(--accent-secondary)'
                                                        }}>
                                                            {getOptName(item.type)}
                                                        </span>
                                                    </td>
                                                    <td style={{ padding: '1rem 1.5rem', color: 'var(--text-secondary)' }}>
                                                        {item.yieldPercent ? `${item.yieldPercent}%` : '100%'}
                                                    </td>
                                                    <td style={{ padding: '1rem 1.5rem', color: 'var(--text-secondary)' }}>
                                                        {item.yieldPercent ? `${parseFloat((100 - (item.yieldPercent as number)).toFixed(2))}%` : '0%'}
                                                    </td>
                                                    <td style={{ padding: '1rem 1.5rem', textAlign: 'right' }}>
                                                        <button
                                                            onClick={(e) => { e.stopPropagation(); setAdjustingIngredient(item); }}
                                                            style={{
                                                                color: 'var(--text-secondary)',
                                                                padding: '0.25rem 0.5rem',
                                                                fontSize: '0.9rem',
                                                                fontWeight: 500,
                                                                marginRight: '1rem',
                                                                border: '1px solid var(--border)',
                                                                borderRadius: '6px'
                                                            }}
                                                        >
                                                            {locale === 'es' ? 'Ajustar' : 'Adjust'}
                                                        </button>
                                                        {item.type === 'RAW' && !item.parent && (
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    setEditingIngredient(item);
                                                                    setIsAddModalOpen(true);
                                                                }}
                                                                style={{
                                                                    marginRight: '0.8rem',
                                                                    color: 'var(--accent-primary)',
                                                                    background: 'rgba(59,130,246,0.1)',
                                                                    padding: '0.2rem 0.5rem',
                                                                    borderRadius: '6px',
                                                                    fontSize: '0.75rem'
                                                                }}
                                                                title={t('manage_source_title')}
                                                            >
                                                                {t('source_btn')}
                                                            </button>
                                                        )}
                                                        <button onClick={() => { setEditingIngredient(item); setIsAddModalOpen(true); }} style={{ color: 'var(--accent-primary)', padding: '0.25rem 0.5rem', fontSize: '0.9rem', fontWeight: 500 }}>
                                                            {t('edit')}
                                                        </button>
                                                        <button onClick={() => handleDeleteIngredient(item.id)} style={{ color: 'var(--danger)', padding: '0.25rem 0.5rem', fontSize: '0.9rem', fontWeight: 500, marginLeft: '1rem' }}>
                                                            {t('delete')}
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )
                        })}
                </div>
            )
            }

            {
                activeTab === 'CATEGORIES' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
                        <div style={{ display: 'flex', gap: '1rem', borderBottom: '1px solid var(--border)', paddingBottom: '1rem' }}>
                            <button onClick={() => setCategoryTab('CATEGORIES')} className={categoryTab === 'CATEGORIES' ? 'btn-primary' : ''} style={{ padding: '0.5rem 1.5rem', borderRadius: '8px', border: categoryTab === 'CATEGORIES' ? 'none' : '1px solid var(--glass-border)', color: categoryTab === 'CATEGORIES' ? 'white' : 'var(--text-secondary)' }}>{locale === 'es' ? 'Categorías' : 'Categories'}</button>
                            <button onClick={() => setCategoryTab('PROVEEDORES')} className={categoryTab === 'PROVEEDORES' ? 'btn-primary' : ''} style={{ padding: '0.5rem 1.5rem', borderRadius: '8px', border: categoryTab === 'PROVEEDORES' ? 'none' : '1px solid var(--glass-border)', color: categoryTab === 'PROVEEDORES' ? 'white' : 'var(--text-secondary)' }}>{locale === 'es' ? 'Proveedores' : 'Suppliers'}</button>
                        </div>

                        {categoryTab === 'CATEGORIES' && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(350px, 1fr))', gap: '2rem' }}>
                                {/* Render DB Categories grouped by department */}
                                {Object.entries(
                                    dbCategories.reduce((acc, cat) => {
                                        if (!acc[cat.department]) acc[cat.department] = [];
                                        acc[cat.department].push(cat);
                                        return acc;
                                    }, {} as Record<string, any[]>)
                                ).map(([dept, categoriesArray]) => {
                                    const categories = categoriesArray as any[];
                                    const deptColors = dept === 'FOOD' ? { bg: 'rgba(59, 130, 246, 0.2)', text: 'var(--accent-primary)' } :
                                        dept === 'DRINKS' ? { bg: 'rgba(245, 158, 11, 0.2)', text: 'var(--warning)' } :
                                            dept === 'CLEANING' ? { bg: 'rgba(16, 185, 129, 0.2)', text: 'var(--success)' } :
                                                { bg: 'rgba(255, 255, 255, 0.1)', text: 'var(--text-primary)' };
                                    return (
                                        <div key={dept} className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', padding: '1.5rem' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '1rem' }}>
                                                <h2 style={{ fontSize: '1.25rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                                    <span style={{
                                                        display: 'inline-block', width: '12px', height: '12px', borderRadius: '50%',
                                                        backgroundColor: deptColors.text, boxShadow: `0 0 8px ${deptColors.text}`
                                                    }}></span>
                                                    {dept}
                                                </h2>
                                                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('categories_count', { count: categories.length })}</span>
                                            </div>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                                {categories.sort((a, b) => a.name.localeCompare(b.name)).map((category: any) => {
                                                    const isExpanded = expandedCategories.has(category.id);
                                                    const categoryIngredients = filteredInventory.filter(i => i.rawCategory === category.name);
                                                    return (
                                                        <div key={category.id} style={{
                                                            display: 'flex', flexDirection: 'column',
                                                            background: 'rgba(0,0,0,0.2)', borderRadius: '8px',
                                                            border: '1px solid var(--border)',
                                                            overflow: 'hidden'
                                                        }}>
                                                            <div
                                                                onClick={() => toggleCategoryExpand(category.id)}
                                                                style={{
                                                                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                                                    padding: '0.75rem 1rem', cursor: 'pointer',
                                                                    background: isExpanded ? 'rgba(255,255,255,0.05)' : 'transparent',
                                                                    transition: 'background 0.2s'
                                                                }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                                                    <div style={{ color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }}>
                                                                        {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                                                                    </div>
                                                                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                        <span style={{ fontWeight: 500 }}>{category.name}</span>
                                                                        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('items_linked', { count: category._count.ingredients })}</span>
                                                                    </div>
                                                                </div>
                                                                <div style={{ display: 'flex', gap: '0.5rem', color: 'var(--text-secondary)' }} onClick={(e) => e.stopPropagation()}>
                                                                    <button onClick={() => handleEditCategory(category.id, category.name)} style={{ color: 'inherit', padding: '0.25rem' }} onMouseOver={(e) => e.currentTarget.style.color = 'var(--text-primary)'} onMouseOut={(e) => e.currentTarget.style.color = 'inherit'}><Pencil size={16} /></button>
                                                                    <button onClick={() => handleDeleteCategory(category.id)} style={{ color: 'var(--danger)', padding: '0.25rem' }}><Trash2 size={16} /></button>
                                                                </div>
                                                            </div>
                                                            {isExpanded && (
                                                                <div style={{ background: 'rgba(255,255,255,0.02)', borderTop: '1px solid var(--border)', padding: '1rem' }}>
                                                                    {categoryIngredients.length === 0 ? (
                                                                        <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', textAlign: 'center', padding: '1rem 0' }}>
                                                                            {locale === 'es' ? 'No hay ingredientes en esta categoría' : 'No ingredients in this category'}
                                                                        </div>
                                                                    ) : (
                                                                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.9rem' }}>
                                                                            <thead>
                                                                                <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                                                                                    <th style={{ padding: '0.5rem', fontWeight: 500 }}>{locale === 'es' ? 'Ingrediente' : 'Ingredient'}</th>
                                                                                    <th style={{ padding: '0.5rem', fontWeight: 500, textAlign: 'right' }}>{locale === 'es' ? 'Stock' : 'Stock'}</th>
                                                                                    <th style={{ padding: '0.5rem', fontWeight: 500 }}>{locale === 'es' ? 'Unidad' : 'Metric'}</th>
                                                                                </tr>
                                                                            </thead>
                                                                            <tbody>
                                                                                {categoryIngredients.sort((a, b) => a.name.localeCompare(b.name)).map(ing => (
                                                                                    <tr key={ing.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                                                                        <td style={{ padding: '0.5rem' }}>
                                                                                            <button
                                                                                                onClick={(e) => { e.stopPropagation(); setEditingIngredient(ing); setIsAddModalOpen(true); }}
                                                                                                style={{ color: 'var(--accent-primary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, fontWeight: 500, textAlign: 'left', textDecoration: 'none' }}
                                                                                                onMouseOver={(e) => e.currentTarget.style.textDecoration = 'underline'}
                                                                                                onMouseOut={(e) => e.currentTarget.style.textDecoration = 'none'}
                                                                                            >
                                                                                                <span style={{ opacity: ing.isActive === false ? 0.45 : 1 }}>{ing.name}</span>
                                                                                                {ing.isActive === false && (
                                                                                                    <span style={{ marginLeft: '0.5rem', fontSize: '0.7rem', fontWeight: 700, color: 'var(--danger)', background: 'rgba(239,68,68,0.15)', padding: '0.15rem 0.5rem', borderRadius: '10px' }}>
                                                                                                        {t('disabled_badge')}
                                                                                                    </span>
                                                                                                )}
                                                                                            </button>
                                                                                        </td>
                                                                                        <td style={{ padding: '0.5rem', textAlign: 'right', fontWeight: 600 }}>{ing.total}</td>
                                                                                        <td style={{ padding: '0.5rem', color: 'var(--text-secondary)' }}>{typeof getOptName === 'function' ? getOptName(ing.metric) : ing.metric}</td>
                                                                                    </tr>
                                                                                ))}
                                                                            </tbody>
                                                                        </table>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        {categoryTab === 'PROVEEDORES' && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(350px, 1fr))', gap: '2rem' }}>
                                <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', padding: '1.5rem', gridColumn: '1 / -1' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '1rem' }}>
                                        <h2 style={{ fontSize: '1.25rem', fontWeight: 600 }}>{locale === 'es' ? 'Lista de Proveedores' : 'Supplier List'}</h2>
                                        <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('providers_count', { count: dbProviders.length })}</span>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                        {dbProviders.sort((a, b) => a.name.localeCompare(b.name)).map((prov: any) => {
                                            const isExpanded = expandedProviders.has(prov.id);
                                            const providerIngredients = filteredInventory.filter(i => i.providerName === prov.name || i.provider?.name === prov.name);

                                            return (
                                                <div key={prov.id} style={{
                                                    display: 'flex', flexDirection: 'column',
                                                    background: 'rgba(0,0,0,0.2)', borderRadius: '8px',
                                                    border: '1px solid var(--border)',
                                                    overflow: 'hidden'
                                                }}>
                                                    <div
                                                        onClick={() => toggleProviderExpand(prov.id)}
                                                        style={{
                                                            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                                            padding: '0.75rem 1rem', cursor: 'pointer',
                                                            background: isExpanded ? 'rgba(255,255,255,0.05)' : 'transparent',
                                                            transition: 'background 0.2s'
                                                        }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                                            <div style={{ color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }}>
                                                                {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                                                            </div>
                                                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                <span style={{ fontWeight: 500 }}>{prov.name}</span>
                                                                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('items_linked', { count: prov._count?.ingredients || 0 })}</span>
                                                            </div>
                                                        </div>
                                                        <div style={{ display: 'flex', gap: '0.5rem', color: 'var(--text-secondary)' }} onClick={(e) => e.stopPropagation()}>
                                                            <button onClick={() => handleEditProvider(prov.id, prov.name)} style={{ color: 'inherit', padding: '0.25rem' }} onMouseOver={(e) => e.currentTarget.style.color = 'var(--text-primary)'} onMouseOut={(e) => e.currentTarget.style.color = 'inherit'}><Pencil size={16} /></button>
                                                            <button onClick={() => handleDeleteProvider(prov.id)} style={{ color: 'var(--danger)', padding: '0.25rem' }}><Trash2 size={16} /></button>
                                                        </div>
                                                    </div>

                                                    {isExpanded && (
                                                        <div style={{ background: 'rgba(255,255,255,0.02)', borderTop: '1px solid var(--border)', padding: '1rem' }}>
                                                            {providerIngredients.length === 0 ? (
                                                                <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', textAlign: 'center', padding: '1rem 0' }}>
                                                                    {locale === 'es' ? 'No hay ingredientes asignados a este proveedor' : 'No ingredients assigned to this provider'}
                                                                </div>
                                                            ) : (
                                                                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.9rem' }}>
                                                                    <thead>
                                                                        <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                                                                            <th style={{ padding: '0.5rem', fontWeight: 500 }}>{locale === 'es' ? 'Ingrediente' : 'Ingredient'}</th>
                                                                            <th style={{ padding: '0.5rem', fontWeight: 500, textAlign: 'right' }}>{locale === 'es' ? 'Stock' : 'Stock'}</th>
                                                                            <th style={{ padding: '0.5rem', fontWeight: 500 }}>{locale === 'es' ? 'Unidad' : 'Metric'}</th>
                                                                        </tr>
                                                                    </thead>
                                                                    <tbody>
                                                                        {providerIngredients.sort((a, b) => a.name.localeCompare(b.name)).map(ing => (
                                                                            <tr key={ing.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                                                                <td style={{ padding: '0.5rem' }}>
                                                                                    <button
                                                                                        onClick={(e) => { e.stopPropagation(); setEditingIngredient(ing); setIsAddModalOpen(true); }}
                                                                                        style={{ color: 'var(--accent-primary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, fontWeight: 500, textAlign: 'left', textDecoration: 'none' }}
                                                                                        onMouseOver={(e) => e.currentTarget.style.textDecoration = 'underline'}
                                                                                        onMouseOut={(e) => e.currentTarget.style.textDecoration = 'none'}
                                                                                    >
                                                                                        <span style={{ opacity: ing.isActive === false ? 0.45 : 1 }}>{ing.name}</span>
                                                                                        {ing.isActive === false && (
                                                                                            <span style={{ marginLeft: '0.5rem', fontSize: '0.7rem', fontWeight: 700, color: 'var(--danger)', background: 'rgba(239,68,68,0.15)', padding: '0.15rem 0.5rem', borderRadius: '10px' }}>
                                                                                                {t('disabled_badge')}
                                                                                            </span>
                                                                                        )}
                                                                                    </button>
                                                                                </td>
                                                                                <td style={{ padding: '0.5rem', textAlign: 'right', fontWeight: 600 }}>{ing.total}</td>
                                                                                <td style={{ padding: '0.5rem', color: 'var(--text-secondary)' }}>{typeof getOptName === 'function' ? getOptName(ing.metric) : ing.metric}</td>
                                                                            </tr>
                                                                        ))}
                                                                    </tbody>
                                                                </table>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                )
            }

            <AddIngredientModal
                isOpen={isAddModalOpen}
                onClose={() => {
                    setIsAddModalOpen(false);
                    setEditingIngredient(null);
                }}
                onSave={handleSaveIngredient}
                initialData={editingIngredient}
            />
            <ManageOptionsModal
                isOpen={isManageOptionsOpen}
                onClose={() => {
                    setIsManageOptionsOpen(false);
                    loadData();
                }}
            />

            {isRecipeModalOpen && (
                <RecipeBuilderModal
                    isOpen={isRecipeModalOpen}
                    onClose={() => {
                        setIsRecipeModalOpen(false);
                        setEditingIngredient(null);
                    }}
                    initialData={editingIngredient}
                    onSave={async () => {
                        setIsRecipeModalOpen(false);
                        setEditingIngredient(null);
                        loadData();
                    }}
                    dbIngredients={dbIngredients}
                />
            )}

            {adjustingIngredient && (
                <AdjustStockModal
                    ingredient={adjustingIngredient}
                    onClose={() => setAdjustingIngredient(null)}
                    onSave={handleAdjustStock}
                />
            )}
        </div >
    );
}
