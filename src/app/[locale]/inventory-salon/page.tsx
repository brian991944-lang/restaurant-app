'use client';

import { useState, useEffect, useCallback, Fragment } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, ClipboardCheck, Download, RefreshCw, Package, PackagePlus, Pencil, Plus, Tags, Trash2 } from 'lucide-react';
import { useAdmin } from '@/components/AdminContext';
import { fetchCloverItemsForSalon, importSalonDrinksFromClover, pushSalonItemToClover, syncSalonFromClover } from '@/app/actions/clover';
import {
    getSalonLiveStock, refreshSalonSales, updateSalonStock,
    getSalonGroups, createSalonGroup, renameSalonGroup, deleteSalonGroup
} from '@/app/actions/inventory';
import SalonAuditModal from './SalonAuditModal';
import SalonAddItemModal from './SalonAddItemModal';
import SalonTabs from './SalonTabs';
import SalonDeliveryModal from './SalonDeliveryModal';
import { salonTabOf, type SalonTab, type SalonView } from '@/lib/salon/tabs';
import SalonShoppingList from './SalonShoppingList';

type CloverResult = Awaited<ReturnType<typeof fetchCloverItemsForSalon>>;
type CloverItem = CloverResult['items'][number];
type SalonRow = Awaited<ReturnType<typeof getSalonLiveStock>>['rows'][number];
type ImportResult = Awaited<ReturnType<typeof importSalonDrinksFromClover>>;
type PushResult = Awaited<ReturnType<typeof pushSalonItemToClover>>;
type SyncResult = Awaited<ReturnType<typeof syncSalonFromClover>>;
type SalonGroupRow = Awaited<ReturnType<typeof getSalonGroups>>[number];

const NO_GROUP = 'Sin grupo';

interface Draft {
    name: string;
    salonGroup: string;
    /** One total per item: dining room and storage together. */
    qty: string;
    priceDollars: string;
    autoManage: boolean;
    /** When the count was taken (New York, datetime-local format). */
    countedAt: string;
    /** The live total the form opened with: changing it records a new count. */
    baseQty: number;
}

// Clover sends prices as integer cents; every price on this page goes through here.
const money = (cents: number | null | undefined) =>
    typeof cents === 'number' ? `$${(cents / 100).toFixed(2)}` : '—';

const num = (value: number | null | undefined) =>
    typeof value === 'number' ? String(value) : '—';

const TZ = 'America/New_York';
const LIVE_REFRESH_MS = 5 * 60 * 1000;

/** Now in New York as 'YYYY-MM-DDTHH:mm' — the value a datetime-local input takes. */
function nyNowLocal(): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(new Date());
    const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}T${String(Number(get('hour')) % 24).padStart(2, '0')}:${get('minute')}`;
}

const formatCountDate = (iso: string, locale: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

const formatTime = (iso: string, locale: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

/** What a row shows: live when the sales could be read, else the counted numbers. */
function shownStock(row: SalonRow) {
    const s = row.salonStock;
    if (!s) return null;
    return row.live ?? { tracked: false, front: s.qtyFront, bodega: s.qtyBodega, total: s.qtyFront + s.qtyBodega, sold: 0, countedAt: null };
}

/**
 * The Salón list with live stock. Loads, then asks the server to re-read
 * today's Toast sales if they are stale and redraws when it did; repeats every
 * few minutes while the page stays open (kitchen tablets), and redraws when
 * the app-wide auto-sync writes new sales.
 */
function useSalonLive() {
    const [rows, setRows] = useState<SalonRow[]>([]);
    const [salesUpdatedAt, setSalesUpdatedAt] = useState<string | null>(null);
    const [deductedAt, setDeductedAt] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async (quiet = false) => {
        if (!quiet) {
            setIsLoading(true);
            setError(null);
        }
        try {
            const result = await getSalonLiveStock();
            setRows(result.rows);
            setSalesUpdatedAt(result.salesUpdatedAt);
            setDeductedAt(result.deductedAt);
        } catch (e) {
            if (!quiet) setError(e instanceof Error ? e.message : String(e));
        } finally {
            if (!quiet) setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        // On the timer the list is redrawn even without new sales, so a count
        // saved on another device shows up too.
        const refresh = async (alwaysRedraw: boolean) => {
            const { synced } = await refreshSalonSales().catch(() => ({ synced: false }));
            if ((synced || alwaysRedraw) && !cancelled) await load(true);
        };
        void load().then(() => refresh(false));
        const timer = setInterval(() => { void refresh(true); }, LIVE_REFRESH_MS);
        const onSynced = () => { if (!cancelled) void load(true); };
        window.addEventListener('fusionista:synced', onSynced);
        return () => {
            cancelled = true;
            clearInterval(timer);
            window.removeEventListener('fusionista:synced', onSynced);
        };
    }, [load]);

    return { rows, salesUpdatedAt, deductedAt, isLoading, error, load };
}

/**
 * "Live from Toast" line above the tables: when today's sales were last read
 * and when the nightly deduction last took them off the stored stock.
 */
function LiveNote({ salesUpdatedAt, deductedAt }: { salesUpdatedAt: string | null; deductedAt: string | null }) {
    const t = useTranslations('SalonLive');
    const locale = useLocale();
    return (
        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
            {t('liveNote')}{' '}
            <span style={{ whiteSpace: 'nowrap' }}>
                {salesUpdatedAt ? t('salesAsOf', { time: formatTime(salesUpdatedAt, locale) }) : t('salesNotYet')}
            </span>
            <br />
            {deductedAt ? t('deductedOn', { date: formatCountDate(deductedAt, locale) }) : t('deductedNever')}
        </p>
    );
}

/**
 * Under an item's name: when it was last physically counted, and for a drink
 * Toast sells, what has sold since the stock was last brought up to date (the
 * last count or the last nightly deduction, whichever is later).
 */
function CountLine({ lastCountAt, live }: { lastCountAt: string | null; live: { tracked: boolean; sold: number; countedAt: string | null } }) {
    const t = useTranslations('SalonLive');
    const locale = useLocale();
    return (
        <div style={{ fontSize: '0.8rem', fontWeight: 400, color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
            {lastCountAt ? t('countedOn', { date: formatCountDate(lastCountAt, locale) }) : t('noCount')}
            {live.tracked && live.countedAt && (
                <> · {t('soldSince', { date: formatCountDate(live.countedAt, locale), count: live.sold })}</>
            )}
        </div>
    );
}

/** A stock figure: red when negative. */
const stockColor = (value: number) =>
    value < 0 ? 'var(--danger)' : undefined;

/**
 * The table scrolls inside its own box so the column titles can stay frozen
 * at the top, like a spreadsheet's first row.
 */
const tableBoxStyle: React.CSSProperties = { padding: '0', overflow: 'auto', maxHeight: '70vh' };

/** Frozen header cell: solid background, and the bottom line drawn as a shadow so it scrolls with it. */
const stickyHead: React.CSSProperties = {
    position: 'sticky', top: 0, zIndex: 2,
    background: 'var(--bg-secondary)',
    boxShadow: 'inset 0 -1px 0 var(--border)'
};

/** Rows bucketed by salonGroup for one tab; a missing stock row falls into "Sin grupo". */
function groupRows(rows: SalonRow[], tab: SalonView) {
    const grouped = new Map<string, SalonRow[]>();
    for (const row of rows) {
        const key = row.salonStock?.salonGroup || NO_GROUP;
        if (salonTabOf(key === NO_GROUP ? '' : key) !== tab) continue;
        const bucket = grouped.get(key);
        if (bucket) bucket.push(row);
        else grouped.set(key, [row]);
    }
    const groupNames = [...grouped.keys()].sort((a, b) => a.localeCompare(b, 'es'));
    return { grouped, groupNames };
}

/** What each Salón item has on hand now (live when Toast could be read), for the shopping list. */
const stockById = (rows: SalonRow[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const row of rows) {
        const shown = shownStock(row);
        if (shown) out[row.id] = shown.total;
    }
    return out;
};

/** How many items each tab holds. */
const tabCounts = (rows: SalonRow[]): Record<SalonTab, number> => ({
    drinks: rows.filter(r => salonTabOf(r.salonStock?.salonGroup) === 'drinks').length,
    kitchen: rows.filter(r => salonTabOf(r.salonStock?.salonGroup) === 'kitchen').length
});

// Tap-target sized for tablet use.
const inputStyle: React.CSSProperties = {
    padding: '0.7rem 0.9rem',
    minHeight: '52px',
    fontSize: '1.05rem',
    borderRadius: '8px',
    color: 'var(--text-primary)',
    background: 'var(--bg-primary)',
    border: '1px solid var(--border)',
    width: '100%'
};

function Field({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
    return (
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', flex: wide ? '1 1 240px' : '0 1 130px' }}>
            <span style={{ fontSize: '0.95rem', color: 'var(--text-secondary)', fontWeight: 500 }}>{label}</span>
            {children}
        </label>
    );
}

// Left-hand group label, spanning all of its group's rows.
const groupCellStyle: React.CSSProperties = {
    padding: '1rem 1.25rem',
    fontSize: '1.1rem',
    fontWeight: 700,
    color: 'var(--accent-primary)',
    verticalAlign: 'middle',
    whiteSpace: 'nowrap',
    borderRight: '1px solid var(--border)',
    background: 'rgba(255,255,255,0.02)'
};

function Badge({ label, tone }: { label: string; tone: 'success' | 'warning' | 'danger' }) {
    const color = `var(--${tone})`;
    return (
        <span style={{
            padding: '0.25rem 0.7rem',
            borderRadius: '12px',
            fontSize: '0.8rem',
            fontWeight: 600,
            whiteSpace: 'nowrap',
            color,
            background: `color-mix(in srgb, ${color} 18%, transparent)`,
            border: `1px solid color-mix(in srgb, ${color} 35%, transparent)`
        }}>
            {label}
        </span>
    );
}

/**
 * Manage the salón group list. Renames cascade to the items that use the group;
 * deletes are refused while any item still references it.
 */
function GroupsModal({ groups, onChanged, onClose }: {
    groups: SalonGroupRow[];
    onChanged: () => Promise<void>;
    onClose: () => void;
}) {
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [newName, setNewName] = useState('');
    const [busy, setBusy] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [addError, setAddError] = useState<string | null>(null);

    const nameFor = (g: SalonGroupRow) => drafts[g.id] ?? g.name;

    const run = async (key: string, fn: () => Promise<{ success: boolean; error?: string }>) => {
        setBusy(true);
        setErrors(prev => {
            const next = { ...prev };
            delete next[key];
            return next;
        });
        setAddError(null);
        try {
            const result = await fn();
            if (!result.success) {
                const message = result.error ?? 'No se pudo completar la acción.';
                if (key === 'new') setAddError(message);
                else setErrors(prev => ({ ...prev, [key]: message }));
                return false;
            }
            await onChanged();
            return true;
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            if (key === 'new') setAddError(message);
            else setErrors(prev => ({ ...prev, [key]: message }));
            return false;
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            onClick={() => { if (!busy) onClose(); }}
            style={{
                position: 'fixed', inset: 0, zIndex: 1000,
                background: 'rgba(0,0,0,0.5)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                padding: '1.5rem'
            }}
        >
            <div
                onClick={e => e.stopPropagation()}
                className="glass-panel"
                style={{ padding: '2rem', maxWidth: '620px', width: '100%', maxHeight: '85vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}
            >
                <h3 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    Categorías del salón
                </h3>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    {groups.length === 0 && (
                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>
                            Todavía no hay categorías.
                        </p>
                    )}

                    {groups.map(g => (
                        <div key={g.id} style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                                <input
                                    type="text"
                                    value={nameFor(g)}
                                    onChange={e => setDrafts(prev => ({ ...prev, [g.id]: e.target.value }))}
                                    style={{ ...inputStyle, flex: '1 1 220px', width: 'auto' }}
                                />
                                <button
                                    onClick={() => run(g.id, () => renameSalonGroup(g.id, nameFor(g)))}
                                    disabled={busy || nameFor(g).trim() === g.name}
                                    className="btn-primary"
                                    style={{
                                        borderRadius: '8px', padding: '0.7rem 1.2rem', minHeight: '52px',
                                        fontSize: '1rem', fontWeight: 600,
                                        opacity: busy || nameFor(g).trim() === g.name ? 0.5 : 1,
                                        cursor: busy || nameFor(g).trim() === g.name ? 'not-allowed' : 'pointer'
                                    }}
                                >
                                    Renombrar
                                </button>
                                <button
                                    onClick={() => run(g.id, () => deleteSalonGroup(g.id))}
                                    disabled={busy}
                                    style={{
                                        display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                                        borderRadius: '8px', padding: '0.7rem 1.1rem', minHeight: '52px',
                                        fontSize: '1rem', fontWeight: 600, color: 'var(--danger)',
                                        background: 'color-mix(in srgb, var(--danger) 10%, transparent)',
                                        border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)',
                                        cursor: busy ? 'not-allowed' : 'pointer'
                                    }}
                                >
                                    <Trash2 size={18} />
                                    <span>Borrar</span>
                                </button>
                            </div>
                            {errors[g.id] && (
                                <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{errors[g.id]}</p>
                            )}
                        </div>
                    ))}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', paddingTop: '1rem', borderTop: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <input
                            type="text"
                            value={newName}
                            onChange={e => setNewName(e.target.value)}
                            placeholder="Nueva categoría"
                            style={{ ...inputStyle, flex: '1 1 220px', width: 'auto' }}
                        />
                        <button
                            onClick={async () => {
                                const ok = await run('new', () => createSalonGroup(newName));
                                if (ok) setNewName('');
                            }}
                            disabled={busy || !newName.trim()}
                            className="btn-primary"
                            style={{
                                borderRadius: '8px', padding: '0.7rem 1.4rem', minHeight: '52px',
                                fontSize: '1rem', fontWeight: 600,
                                opacity: busy || !newName.trim() ? 0.5 : 1,
                                cursor: busy || !newName.trim() ? 'not-allowed' : 'pointer'
                            }}
                        >
                            Añadir
                        </button>
                    </div>
                    {addError && (
                        <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1rem' }}>{addError}</p>
                    )}
                </div>

                <button
                    onClick={onClose}
                    disabled={busy}
                    className="btn-secondary"
                    style={{
                        alignSelf: 'flex-start',
                        borderRadius: '8px', padding: '0.9rem 1.6rem', minHeight: '56px',
                        fontSize: '1.1rem', fontWeight: 600,
                        background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                        cursor: busy ? 'not-allowed' : 'pointer'
                    }}
                >
                    Cerrar
                </button>
            </div>
        </div>
    );
}

function AdminSalonView() {
    const { isAdmin } = useAdmin();
    const t = useTranslations('SalonLive');
    const [isImportOpen, setIsImportOpen] = useState(false);

    const [editingId, setEditingId] = useState<string | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [isSaving, setIsSaving] = useState(false);
    const [editError, setEditError] = useState<string | null>(null);

    const [pushResults, setPushResults] = useState<Record<string, PushResult>>({});

    const [groups, setGroups] = useState<SalonGroupRow[]>([]);
    const [isGroupsOpen, setIsGroupsOpen] = useState(false);
    const [isAuditOpen, setIsAuditOpen] = useState(false);
    const tAudit = useTranslations('SalonAudit');
    const [isAddItemOpen, setIsAddItemOpen] = useState(false);
    const tItems = useTranslations('SalonItems');
    const [tab, setTab] = useState<SalonView>('drinks');
    const [shoppingCount, setShoppingCount] = useState<number | null>(null);
    const [isDeliveryOpen, setIsDeliveryOpen] = useState(false);
    const tDelivery = useTranslations('SalonDelivery');

    const [isSyncConfirmOpen, setIsSyncConfirmOpen] = useState(false);
    const [isSyncing, setIsSyncing] = useState(false);
    const [syncResult, setSyncResult] = useState<SyncResult | null>(null);
    const [syncError, setSyncError] = useState<string | null>(null);

    const [clover, setClover] = useState<CloverResult | null>(null);
    const [isLoadingClover, setIsLoadingClover] = useState(false);
    const [cloverError, setCloverError] = useState<string | null>(null);
    const [checked, setChecked] = useState<Set<string>>(new Set());

    const [isImporting, setIsImporting] = useState(false);
    const [importResult, setImportResult] = useState<ImportResult | null>(null);
    const [importError, setImportError] = useState<string | null>(null);

    const { rows: salonRows, salesUpdatedAt, deductedAt, isLoading: isLoadingSalon, error: salonError, load: loadSalon } = useSalonLive();

    const loadClover = useCallback(async () => {
        setIsLoadingClover(true);
        setCloverError(null);
        try {
            const result = await fetchCloverItemsForSalon();
            setClover(result);
            // Pre-check the items that already track stock in Clover and are not
            // yet linked to an ingredient — those are the safe defaults to import.
            const drinks = result.items.filter(i => i.categoryName === 'Drinks');
            const linked = new Set(result.alreadyLinked);
            setChecked(new Set(
                drinks.filter(i => i.autoManage && !linked.has(i.id)).map(i => i.id)
            ));
        } catch (e) {
            setCloverError(e instanceof Error ? e.message : String(e));
        } finally {
            setIsLoadingClover(false);
        }
    }, []);

    const loadGroups = useCallback(async () => {
        try {
            setGroups(await getSalonGroups());
        } catch (e) {
            console.error('Failed to load salon groups:', e);
        }
    }, []);

    useEffect(() => { loadGroups(); }, [loadGroups]);

    const handleToggleImport = () => {
        const next = !isImportOpen;
        setIsImportOpen(next);
        if (next && !clover && !isLoadingClover) loadClover();
    };

    const toggleChecked = (id: string) => {
        setChecked(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const handleImport = async () => {
        setIsImporting(true);
        setImportError(null);
        setImportResult(null);
        try {
            const result = await importSalonDrinksFromClover([...checked]);
            setImportResult(result);
            await Promise.all([loadClover(), loadSalon()]);
        } catch (e) {
            setImportError(e instanceof Error ? e.message : String(e));
        } finally {
            setIsImporting(false);
        }
    };

    const startEdit = (row: SalonRow) => {
        const stock = row.salonStock;
        // The form opens on the live total (never below 0, the input's floor);
        // leaving it as it is keeps the stored count untouched.
        const shown = shownStock(row);
        const baseQty = Math.max(0, shown?.total ?? 0);
        setEditingId(row.id);
        setEditError(null);
        setDraft({
            name: row.name,
            // Blank rather than "Sin grupo": that label is a display placeholder,
            // not a value to write back to the database.
            salonGroup: stock?.salonGroup ?? '',
            qty: String(baseQty),
            priceDollars: ((stock?.salePrice ?? 0) / 100).toFixed(2),
            autoManage: stock?.autoManage ?? true,
            countedAt: nyNowLocal(),
            baseQty
        });
    };

    const cancelEdit = () => {
        setEditingId(null);
        setDraft(null);
        setEditError(null);
    };

    const handleSave = async () => {
        if (!editingId || !draft) return;

        const name = draft.name.trim();
        if (!name) {
            setEditError('El nombre no puede estar vacío.');
            return;
        }

        const qtyValue = Number(draft.qty);
        if (draft.qty.trim() === '' || !Number.isFinite(qtyValue)) {
            setEditError('La cantidad no es un número válido.');
            return;
        }
        if (qtyValue < 0) {
            setEditError('La cantidad no puede ser negativa.');
            return;
        }
        const qty = Math.round(qtyValue);

        const dollars = Number(draft.priceDollars.replace(/\$/g, '').trim());
        if (!Number.isFinite(dollars) || dollars < 0) {
            setEditError('El precio no es válido.');
            return;
        }

        // The total changed from the live figure → a new count at the time
        // given, stored whole in qtyFront with qtyBodega 0 (live stock reads
        // the sum, so nothing is lost); otherwise the stored count stays.
        const isCount = qty !== draft.baseQty;

        setIsSaving(true);
        setEditError(null);
        try {
            const result = await updateSalonStock(editingId, {
                name,
                ...(isCount ? { qtyFront: qty, qtyBodega: 0, countedAt: draft.countedAt } : {}),
                salePrice: Math.round(dollars * 100),
                autoManage: draft.autoManage,
                // Omitted when blank so the column default stands rather than
                // storing an empty group name.
                ...(draft.salonGroup.trim() ? { salonGroup: draft.salonGroup.trim() } : {})
            });
            if (!result.success) {
                // The push is deliberately not attempted when the save fails —
                // Clover must never receive values the database rejected.
                setEditError(
                    result.code === 'COUNT_TIME' ? t('errCountTime')
                        : result.code === 'COUNT_TOAST' ? t('errCountToast')
                            : result.error ?? 'Error al guardar los cambios.'
                );
                return;
            }

            const savedId = editingId;
            try {
                const push = await pushSalonItemToClover(savedId);
                setPushResults(prev => ({ ...prev, [savedId]: push }));
            } catch (e) {
                setPushResults(prev => ({
                    ...prev,
                    [savedId]: {
                        success: false,
                        error: e instanceof Error ? e.message : String(e),
                        echo: null
                    }
                }));
            }

            cancelEdit();
            await loadSalon();
        } catch (e) {
            setEditError(e instanceof Error ? e.message : String(e));
        } finally {
            setIsSaving(false);
        }
    };

    const handleConfirmSync = async () => {
        setIsSyncing(true);
        setSyncError(null);
        setSyncResult(null);
        try {
            const result = await syncSalonFromClover();
            setSyncResult(result);
            setIsSyncConfirmOpen(false);
            await loadSalon();
        } catch (e) {
            setSyncError(e instanceof Error ? e.message : String(e));
            setIsSyncConfirmOpen(false);
        } finally {
            setIsSyncing(false);
        }
    };

    const drinks = (clover?.items ?? []).filter(i => i.categoryName === 'Drinks');
    const linkedIds = new Set(clover?.alreadyLinked ?? []);

    const { grouped, groupNames } = groupRows(salonRows, tab);
    const counts = tabCounts(salonRows);
    const columnCount = isAdmin ? 6 : 5;

    // Hidden while the restaurant runs on Toast. Flip to true to bring the
    // "Importar desde Clover" and "Sincronizar con Clover" buttons back; the
    // import and sync code itself is untouched.
    const SHOW_CLOVER_BUTTONS = false;

    const cellStyle = { padding: '1rem 1.25rem', fontSize: '1.05rem' };
    const headStyle = { padding: '1rem 1.25rem', fontWeight: 500, fontSize: '0.95rem' };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', maxWidth: '1200px', margin: '0 auto', padding: '2rem' }}>

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
                <div>
                    <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem', color: 'var(--text-primary)' }}>Inventario Salón</h1>
                    <p style={{ color: 'var(--text-secondary)' }}>Productos del salón y su stock actual.</p>
                </div>
            </div>

            {/* SECTION A — Importar desde Clover */}
            <div className="glass-panel" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                    {SHOW_CLOVER_BUTTONS && <button
                        onClick={handleToggleImport}
                        className="btn-primary"
                        style={{
                            display: 'flex', alignItems: 'center', gap: '0.75rem',
                            borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                            fontSize: '1.1rem', fontWeight: 600
                        }}
                    >
                        {isImportOpen ? <ChevronDown size={22} /> : <ChevronRight size={22} />}
                        <Download size={20} />
                        <span>Importar desde Clover</span>
                    </button>}

                    {SHOW_CLOVER_BUTTONS && isAdmin && (
                        <button
                            onClick={() => setIsSyncConfirmOpen(true)}
                            disabled={isSyncing}
                            className="btn-secondary"
                            style={{
                                display: 'flex', alignItems: 'center', gap: '0.75rem',
                                borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                                fontSize: '1.1rem', fontWeight: 600,
                                background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                opacity: isSyncing ? 0.5 : 1,
                                cursor: isSyncing ? 'not-allowed' : 'pointer'
                            }}
                        >
                            <RefreshCw size={20} className={isSyncing ? 'spin-anim' : ''} />
                            <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar con Clover'}</span>
                        </button>
                    )}

                    {isAdmin && (
                        <button
                            onClick={() => setIsGroupsOpen(true)}
                            className="btn-secondary"
                            style={{
                                display: 'flex', alignItems: 'center', gap: '0.75rem',
                                borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                                fontSize: '1.1rem', fontWeight: 600,
                                background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                cursor: 'pointer'
                            }}
                        >
                            <Tags size={20} />
                            <span>Categorías</span>
                        </button>
                    )}

                    {isAdmin && (
                        <button
                            onClick={() => setIsAddItemOpen(true)}
                            className="btn-secondary"
                            style={{
                                display: 'flex', alignItems: 'center', gap: '0.75rem',
                                borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                                fontSize: '1.1rem', fontWeight: 600,
                                background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                cursor: 'pointer'
                            }}
                        >
                            <Plus size={20} />
                            <span>{tItems('button')}</span>
                        </button>
                    )}

                    {isAdmin && (
                        <button
                            onClick={() => setIsDeliveryOpen(true)}
                            className="btn-secondary"
                            style={{
                                display: 'flex', alignItems: 'center', gap: '0.75rem',
                                borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                                fontSize: '1.1rem', fontWeight: 600,
                                background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                cursor: 'pointer'
                            }}
                        >
                            <PackagePlus size={20} />
                            <span>{tDelivery('button')}</span>
                        </button>
                    )}

                    {isAdmin && (
                        <button
                            onClick={() => setIsAuditOpen(true)}
                            className="btn-primary"
                            style={{
                                display: 'flex', alignItems: 'center', gap: '0.75rem',
                                borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                                fontSize: '1.1rem', fontWeight: 600
                            }}
                        >
                            <ClipboardCheck size={20} />
                            <span>{tAudit('button')}</span>
                        </button>
                    )}
                </div>

                {syncError && (
                    <p style={{ color: 'var(--danger)', fontSize: '1.05rem', margin: 0 }}>
                        Error al sincronizar: {syncError}
                    </p>
                )}

                {syncResult && (
                    <div style={{ padding: '1.25rem', borderRadius: '12px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <p style={{ margin: 0, fontSize: '1.1rem', color: 'var(--success)', fontWeight: 600 }}>
                            Sincronizados: {syncResult.updated}
                        </p>
                        {syncResult.skipped.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                <p style={{ margin: 0, fontSize: '1rem', color: 'var(--warning)', fontWeight: 600 }}>
                                    Avisos: {syncResult.skipped.length}
                                </p>
                                {syncResult.skipped.map((s, i) => (
                                    <p key={`${s.name}-${i}`} style={{ margin: 0, fontSize: '1rem', color: 'var(--text-secondary)' }}>
                                        {s.name} — {s.reason}
                                    </p>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {isImportOpen && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                        {isLoadingClover && (
                            <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem' }}>Cargando artículos de Clover...</p>
                        )}

                        {cloverError && (
                            <p style={{ color: 'var(--danger)', fontSize: '1.05rem' }}>Error al consultar Clover: {cloverError}</p>
                        )}

                        {clover?.error && (
                            <p style={{ color: 'var(--warning)', fontSize: '1.05rem' }}>{clover.error}</p>
                        )}

                        {!isLoadingClover && !cloverError && clover && drinks.length === 0 && (
                            <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem' }}>
                                No se encontraron artículos en la categoría &quot;Drinks&quot;.
                            </p>
                        )}

                        {drinks.length > 0 && (
                            <>
                                <div style={{ display: 'flex', flexDirection: 'column', border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden' }}>
                                    {drinks.map((item: CloverItem, index) => {
                                        const isLinked = linkedIds.has(item.id);
                                        return (
                                            <label
                                                key={item.id}
                                                style={{
                                                    display: 'flex', alignItems: 'center', gap: '1rem',
                                                    padding: '1rem 1.25rem', minHeight: '64px',
                                                    borderTop: index === 0 ? 'none' : '1px solid var(--border)',
                                                    cursor: isLinked ? 'not-allowed' : 'pointer',
                                                    opacity: isLinked ? 0.6 : 1,
                                                    flexWrap: 'wrap'
                                                }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={checked.has(item.id)}
                                                    disabled={isLinked}
                                                    onChange={() => toggleChecked(item.id)}
                                                    style={{ width: '28px', height: '28px', flexShrink: 0, cursor: isLinked ? 'not-allowed' : 'pointer' }}
                                                />
                                                <span style={{ flex: 1, minWidth: '200px', fontSize: '1.1rem', fontWeight: 500, color: 'var(--text-primary)' }}>
                                                    {item.name}
                                                </span>
                                                <span style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                                    {money(item.price)}
                                                </span>
                                                <span style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                                    {isLinked && <Badge label="Ya importado" tone="success" />}
                                                    {!item.available && <Badge label="No disponible" tone="danger" />}
                                                    {!item.autoManage && <Badge label="Sin auto-stock" tone="warning" />}
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                                    <button
                                        onClick={handleImport}
                                        disabled={isImporting || checked.size === 0}
                                        className="btn-primary"
                                        style={{
                                            borderRadius: '8px', padding: '0.9rem 1.6rem', minHeight: '56px',
                                            fontSize: '1.1rem', fontWeight: 600,
                                            opacity: isImporting || checked.size === 0 ? 0.5 : 1,
                                            cursor: isImporting || checked.size === 0 ? 'not-allowed' : 'pointer'
                                        }}
                                    >
                                        {isImporting ? 'Importando...' : 'Importar seleccionados'}
                                    </button>
                                    <span style={{ color: 'var(--text-secondary)', fontSize: '1rem' }}>
                                        {checked.size} seleccionado{checked.size === 1 ? '' : 's'}
                                    </span>
                                </div>
                            </>
                        )}

                        {importError && (
                            <p style={{ color: 'var(--danger)', fontSize: '1.05rem' }}>Error al importar: {importError}</p>
                        )}

                        {importResult && (
                            <div style={{ padding: '1.25rem', borderRadius: '12px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                <p style={{ margin: 0, fontSize: '1.1rem', color: 'var(--success)', fontWeight: 600 }}>
                                    Creados: {importResult.created} · Actualizados: {importResult.updated}
                                </p>
                                {importResult.skipped.length > 0 && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                        <p style={{ margin: 0, fontSize: '1rem', color: 'var(--warning)', fontWeight: 600 }}>
                                            Omitidos: {importResult.skipped.length}
                                        </p>
                                        {importResult.skipped.map((s, i) => (
                                            <p key={`${s.name}-${i}`} style={{ margin: 0, fontSize: '1rem', color: 'var(--text-secondary)' }}>
                                                {s.name} — {s.reason}
                                            </p>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* SECTION B — Inventario del salón */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>Productos del Salón</h2>
                <LiveNote salesUpdatedAt={salesUpdatedAt} deductedAt={deductedAt} />

                {salonError && (
                    <p style={{ color: 'var(--danger)', fontSize: '1.05rem' }}>Error al cargar el inventario: {salonError}</p>
                )}

                {isLoadingSalon && !salonError && (
                    <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem' }}>Cargando productos...</p>
                )}

                {!isLoadingSalon && !salonError && salonRows.length === 0 && (
                    <div className="glass-panel" style={{ padding: '3rem', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
                        <div style={{ background: 'var(--bg-secondary)', padding: '1.5rem', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <Package size={48} color="var(--accent-secondary)" />
                        </div>
                        <p style={{ color: 'var(--text-secondary)', fontSize: '1.1rem', margin: 0 }}>No hay productos en el salón todavía.</p>
                    </div>
                )}

                {!isLoadingSalon && !salonError && salonRows.length > 0 && (
                    <SalonTabs value={tab} onChange={setTab} counts={counts} withShopping shoppingCount={shoppingCount} />
                )}

                {!isLoadingSalon && !salonError && salonRows.length > 0 && tab === 'shopping' && (
                    <SalonShoppingList stock={stockById(salonRows)} onCount={setShoppingCount} />
                )}

                {!isLoadingSalon && !salonError && salonRows.length > 0 && tab !== 'shopping' && groupNames.length === 0 && (
                    <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem', margin: 0 }}>{t('tabEmpty')}</p>
                )}

                {!isLoadingSalon && !salonError && groupNames.length > 0 && (
                    <div className="glass-panel" style={tableBoxStyle}>
                        <table style={{ width: '100%', textAlign: 'left', borderCollapse: 'collapse', minWidth: '720px' }}>
                            <thead>
                                <tr style={{ color: 'var(--text-secondary)' }}>
                                    <th style={{ ...headStyle, ...stickyHead }} />
                                    <th style={{ ...headStyle, ...stickyHead }}>Nombre</th>
                                    <th style={{ ...headStyle, ...stickyHead, textAlign: 'center' }}>{t('colQty')}</th>
                                    <th style={{ ...headStyle, ...stickyHead, textAlign: 'center' }}>{t('colSold')}</th>
                                    <th style={{ ...headStyle, ...stickyHead, textAlign: 'right' }}>Precio</th>
                                    <th style={{ ...headStyle, ...stickyHead, textAlign: 'center' }}>Stock</th>
                                    {isAdmin && <th style={{ ...headStyle, ...stickyHead, textAlign: 'right' }}>Acciones</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {groupNames.map(groupName => {
                                    const rows = [...(grouped.get(groupName) ?? [])]
                                        .sort((a, b) => a.name.localeCompare(b.name, 'es'));

                                    // The group cell spans every <tr> the group emits, which is one
                                    // per item plus one more wherever a push result is showing.
                                    const trCount = rows.reduce(
                                        (n, r) => n + ((editingId === r.id && draft) ? 1 : (pushResults[r.id] ? 2 : 1)),
                                        0
                                    );

                                    return (
                                        <Fragment key={groupName}>
                                            {rows.map((row, index) => {
                                                const stock = row.salonStock;
                                                const shown = shownStock(row);

                                                if (isAdmin && editingId === row.id && draft) {
                                                    return (
                                                        <tr key={row.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                                            {index === 0 && <td rowSpan={trCount} style={groupCellStyle}>{groupName}</td>}
                                                            <td colSpan={columnCount} style={{ padding: '1.25rem' }}>
                                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                                                    <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                                                                        <Field label="Nombre" wide>
                                                                            <input
                                                                                type="text"
                                                                                value={draft.name}
                                                                                onChange={e => setDraft({ ...draft, name: e.target.value })}
                                                                                style={inputStyle}
                                                                            />
                                                                        </Field>
                                                                        <Field label="Grupo" wide>
                                                                            <select
                                                                                value={draft.salonGroup}
                                                                                onChange={e => setDraft({ ...draft, salonGroup: e.target.value })}
                                                                                style={{ ...inputStyle, cursor: 'pointer' }}
                                                                            >
                                                                                <option value="">Sin grupo</option>
                                                                                {/* A stored group that is not in the managed list yet still
                                                                                    needs to be selectable, or saving would silently move
                                                                                    the item out of it. */}
                                                                                {draft.salonGroup && !groups.some(g => g.name === draft.salonGroup) && (
                                                                                    <option value={draft.salonGroup}>{draft.salonGroup}</option>
                                                                                )}
                                                                                {groups.map(g => (
                                                                                    <option key={g.id} value={g.name}>{g.name}</option>
                                                                                ))}
                                                                            </select>
                                                                        </Field>
                                                                        <Field label={t('colQty')}>
                                                                            <input
                                                                                type="number"
                                                                                min={0}
                                                                                value={draft.qty}
                                                                                onChange={e => setDraft({ ...draft, qty: e.target.value })}
                                                                                style={inputStyle}
                                                                            />
                                                                        </Field>
                                                                        <Field label={t('countedAtLabel')} wide>
                                                                            <input
                                                                                type="datetime-local"
                                                                                value={draft.countedAt}
                                                                                max={nyNowLocal()}
                                                                                onChange={e => setDraft({ ...draft, countedAt: e.target.value })}
                                                                                style={inputStyle}
                                                                            />
                                                                        </Field>
                                                                        <Field label="Precio ($)">
                                                                            <input
                                                                                type="text"
                                                                                inputMode="decimal"
                                                                                value={draft.priceDollars}
                                                                                onChange={e => setDraft({ ...draft, priceDollars: e.target.value })}
                                                                                style={inputStyle}
                                                                            />
                                                                        </Field>
                                                                        <Field label="Control de stock" wide>
                                                                            <select
                                                                                value={draft.autoManage ? 'auto' : 'manual'}
                                                                                onChange={e => setDraft({ ...draft, autoManage: e.target.value === 'auto' })}
                                                                                style={{ ...inputStyle, cursor: 'pointer' }}
                                                                            >
                                                                                <option value="auto">Automático</option>
                                                                                <option value="manual">Manual</option>
                                                                            </select>
                                                                        </Field>
                                                                    </div>

                                                                    <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
                                                                        {t('countedAtHint')}
                                                                    </p>

                                                                    <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
                                                                        Automático: Clover descuenta el stock en cada venta y desactiva el producto al llegar a 0.
                                                                    </p>

                                                                    {editError && (
                                                                        <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1.05rem' }}>{editError}</p>
                                                                    )}

                                                                    <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                                                                        <button
                                                                            onClick={handleSave}
                                                                            disabled={isSaving}
                                                                            className="btn-primary"
                                                                            style={{
                                                                                borderRadius: '8px', padding: '0.8rem 1.5rem', minHeight: '52px',
                                                                                fontSize: '1.05rem', fontWeight: 600,
                                                                                opacity: isSaving ? 0.5 : 1,
                                                                                cursor: isSaving ? 'not-allowed' : 'pointer'
                                                                            }}
                                                                        >
                                                                            {isSaving ? 'Guardando...' : 'Guardar y enviar a Clover'}
                                                                        </button>
                                                                        <button
                                                                            onClick={cancelEdit}
                                                                            disabled={isSaving}
                                                                            className="btn-secondary"
                                                                            style={{
                                                                                borderRadius: '8px', padding: '0.8rem 1.5rem', minHeight: '52px',
                                                                                fontSize: '1.05rem', fontWeight: 600,
                                                                                background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                                                                cursor: isSaving ? 'not-allowed' : 'pointer'
                                                                            }}
                                                                        >
                                                                            Cancelar
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    );
                                                }

                                                const pushed = pushResults[row.id];

                                                return (
                                                    <Fragment key={row.id}>
                                                    <tr style={{ borderBottom: pushed ? 'none' : '1px solid var(--border)' }}>
                                                        {index === 0 && <td rowSpan={trCount} style={groupCellStyle}>{groupName}</td>}
                                                        <td style={{ ...cellStyle, fontWeight: 500, color: 'var(--text-primary)' }}>
                                                            {row.name}
                                                            {!row.isActive && (
                                                                <span style={{ marginLeft: '0.6rem' }}>
                                                                    <Badge label="Inactivo" tone="danger" />
                                                                </span>
                                                            )}
                                                            {shown && <CountLine lastCountAt={row.lastCountAt} live={shown} />}
                                                        </td>
                                                        <td style={{ ...cellStyle, textAlign: 'center', fontWeight: 700, fontSize: '1.2rem', color: shown ? stockColor(shown.total) : undefined }}>{num(shown?.total)}</td>
                                                        <td style={{ ...cellStyle, textAlign: 'center', color: 'var(--text-secondary)' }}>{shown?.tracked ? shown.sold : '—'}</td>
                                                        <td style={{ ...cellStyle, textAlign: 'right' }}>{money(stock?.salePrice)}</td>
                                                        <td style={{ ...cellStyle, textAlign: 'center' }}>
                                                            {!stock
                                                                ? '—'
                                                                : stock.autoManage
                                                                    ? <span style={{ color: 'var(--text-secondary)' }}>Automático</span>
                                                                    : <Badge label="Manual" tone="warning" />}
                                                        </td>
                                                        {isAdmin && (
                                                            <td style={{ ...cellStyle, textAlign: 'right' }}>
                                                                <button
                                                                    onClick={() => startEdit(row)}
                                                                    className="btn-secondary"
                                                                    style={{
                                                                        display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
                                                                        borderRadius: '8px', padding: '0.7rem 1.1rem', minHeight: '48px',
                                                                        fontSize: '1rem', fontWeight: 500,
                                                                        background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                                                        cursor: 'pointer'
                                                                    }}
                                                                >
                                                                    <Pencil size={18} />
                                                                    <span>Editar</span>
                                                                </button>
                                                            </td>
                                                        )}
                                                    </tr>

                                                    {pushed && (
                                                        <tr style={{ borderBottom: '1px solid var(--border)' }}>
                                                            <td colSpan={columnCount} style={{ padding: '0 1.25rem 1.25rem 1.25rem' }}>
                                                                {pushed.success && pushed.echo ? (
                                                                    <div style={{ padding: '1rem', borderRadius: '8px', background: 'color-mix(in srgb, var(--success) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--success) 30%, transparent)' }}>
                                                                        <p style={{ margin: '0 0 0.4rem 0', color: 'var(--success)', fontWeight: 600, fontSize: '1.05rem' }}>
                                                                            Clover confirmó:
                                                                        </p>
                                                                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1rem' }}>
                                                                            Nombre: {pushed.echo.name} · Precio: {money(pushed.echo.price)} · Stock: {num(pushed.echo.stockCount)}
                                                                            {' · '}Disponible: {pushed.echo.available ? 'Sí' : 'No'}
                                                                            {' · '}Auto-stock: {pushed.echo.autoManage ? 'Sí' : 'No'}
                                                                        </p>
                                                                    </div>
                                                                ) : (
                                                                    <div style={{ padding: '1rem', borderRadius: '8px', background: 'color-mix(in srgb, var(--danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)' }}>
                                                                        <p style={{ margin: 0, color: 'var(--danger)', fontSize: '1.05rem' }}>
                                                                            {pushed.error ?? 'Error desconocido al enviar a Clover.'}
                                                                        </p>
                                                                    </div>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    )}
                                                    </Fragment>
                                                );
                                            })}
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {isAdmin && isAddItemOpen && (
                <SalonAddItemModal
                    groups={groups.map(g => g.name)}
                    onClose={() => setIsAddItemOpen(false)}
                    onSaved={async () => { await Promise.all([loadGroups(), loadSalon(true)]); }}
                />
            )}

            {isAdmin && isDeliveryOpen && (
                <SalonDeliveryModal
                    items={salonRows.flatMap(row => {
                        const shown = shownStock(row);
                        return shown
                            ? [{
                                ingredientId: row.id,
                                name: row.name,
                                group: row.salonStock?.salonGroup || NO_GROUP,
                                current: shown.total
                            }]
                            : [];
                    })}
                    initialTab={tab === 'shopping' ? 'drinks' : tab}
                    onClose={() => setIsDeliveryOpen(false)}
                    onSaved={() => loadSalon(true)}
                />
            )}

            {isAdmin && isAuditOpen && (
                <SalonAuditModal
                    items={salonRows.flatMap(row => {
                        const shown = shownStock(row);
                        return shown
                            ? [{
                                ingredientId: row.id,
                                name: row.name,
                                group: row.salonStock?.salonGroup || NO_GROUP,
                                expected: shown.total
                            }]
                            : [];
                    })}
                    initialTab={tab === 'shopping' ? 'drinks' : tab}
                    onClose={() => setIsAuditOpen(false)}
                    onSaved={() => loadSalon(true)}
                />
            )}

            {isAdmin && isGroupsOpen && (
                <GroupsModal
                    groups={groups}
                    onChanged={loadGroups}
                    onClose={async () => {
                        setIsGroupsOpen(false);
                        await Promise.all([loadGroups(), loadSalon()]);
                    }}
                />
            )}

            {/* Confirmación de sincronización desde Clover */}
            {isAdmin && isSyncConfirmOpen && (
                <div
                    onClick={() => { if (!isSyncing) setIsSyncConfirmOpen(false); }}
                    style={{
                        position: 'fixed', inset: 0, zIndex: 1000,
                        background: 'rgba(0,0,0,0.5)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        padding: '1.5rem'
                    }}
                >
                    <div
                        onClick={e => e.stopPropagation()}
                        className="glass-panel"
                        style={{ padding: '2rem', maxWidth: '560px', width: '100%', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}
                    >
                        <h3 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                            Sincronizar con Clover
                        </h3>

                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '1.05rem' }}>
                            Se traerán los datos de Clover para todos los productos del salón que estén vinculados.
                        </p>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', padding: '1rem', borderRadius: '8px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)' }}>
                            <span style={{ fontSize: '1.05rem', color: 'var(--warning)', fontWeight: 600 }}>
                                Se sobrescribirán con los valores de Clover:
                            </span>
                            <span style={{ fontSize: '1.05rem', color: 'var(--text-primary)' }}>
                                Nombre, cantidad de Front y Precio
                            </span>
                            <span style={{ fontSize: '1.05rem', color: 'var(--success)', fontWeight: 600, marginTop: '0.4rem' }}>
                                No se modificarán:
                            </span>
                            <span style={{ fontSize: '1.05rem', color: 'var(--text-primary)' }}>
                                Bodega, Unidades por paquete y Grupo
                            </span>
                        </div>

                        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
                            Si Clover no reporta una cantidad para un producto, su Front se deja como está.
                        </p>

                        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                            <button
                                onClick={handleConfirmSync}
                                disabled={isSyncing}
                                className="btn-primary"
                                style={{
                                    borderRadius: '8px', padding: '0.9rem 1.6rem', minHeight: '56px',
                                    fontSize: '1.1rem', fontWeight: 600,
                                    opacity: isSyncing ? 0.5 : 1,
                                    cursor: isSyncing ? 'not-allowed' : 'pointer'
                                }}
                            >
                                {isSyncing ? 'Sincronizando...' : 'Confirmar'}
                            </button>
                            <button
                                onClick={() => setIsSyncConfirmOpen(false)}
                                disabled={isSyncing}
                                className="btn-secondary"
                                style={{
                                    borderRadius: '8px', padding: '0.9rem 1.6rem', minHeight: '56px',
                                    fontSize: '1.1rem', fontWeight: 600,
                                    background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)',
                                    cursor: isSyncing ? 'not-allowed' : 'pointer'
                                }}
                            >
                                Cancelar
                            </button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
}

/**
 * Salón stock for non-admins: what is on hand and the count button, nothing
 * more. No prices, stock-control state, or other actions.
 */
function WorkerSalonTable() {
    const { rows, salesUpdatedAt, deductedAt, isLoading, error, load } = useSalonLive();
    const t = useTranslations('SalonLive');
    const tAudit = useTranslations('SalonAudit');
    const [tab, setTab] = useState<SalonView>('drinks');
    const [shoppingCount, setShoppingCount] = useState<number | null>(null);
    const [isCountOpen, setIsCountOpen] = useState(false);
    const { grouped, groupNames } = groupRows(rows, tab);

    const cellStyle = { padding: '1rem 1.25rem', fontSize: '1.05rem' };
    const headStyle = { padding: '1rem 1.25rem', fontWeight: 500, fontSize: '0.95rem' };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', maxWidth: '1200px', margin: '0 auto', padding: '2rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
                <div>
                    <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem', color: 'var(--text-primary)' }}>Inventario Salón</h1>
                    <p style={{ color: 'var(--text-secondary)' }}>Productos del salón y su stock actual.</p>
                </div>
                {!isLoading && !error && rows.length > 0 && (
                    <button
                        onClick={() => setIsCountOpen(true)}
                        className="btn-primary"
                        style={{
                            display: 'flex', alignItems: 'center', gap: '0.75rem',
                            borderRadius: '8px', padding: '0.9rem 1.4rem', minHeight: '56px',
                            fontSize: '1.1rem', fontWeight: 600
                        }}
                    >
                        <ClipboardCheck size={20} />
                        <span>{tAudit('countButton')}</span>
                    </button>
                )}
            </div>

            <LiveNote salesUpdatedAt={salesUpdatedAt} deductedAt={deductedAt} />

            {isCountOpen && (
                <SalonAuditModal
                    mode="count"
                    items={rows.flatMap(row => {
                        const shown = shownStock(row);
                        return shown
                            ? [{
                                ingredientId: row.id,
                                name: row.name,
                                group: row.salonStock?.salonGroup || NO_GROUP,
                                expected: shown.total
                            }]
                            : [];
                    })}
                    initialTab={tab === 'shopping' ? 'drinks' : tab}
                    onClose={() => setIsCountOpen(false)}
                    onSaved={() => load(true)}
                />
            )}

            {error && (
                <p style={{ color: 'var(--danger)', fontSize: '1.05rem' }}>Error al cargar el inventario: {error}</p>
            )}

            {isLoading && !error && (
                <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem' }}>Cargando productos...</p>
            )}

            {!isLoading && !error && rows.length === 0 && (
                <div className="glass-panel" style={{ padding: '3rem', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
                    <div style={{ background: 'var(--bg-secondary)', padding: '1.5rem', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <Package size={48} color="var(--accent-secondary)" />
                    </div>
                    <p style={{ color: 'var(--text-secondary)', fontSize: '1.1rem', margin: 0 }}>No hay productos en el salón todavía.</p>
                </div>
            )}

            {!isLoading && !error && rows.length > 0 && (
                <SalonTabs value={tab} onChange={setTab} counts={tabCounts(rows)} withShopping shoppingCount={shoppingCount} />
            )}

            {!isLoading && !error && rows.length > 0 && tab === 'shopping' && (
                <SalonShoppingList stock={stockById(rows)} onCount={setShoppingCount} />
            )}

            {!isLoading && !error && rows.length > 0 && tab !== 'shopping' && groupNames.length === 0 && (
                <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem', margin: 0 }}>{t('tabEmpty')}</p>
            )}

            {!isLoading && !error && groupNames.length > 0 && (
                <div className="glass-panel" style={tableBoxStyle}>
                    <table style={{ width: '100%', textAlign: 'left', borderCollapse: 'collapse', minWidth: '420px' }}>
                        <thead>
                            <tr style={{ color: 'var(--text-secondary)' }}>
                                <th style={{ ...headStyle, ...stickyHead }} />
                                <th style={{ ...headStyle, ...stickyHead }}>Nombre</th>
                                <th style={{ ...headStyle, ...stickyHead, textAlign: 'center' }}>{t('colQty')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {groupNames.map(groupName => {
                                const groupRows = [...(grouped.get(groupName) ?? [])]
                                    .sort((a, b) => a.name.localeCompare(b.name, 'es'));

                                return (
                                    <Fragment key={groupName}>
                                        {groupRows.map((row, index) => {
                                            const shown = shownStock(row);
                                            return (
                                                <tr key={row.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                                    {index === 0 && <td rowSpan={groupRows.length} style={groupCellStyle}>{groupName}</td>}
                                                    <td style={{ ...cellStyle, fontWeight: 500, color: 'var(--text-primary)' }}>
                                                        {row.name}
                                                        {shown && <CountLine lastCountAt={row.lastCountAt} live={shown} />}
                                                    </td>
                                                    <td style={{ ...cellStyle, textAlign: 'center', fontWeight: 700, fontSize: '1.2rem', color: shown ? stockColor(shown.total) : undefined }}>{num(shown?.total)}</td>
                                                </tr>
                                            );
                                        })}
                                    </Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

export default function InventorySalonPage() {
    const { isAdmin } = useAdmin();
    return isAdmin ? <AdminSalonView /> : <WorkerSalonTable />;
}
