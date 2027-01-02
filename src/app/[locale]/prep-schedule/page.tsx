'use client';

import { useTranslations, useLocale } from 'next-intl';
import { Calendar, User, ChefHat, Check, Clock, AlertCircle, Repeat, MoonStar, Layers, Users, Trash2, Pencil, Plus, Settings, Snowflake, BookOpen, Search, X, CalendarDays, Printer, Sparkles } from 'lucide-react';
import WeeklyThawScheduleGrid from '@/components/preparaciones/WeeklyThawScheduleGrid';
import CleaningSheet from '@/components/preparaciones/CleaningSheet';
import LabelPrintModal from '@/components/preparaciones/LabelPrintModal';
import DeepCleanCompleteModal from '@/components/preparaciones/DeepCleanCompleteModal';
import BagStorageStrip from '@/components/preparaciones/BagStorageStrip';
import DeepCleanTab, { DeepCleanThumbs, DeepCleanPhotoViewer } from '@/components/preparaciones/DeepCleanTab';
import { undoDeepCleanTask } from '@/app/actions/deepClean';
import { isDeepCleanCategory } from '@/lib/deepClean';
import { undoCleaningSession } from '@/app/actions/cleaning';
import { useState, useEffect, useRef } from 'react';
import { getDigitalRecipes } from '@/app/actions/recetario';
import { postPrepTask, logPrepFailure, withTimeout, goToStaffCode, failureReason, StaffCodeError } from '@/lib/prepTaskClient';
import { getDailyPrepTasks, PrepTask, getCompletedPrepLogs, createManualPrepAssignment, getDefrostingPresets, getAirTightRules, createOrUpdatePrepRule, deleteAirTightRule, applyRulesToCategory } from '@/app/actions/prepSchedule';
import { getConversionFactor } from '@/lib/conversion';
import { getAssignmentsForDate, assignNightShiftTasks } from '@/app/actions/nightShift';
import { getBusinessDate, getBusinessDayOfWeek, getNextBusinessDate } from '@/lib/businessDay';
import { getAssignDraftFor, getAssignDraftTarget, saveAssignDraftEntry, clearAssignDraftFor, AssignDraftEntry } from '@/lib/prepAssignDraft';
import { getRecurringRules, createRecurringRule, deleteRecurringRule, getThawableIngredients } from '@/app/actions/recurringPrep';
import { getPrepUsers } from '@/app/actions/users';
import { getDropdownOptions } from '@/app/actions/dropdownOptions';
import { getTeamMembers, addTeamMember, removeTeamMember, getPrepTaskItems, addPrepTaskItem, removePrepTaskItem, getBaseIngredients, editPrepTaskItem } from '@/app/actions/teamTasks';
import { getCategories } from '@/app/actions/inventory';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { DatePicker } from '@/components/ui/DatePicker';
import ManageOptionsModal from '@/components/modals/ManageOptionsModal';
import { useAdmin } from '@/components/AdminContext';
import React, { Component, ErrorInfo, ReactNode } from 'react';

class MatrixErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
    constructor(props: { children: ReactNode }) {
        super(props);
        this.state = { hasError: false };
    }
    static getDerivedStateFromError() { return { hasError: true }; }
    componentDidCatch(error: Error, errorInfo: ErrorInfo) { console.error("Matrix crash:", error, errorInfo); }
    render() {
        if (this.state.hasError) return <div style={{ color: 'red', padding: '1rem', background: '#ffe4e6', borderRadius: '8px', border: '1px solid #fecdd3' }}>Fallo en la Carga de Matriz. Data Incompleta. {this.props.children}</div>;
        return this.props.children;
    }
}

export default function PrepSchedulePage() {
    const t = useTranslations();
    const locale = useLocale();
    const { isAdmin } = useAdmin();

    // Tab State
    const [activeTab, setActiveTab] = useState<'morning' | 'night' | 'recurring' | 'airtight' | 'completed' | 'team' | 'defrosting' | 'thawschedule' | 'deepclean'>('morning');
    const [morningDate, setMorningDate] = useState<Date>(new Date());

    // Data States
    const [morningTasks, setMorningTasks] = useState<PrepTask[]>([]);
    const [tomorrowTasks, setTomorrowTasks] = useState<PrepTask[]>([]);
    const [nightAssignments, setNightAssignments] = useState<any[]>([]);
    const [recurringRules, setRecurringRules] = useState<any[]>([]);
    const [airTightRules, setAirTightRules] = useState<any[]>([]);
    const [completedLogs, setCompletedLogs] = useState<any[]>([]);
    const [prepUsers, setPrepUsers] = useState<any[]>([]);
    const [teamMembers, setTeamMembers] = useState<any[]>([]);
    const [prepItems, setPrepItems] = useState<any[]>([]);
    const [categories, setCategories] = useState<any[]>([]);
    const [digitalRecipes, setDigitalRecipes] = useState<any[]>([]);

    // Air-Tight Creation State
    const [showAirTightForm, setShowAirTightForm] = useState(false);
    const [newAirTightTask, setNewAirTightTask] = useState('');
    const [newAirTightType, setNewAirTightType] = useState('REGULAR');
    const [newAirTightProdDay, setNewAirTightProdDay] = useState('0');
    const [newAirTightCoverageDays, setNewAirTightCoverageDays] = useState<string[]>([]);
    const [newAirTightEmergencyDays, setNewAirTightEmergencyDays] = useState('3');
    const [newAirTightEmergencyThreshold, setNewAirTightEmergencyThreshold] = useState('1.5');

    // Defrosting State
    const [defrostTasks, setDefrostTasks] = useState<any[]>([]);
    const [defrostSubTab, setDefrostSubTab] = useState<'cocinero1' | 'cocinero2'>('cocinero1');
    const [defrostQuantities, setDefrostQuantities] = useState<Record<string, string>>({});
    const [globalDefrostCook, setGlobalDefrostCook] = useState<string>('');

    // UI States
    const [isLoading, setIsLoading] = useState(true);
    // Tabs (and, for Noche, the target day) whose data is already on screen.
    // Coming back to one refreshes it quietly instead of blanking the table.
    const loadedViews = useRef<Set<string>>(new Set());
    const [savingNight, setSavingNight] = useState(false);
    const [actuals, setActuals] = useState<Record<string, string>>({});
    const [amountWarnings, setAmountWarnings] = useState<Set<string>>(new Set());
    const [assignedCooks, setAssignedCooks] = useState<Record<string, string>>({}); // kept: read by handleCompleteTask (flagged unused)
    const [completing, setCompleting] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    // A save or load that throws (wifi drop, the app left open across an update, the staff
    // code timed out -> 401) must never leave a row or button stuck. Every busy flag goes
    // back, the list reloads so it shows what the server really saved (a save that went
    // through shows as done, so the cook doesn't log it twice), and the cook is told.
    const recoverFromFailure = (err: unknown) => {
        console.error('prep-schedule action failed', err);
        setCompleting(null);
        setSavingNight(false);
        setQuickAdding(false);
        setIsLoading(false);
        if (err instanceof StaffCodeError) {
            // The staff code is needed again: send the cook to the code screen, then back here.
            alert(t('PrepSchedule.err_staff_code'));
            goToStaffCode();
            return;
        }
        const reason = failureReason(err);
        logPrepFailure('prep-schedule', reason);
        alert(`${t('PrepSchedule.err_connection')}\n\n(${reason})`);
        void loadDataForTab(activeTab);
    };
    const safeCall = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
        try {
            // A call that never answers counts as failed, so the row can't stay busy.
            return await withTimeout(fn(), 40_000);
        } catch (err) {
            recoverFromFailure(err);
            return null;
        }
    };
    const guarded = <A extends unknown[]>(fn: (...args: A) => Promise<unknown>) => async (...args: A): Promise<void> => {
        try {
            await withTimeout(fn(...args), 60_000);
        } catch (err) {
            recoverFromFailure(err);
        }
    };
    const [dayView, setDayView] = useState<'hoy' | 'manana'>('hoy');
    const [cookFilter, setCookFilter] = useState<string>('');
    // Night-shift assignment defaults to the NEXT business day (the crew works
    // in the evening building tomorrow's list) — never an implicit "today".
    const [assignDateMode, setAssignDateMode] = useState<'hoy' | 'manana' | 'otra'>('manana');

    // Delete Modal State
    const [deleteTaskCandidate, setDeleteTaskCandidate] = useState<PrepTask | null>(null);
    const [deleteTaskReason, setDeleteTaskReason] = useState<'NOT_NECESSARY' | 'MISTAKE' | null>(null);
    const [deleteTaskCook, setDeleteTaskCook] = useState<string>('');

    // Complete Modal State
    const [completeCandidate, setCompleteCandidate] = useState<PrepTask | null>(null);
    const [completeRecommended, setCompleteRecommended] = useState(0);
    const [completeUnit, setCompleteUnit] = useState('');

    // Units a cook may type the prepared amount in. Only same-kind units, converted into the
    // item's own unit on save. Portioned items and items set up in units get no choice.
    const MASS_UNITS = ['Kg', 'Lbs', 'g', 'Solid Oz'];
    const VOLUME_UNITS = ['L', 'ml', 'Fl Oz'];
    const unitChoicesFor = (task: PrepTask): string[] => {
        if (task.isPortioned || task.batchSize) return [];
        const own = (task.metric || '').toLowerCase().trim();
        const family = ['kg', 'kilograms', 'kilogram', 'lbs', 'lb', 'g', 'grams', 'gram', 'gr', 'solid oz', 'oz'].includes(own) ? MASS_UNITS
            : ['l', 'liters', 'liter', 'litros', 'litro', 'ml', 'fl oz'].includes(own) ? VOLUME_UNITS : [];
        if (family.length === 0 || family.some(u => getConversionFactor(u, task.metric) === null)) return [];
        // The item's own unit keeps its stored spelling ("liters" stays "liters"), so the default option matches.
        return family.map(u => (getConversionFactor(u, task.metric) === 1 ? task.metric : u));
    };
    /** The typed amount expressed in the task's own unit (what inventory and the label use). */
    const toTaskUnit = (typed: number, task: PrepTask): number => {
        if (!completeUnit || completeUnit === task.metric) return typed;
        const factor = getConversionFactor(completeUnit, task.metric);
        return factor ? Number((typed * factor).toFixed(3)) : typed;
    };
    const [cleaningRawId, setCleaningRawId] = useState<string | null>(null); // Hoja de limpieza open for this raw
    const [cleaningView, setCleaningView] = useState<'bola' | 'sobras'>('bola');
    // Etiquetas offered right after work is completed. A queue: a Hoja de limpieza finishes several products at once.
    const [labelQueue, setLabelQueue] = useState<{ ingredientId: string; name: string; cookNames: string; quantity?: string; fridgeOnly?: boolean; thawedQty?: number; afterCompletion?: boolean; initialStorage?: 'FRIDGE' | 'FREEZER' }[]>([]);
    const [completionCooks, setCompletionCooks] = useState<string[]>([]);
    // Limpieza Profunda: Completar asks for photos instead of an amount, and prints no label.
    const [deepCleanCandidate, setDeepCleanCandidate] = useState<PrepTask | null>(null);
    const [deepCleanViewing, setDeepCleanViewing] = useState<PrepTask | null>(null);

    const [viewingRecipeId, setViewingRecipeId] = useState<string | null>(null);
    const [isTodayTasks, setIsTodayTasks] = useState(false);

    // Night Shift form state
    const [nightDrafts, setNightDrafts] = useState<Record<string, { selected: boolean, qty: string, userId: string, urgent: boolean }>>({});
    // Asignar Preps: filter the task list by name (selections live in nightDrafts, so they survive the filter).
    const [nightSearch, setNightSearch] = useState('');
    const [baseIngredients, setBaseIngredients] = useState<any[]>([]);

    const [targetAssignDate, setTargetAssignDate] = useState<string>(() => getNextBusinessDate());

    // Human-readable label of the assignment target day, always shown in the
    // Asignar flow so the crew can SEE which day they are building.
    const formatAssignTarget = (dateStr: string) =>
        new Date(`${dateStr}T12:00:00Z`).toLocaleDateString(locale === 'es' ? 'es-PE' : 'en-US',
            { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/New_York' });

    const displayMetric = (m: string | null | undefined) => {
        if (!m) return '';
        const low = m.toLowerCase();
        if (low === 'units' || low === 'unit') return locale === 'es' ? 'Unidades' : 'Units';
        if (low === 'pieces' || low === 'piece') return locale === 'es' ? 'Piezas' : 'Pieces';
        if (low === 'pounds' || low === 'pound' || low === 'lb' || low === 'lbs') return locale === 'es' ? 'Libras' : m;
        if (low === 'liters' || low === 'liter' || low === 'l') return locale === 'es' ? 'Litros' : m;
        if (low === 'grams' || low === 'gram' || low === 'g') return locale === 'es' ? 'Gramos' : m;
        if (low === 'kg' || low === 'kilograms' || low === 'kilogram') return locale === 'es' ? 'Kilogramos' : m;
        if (low === 'oz' || low === 'ounce' || low === 'ounces' || low === 'solid oz') return locale === 'es' ? 'Onzas' : m;
        return m;
    };

    // Tandas: items the cooks count in batches (Huancaína: 1 tanda = 2 L, "la receta por 2" = 4 L).
    // The amount stays in tandas; the volume is shown beside it and goes on the label.
    const batchSizeLabel = (task: PrepTask) => `${Number((task.batchSize ?? 0).toFixed(2))} ${task.batchUnit ?? ''}`.trim();
    const taskUnitLabel = (task: PrepTask) => (task.batchSize ? t('PrepSchedule.batch_unit_of', { size: batchSizeLabel(task) }) : displayMetric(task.metric));
    const batchEquals = (task: PrepTask, count: number) =>
        t('PrepSchedule.batch_equals', { count: Number(count.toFixed(2)), total: Number((count * (task.batchSize ?? 0)).toFixed(2)), unit: task.batchUnit ?? '' });
    const labelQuantity = (task: PrepTask, amount: number) => (task.batchSize
        ? `${Number((amount * task.batchSize).toFixed(2))} ${displayMetric(task.batchUnit).toLowerCase()}`
        : `${Number(amount.toFixed(2))} ${displayMetric(task.metric).toLowerCase()}`).trim();

    const [tmwDateStr, setTmwDateStr] = useState<string>(() => {
        const d = new Date();
        d.setDate(d.getDate() + 1);
        return d.toISOString().split('T')[0];
    });

    const [manualTask, setManualTask] = useState('');
    const [manualAmount, setManualAmount] = useState('');
    const [manualUrgent, setManualUrgent] = useState(false);

    const handleAddManualTask = guarded(async () => {
        if (!manualTask) return;
        setIsLoading(true);
        await createManualPrepAssignment(manualTask, morningDate, manualUrgent, parseFloat(manualAmount || '0'));
        await loadDataForTab('morning');
        setManualTask('');
        setManualAmount('');
        setManualUrgent(false);
        setIsLoading(false);
    });

    // Quick add on the Hoy list: a cook did something that was not planned.
    // It joins today's list and is completed like any other task.
    const [quickAddOpen, setQuickAddOpen] = useState(false);
    const [quickAddQuery, setQuickAddQuery] = useState('');
    // A Guardar task picked in the search box opens its bag form in the strip.
    const [openBagFor, setOpenBagFor] = useState<string | null>(null);
    const [quickAdding, setQuickAdding] = useState(false);

    const handleQuickAddTask = guarded(async (ingredientId: string) => {
        if (quickAdding) return;
        setQuickAdding(true);
        const res = await createManualPrepAssignment(ingredientId, new Date(), false, 0, cookFilter || undefined);
        if (res.success) {
            setMorningTasks(await getDailyPrepTasks(new Date()));
            setQuickAddOpen(false);
            setQuickAddQuery('');
        } else {
            alert(t('PrepSchedule.quick_add_failed'));
        }
        setQuickAdding(false);
    });

    const [showRecurringForm, setShowRecurringForm] = useState(false);
    const [newRecurringTask, setNewRecurringTask] = useState('');
    const [newRecurringBase, setNewRecurringBase] = useState('');
    const [newRecurringDay, setNewRecurringDay] = useState('0');
    const [newRecurringAmount, setNewRecurringAmount] = useState('');

    const handleCreateRecurringRule = guarded(async () => {
        if (!newRecurringTask || !newRecurringAmount || !newRecurringBase) return;
        setIsLoading(true);
        await createRecurringRule(newRecurringTask, parseInt(newRecurringDay), parseFloat(newRecurringAmount), newRecurringBase);
        setRecurringRules(await getRecurringRules());
        setShowRecurringForm(false);
        setNewRecurringTask('');
        setNewRecurringBase('');
        setNewRecurringAmount('');
        setIsLoading(false);
    });

    const handleRemoveRecurringRule = guarded(async (id: string) => {
        if (!confirm(t('PrepSchedule.confirm_delete_recurring_rule'))) return;
        setIsLoading(true);
        await deleteRecurringRule(id);
        setRecurringRules(await getRecurringRules());
        setIsLoading(false);
    });

    // What the server already has for the target day, per task.
    const serverAssignEntry = (ingredientId: string): AssignDraftEntry => {
        const existing = nightAssignments.find(a => a.ingredientId === ingredientId);
        return {
            selected: !!existing,
            qty: existing ? existing.portionsAssigned.toString() : '',
            userId: existing ? existing.userId : '',
            urgent: existing ? existing.isUrgent : false
        };
    };

    // Business day the tablet is on; ticks over at the 5 AM cutover so unsent
    // picks from the night before are dropped even if the tab stays open.
    const [assignBusinessDay, setAssignBusinessDay] = useState<string>(() => getBusinessDate());
    useEffect(() => {
        const id = setInterval(() => {
            const today = getBusinessDate();
            if (today === assignBusinessDay) return;
            setAssignBusinessDay(today);
            // Hoy / Mañana move with the day; a picked date stays as chosen.
            if (assignDateMode === 'hoy') setTargetAssignDate(today);
            else if (assignDateMode === 'manana') setTargetAssignDate(getNextBusinessDate());
        }, 60_000);
        return () => clearInterval(id);
    }, [assignBusinessDay, assignDateMode]);

    // Coming back with unsent picks: open the day they were building.
    useEffect(() => {
        const last = getAssignDraftTarget();
        if (last) {
            setAssignDateMode(last.mode);
            setTargetAssignDate(last.target);
        }
    }, []);

    useEffect(() => {
        if (activeTab === 'night') {
            // Server state, then the unsent picks kept on this tablet on top,
            // so leaving the tab (or the app) never drops them.
            const kept = getAssignDraftFor(targetAssignDate);
            const drafts: Record<string, AssignDraftEntry> = {};
            prepItems.forEach(item => {
                drafts[item.id] = kept[item.id] ?? serverAssignEntry(item.id);
            });
            setNightDrafts(drafts);
        }
    }, [nightAssignments, prepItems, activeTab, assignBusinessDay, targetAssignDate]);

    useEffect(() => {
        if (activeTab === 'night') {
            loadDataForTab('night');
        }
    }, [targetAssignDate]);

    const loadDataForTab = async (tab: 'morning' | 'night' | 'recurring' | 'airtight' | 'completed' | 'team' | 'defrosting' | 'thawschedule' | 'deepclean') => {
        try {
            const viewKey = tab === 'night' ? `night:${targetAssignDate}` : tab;
            // First visit shows the loading message; later visits keep the current
            // rows visible while fresh data loads in the background.
            if (!loadedViews.current.has(viewKey)) setIsLoading(true);
            if (tab === 'thawschedule') {
                // WeeklyThawScheduleGrid loads its own data on mount.
                setIsLoading(false);
                return;
            }
            if (prepUsers.length === 0) {
                const users = await getPrepUsers();
                if (users.length === 0) {
                    // If there are no users at all, let's create a dummy one for the UI demonstration
                    setPrepUsers([{ id: 'demo-cook-1', name: 'Chef Gordon' }, { id: 'demo-cook-2', name: 'Line Cook Maria' }]);
                } else {
                    setPrepUsers(users);
                }
            }
            if (tab === 'morning') {
                const todayDate = new Date();
                const tmwDate = new Date();
                tmwDate.setDate(tmwDate.getDate() + 1);
    
                const [todayData, tomorrowData, items, recipes] = await Promise.all([
                    getDailyPrepTasks(todayDate),
                    getDailyPrepTasks(tmwDate),
                    getPrepTaskItems(),
                    getDigitalRecipes()
                ]);
                setMorningTasks(todayData);
                setTomorrowTasks(tomorrowData);
                setAssignedCooks({});
                setAmountWarnings(new Set());
                setPrepItems(items);
                setDigitalRecipes(recipes);
            } else if (tab === 'night') {
                const tzDate = new Date(`${targetAssignDate}T12:00:00Z`);
                const [assignments, members, tasks] = await Promise.all([getAssignmentsForDate(tzDate), getTeamMembers(), getPrepTaskItems()]);
                setNightAssignments(assignments);
                setTeamMembers(members);
                setPrepItems(tasks);
            } else if (tab === 'recurring') {
                const [rules, bases] = await Promise.all([getAirTightRules(), getBaseIngredients()]);
                setAirTightRules(rules);
                setBaseIngredients(bases);
            } else if (tab === 'completed') {
                const data = await getCompletedPrepLogs();
                setCompletedLogs(data);
            } else if (tab === 'team') {
                const [members, tasks, cats, bases, recipes] = await Promise.all([getTeamMembers(), getPrepTaskItems(), getCategories(), getBaseIngredients(), getDigitalRecipes()]);
                setTeamMembers(members);
                setPrepItems(tasks);
                setCategories(cats);
                setBaseIngredients(bases);
                setDigitalRecipes(recipes);
            } else if (tab === 'defrosting') {
                try {
                    const [thawable, members, logs, rules] = await Promise.all([
                        getThawableIngredients(),
                        getTeamMembers(),
                        getCompletedPrepLogs(),
                        getRecurringRules()
                    ]);
                    setDefrostTasks(thawable);
                    setTeamMembers(members);
                    setCompletedLogs(logs);
                    setRecurringRules(rules);
                } catch (err) {
                    console.error("Tab data loading failed:", err);
                    alert(t('PrepSchedule.alert_defrost_load_failed'));
                }
            } else if (tab === 'airtight') {
                const [rules, tasks] = await Promise.all([getAirTightRules(), getPrepTaskItems()]);
                setAirTightRules(rules);
                setPrepItems(tasks);
            }
            loadedViews.current.add(viewKey);
            setIsLoading(false);
            setLoadFailed(false);
        } catch (err) {
            // Wifi drop or an app left open across an update: say so instead of an endless "Cargando".
            console.error('prep-schedule load failed', err);
            setLoadFailed(true);
            setIsLoading(false);
        }
    };

    useEffect(() => {
        loadDataForTab(activeTab);
    }, [activeTab, morningDate]);

    const handleActualChange = (ingredientId: string, value: string) => {
        setActuals(prev => ({ ...prev, [ingredientId]: value }));
        if (value && parseFloat(value) > 0) {
            setAmountWarnings(prev => { const n = new Set(prev); n.delete(ingredientId); return n; });
        }
    };

    const handleCompleteTask = guarded(async (task: PrepTask) => {
        if (task.completed) return;
        let actual = parseFloat(actuals[task.ingredientId]);
        if (isNaN(actual)) {
            actual = task.assignedAmount > 0 ? task.assignedAmount : (task.recurringAmount > 0 ? task.recurringAmount : 0);
        }
        if (actual <= 0) return;

        let cookId = assignedCooks[task.ingredientId];
        if (!cookId) {
            alert(t('PrepSchedule.err_select_cook'));
            return;
        }

        setCompleting(task.ingredientId);

        const res = await safeCall(() => postPrepTask({ action: 'complete', ingredientId: task.ingredientId, amount: actual, userIds: [cookId], assignmentId: task.assignmentId }));
        if (res?.success) {
            const cookName = prepUsers.find(u => u.id === cookId)?.name || 'Any Cook';
            setMorningTasks(prev => prev.map(t => t.ingredientId === task.ingredientId ? { ...t, completed: true, actualAmount: actual, completedBy: cookName } : t));
            setTomorrowTasks(prev => prev.map(t => t.ingredientId === task.ingredientId ? { ...t, completed: true, actualAmount: actual, completedBy: cookName } : t));
        }
        setCompleting(null);
    });

    const handleConfirmDeleteComplete = guarded(async () => {
        if (!deleteTaskCandidate || !deleteTaskReason) return;
        const task = deleteTaskCandidate;

        setCompleting(task.ingredientId);

        if (deleteTaskReason === 'MISTAKE') {
            const ok = task.assignmentId ? await safeCall(() => postPrepTask({ action: 'delete', assignmentId: task.assignmentId! })) : true;
            if (!ok) {
                setDeleteTaskCandidate(null);
                setDeleteTaskReason(null);
                setDeleteTaskCook('');
                setCompleting(null);
                return;
            }
            if (isTodayTasks) {
                setMorningTasks(prev => prev.filter(t => t.ingredientId !== task.ingredientId));
            } else {
                setTomorrowTasks(prev => prev.filter(t => t.ingredientId !== task.ingredientId));
            }
        } else if (deleteTaskReason === 'NOT_NECESSARY') {
            if (!deleteTaskCook) {
                alert(t('PrepSchedule.err_select_cook_short'));
                setCompleting(null);
                return;
            }
            const cook = prepUsers.find(u => u.id === deleteTaskCook);
            const cookName = cook ? cook.name : t('PrepSchedule.unknown_cook');
            const res = await safeCall(() => postPrepTask({ action: 'complete', ingredientId: task.ingredientId, amount: 0, userIds: [deleteTaskCook], assignmentId: task.assignmentId, note: `Not Necessary, skipped by ${cookName}` }));
            if (res === null) {
                // safeCall already told the cook what happened.
            } else if (res.success) {
                if (isTodayTasks) setMorningTasks(prev => prev.map(t => t.ingredientId === task.ingredientId ? { ...t, completed: true, actualAmount: 0, completedBy: cookName } : t));
                else setTomorrowTasks(prev => prev.map(t => t.ingredientId === task.ingredientId ? { ...t, completed: true, actualAmount: 0, completedBy: cookName } : t));
            } else {
                alert(t('PrepSchedule.err_update_task'));
            }
        }

        setDeleteTaskCandidate(null);
        setDeleteTaskReason(null);
        setDeleteTaskCook('');
        setCompleting(null);
    });

    const handleConfirmComplete = guarded(async () => {
        if (!completeCandidate || completionCooks.length === 0) return;
        const task = completeCandidate;
        const selectedCooks = [...completionCooks];

        // The popup is the only place the prepared amount is typed; no silent fallback to the recommended amount.
        const typed = parseFloat(actuals[task.ingredientId]);
        if (isNaN(typed) || typed <= 0) return;
        const actual = toTaskUnit(typed, task);

        setCompleteCandidate(null);
        setCompletionCooks([]);
        setCompleting(task.ingredientId);

        const res = await safeCall(() => postPrepTask({ action: 'complete', ingredientId: task.ingredientId, amount: actual, userIds: selectedCooks, assignmentId: task.assignmentId }));
        if (res === null) {
            // safeCall already told the cook what happened; the row goes back to Completar.
        } else if (res.success) {
            const cookNames = selectedCooks
                .map(id => prepUsers.find(u => u.id === id)?.name)
                .filter(Boolean)
                .join(', ');
            setMorningTasks(prev => prev.map(t => t.ingredientId === task.ingredientId
                ? { ...t, completed: true, actualAmount: actual, completedBy: cookNames } : t));
            setTomorrowTasks(prev => prev.map(t => t.ingredientId === task.ingredientId
                ? { ...t, completed: true, actualAmount: actual, completedBy: cookNames } : t));
            setLabelQueue(q => [...q, { ingredientId: task.ingredientId, name: task.ingredientName, cookNames, quantity: labelQuantity(task, actual), afterCompletion: true }]);
        } else {
            alert(t('PrepSchedule.err_update_task'));
        }
        setCompleting(null);
    });

    const handleUndoTask = guarded(async (task: PrepTask) => {
        if (!task.completed) return;
        setCompleting(task.ingredientId);
        const actual = task.actualAmount || 0;

        if (task.cleaningSessionId) {
            // Closed by a Hoja de limpieza: reverse raw, portions and merma together, reopen its sibling tasks.
            const undone = await safeCall(() => undoCleaningSession(task.cleaningSessionId!));
            if (undone && !undone.success) alert(undone.error);
            setCompleting(null);
            await safeCall(() => loadDataForTab('morning'));
            return;
        }

        const res = await safeCall(() => task.isDeepClean && task.assignmentId
            ? undoDeepCleanTask(task.ingredientId, task.assignmentId)
            : postPrepTask({ action: 'undo', ingredientId: task.ingredientId, amount: actual, assignmentId: task.assignmentId }));
        if (res?.success) {
            setMorningTasks(prev => prev.map(t => t.ingredientId === task.ingredientId ? { ...t, completed: false, actualAmount: null, completedBy: undefined } : t));
            setTomorrowTasks(prev => prev.map(t => t.ingredientId === task.ingredientId ? { ...t, completed: false, actualAmount: null, completedBy: undefined } : t));
        }
        setCompleting(null);
    });

    // Limpieza Profunda lives only in its own tab.
    const filteredMorningTasks = morningTasks.filter(t => {
        if (t.isDeepClean) return false;
        if (!t.category) return true;
        const normalized = t.category.trim().toLowerCase();
        return !normalized.includes('descongelar');
    });
    const filteredTomorrowTasks = tomorrowTasks.filter(t => {
        if (t.isDeepClean) return false;
        if (!t.category) return true;
        const normalized = t.category.trim().toLowerCase();
        return !normalized.includes('descongelar');
    });

    const sortedMorningTasks = [...filteredMorningTasks].sort((a, b) => Number(a.completed) - Number(b.completed));
    const sortedTomorrowTasks = [...filteredTomorrowTasks].sort((a, b) => Number(a.completed) - Number(b.completed));

    const filterByCook = (tasks: PrepTask[]) =>
        !cookFilter ? tasks : tasks.filter(task => {
            if (task.completed) {
                return task.completionCookIds?.includes(cookFilter) ?? false;
            }
            const assignedId = task.assignedCookName && task.assignedCookName !== 'Any Cook'
                ? task.assignedCookId : '';
            return assignedId === '' || assignedId === cookFilter;
        });

    const renderTaskTable = (tasksObj: PrepTask[], title: string, emptyMessage: string, isTodayList: boolean) => {
        if (tasksObj.length === 0) return (
            <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)', background: 'rgba(255,255,255,0.01)', borderRadius: '12px' }}>
                <Layers size={30} style={{ opacity: 0.3, margin: '0 auto 1rem auto' }} />
                <p>{emptyMessage}</p>
            </div>
        );

        const uncategorizedLabel = t('PrepSchedule.uncategorized');
        const catKey = (t: PrepTask) => (t.category || uncategorizedLabel).trim().toLowerCase();

        const groupedTasks = [...tasksObj].sort((a, b) => {
            const catCmp = catKey(a).localeCompare(catKey(b));
            if (catCmp !== 0) return catCmp;
            return a.ingredientName.localeCompare(b.ingredientName);
        });

        const groups = groupedTasks.reduce<Array<{ catName: string; tasks: typeof groupedTasks }>>((acc, task) => {
            const last = acc[acc.length - 1];
            if (!last || catKey(last.tasks[0]) !== catKey(task)) {
                acc.push({ catName: (task.category || uncategorizedLabel).trim(), tasks: [task] });
            } else {
                last.tasks.push(task);
            }
            return acc;
        }, []);

        const flatRows = groups.flatMap(({ catName, tasks: grp }) =>
            grp.map((task, idx) => ({ task, catName, idx, groupSize: grp.length }))
        );

        return (
            <div style={{ marginBottom: '2rem' }}>
                <h3 style={{ margin: '0 0 1rem 0', fontWeight: 'bold' }}>{title}</h3>
                <div className="glass-panel table-wrapper-responsive" style={{ overflow: 'auto', maxHeight: '75vh', padding: 0 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '100%' }}>
                        <thead style={{ position: 'sticky', top: 0, zIndex: 2, background: 'var(--bg-secondary)', boxShadow: 'inset 0 -1px 0 var(--border)' }}>
                            <tr style={{ background: 'rgba(255,255,255,0.05)', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                                <th className="hide-on-tablet" style={{ padding: '1rem', borderBottom: '1px solid var(--border)', width: '60px' }}></th>
                                <th className="hide-on-tablet" style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_category')}</th>
                                <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_task')}</th>
                                <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>{t('PrepSchedule.th_target')}</th>
                                <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center', minWidth: '120px' }}>{t('PrepSchedule.th_actual')}</th>
                                <th className="hide-on-tablet" style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>{t('PrepSchedule.th_unit')}</th>
                                <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', minWidth: '150px' }}>{t('PrepSchedule.th_preparer_assigned')}</th>
                                <th className="status-column-responsive" style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>{t('PrepSchedule.th_status')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {flatRows.map(({ task, catName, idx, groupSize }) => {
                                const isDone = task.completed;
                                const isProcessing = completing === task.ingredientId;

                                let recommendedTarget = 0;
                                if (task.airTightSuggestedAmount !== undefined && task.airTightSuggestedAmount > 0) {
                                    recommendedTarget = task.airTightSuggestedAmount;
                                } else if (task.hasRecurring) {
                                    recommendedTarget = task.recurringAmount;
                                } else if (task.hasNightShift) {
                                    recommendedTarget = task.assignedAmount;
                                } else {
                                    recommendedTarget = task.assignedAmount || 0; // Manual tasks
                                }

                                const rowBackground = isDone ? 'rgba(0,0,0,0.2)' : (
                                    task.isEmergency ? 'rgba(239, 68, 68, 0.1)' : 'rgba(59, 130, 246, 0.05)'
                                );

                                return (
                                    <tr key={task.ingredientId} style={{ borderBottom: '1px solid var(--border)', background: rowBackground, opacity: isDone ? 0.6 : 1, transition: 'background 0.2s' }}>
                                        <td className="hide-on-tablet" style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                                            {task.hasNightShift ? (
                                                <div style={{ background: 'rgba(245, 158, 11, 0.1)', padding: '0.6rem', borderRadius: '8px', display: 'inline-flex', justifyContent: 'center', alignItems: 'center' }}>
                                                    <MoonStar size={18} color="var(--warning)" />
                                                </div>
                                            ) : task.hasRecurring ? (
                                                <div style={{ background: 'rgba(168, 85, 247, 0.1)', padding: '0.6rem', borderRadius: '8px', display: 'inline-flex', justifyContent: 'center', alignItems: 'center' }}>
                                                    <Calendar size={18} color="#a855f7" />
                                                </div>
                                            ) : null}
                                        </td>
                                        {idx === 0 && (
                                            <td className="hide-on-tablet" rowSpan={groupSize} style={{ background: 'var(--surface-2, rgba(0,0,0,0.03))', verticalAlign: 'middle', fontWeight: 700, fontSize: '0.95rem', borderRight: '2px solid var(--border)', textAlign: 'center', padding: '1rem' }}>{catName}</td>
                                        )}
                                        <td style={{ padding: '0.8rem 1rem' }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                    {task.digitalRecipeId && (
                                                        <button
                                                            onClick={() => setViewingRecipeId(task.digitalRecipeId!)}
                                                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', padding: 0 }}
                                                            title={task.digitalRecipeName || t('PrepSchedule.view_recipe')}
                                                        >
                                                            <BookOpen size={16} color="var(--accent-primary)" />
                                                        </button>
                                                    )}
                                                    <span onClick={task.digitalRecipeId ? () => setViewingRecipeId(task.digitalRecipeId!) : undefined} style={{ fontSize: '0.95rem', textDecoration: isDone ? 'line-through' : 'none', color: task.digitalRecipeId ? 'var(--accent-primary)' : 'inherit', fontWeight: 500, cursor: task.digitalRecipeId ? 'pointer' : 'default' }}>{task.ingredientName}</span>
                                                    {task.isUrgent && !task.isEmergency && <span style={{ fontSize: '1.1rem' }} title={t('PrepSchedule.urgent_task')}>🚨</span>}
                                                </div>
                                                {task.isEmergency && (
                                                    <div style={{ fontSize: '0.85rem', color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(239, 68, 68, 0.15)', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid rgba(239, 68, 68, 0.3)', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', alignSelf: 'flex-start' }}>
                                                        <span style={{ fontSize: '1rem' }}>🚨</span> {t('PrepSchedule.emergency_critical_stock')}
                                                    </div>
                                                )}
                                                {task.suggestedBaseIngredientName && task.suggestedBaseAmount !== null && !task.isEmergency && (
                                                    <div style={{ fontSize: '0.85rem', color: 'var(--accent-primary)', fontWeight: 500, background: 'rgba(59, 130, 246, 0.05)', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid rgba(59, 130, 246, 0.2)' }}>
                                                        {t('PrepSchedule.suggestion_process', { amount: task.suggestedBaseAmount ?? 0, base: task.suggestedBaseIngredientName, task: task.ingredientName })}
                                                    </div>
                                                )}
                                            </div>
                                        </td>
                                        <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                                            <span style={{ fontSize: '1rem', fontWeight: 'bold', color: task.isEmergency ? '#ff4d4f' : 'var(--accent-primary)' }}>{task.isDeepClean && !recommendedTarget ? '—' : recommendedTarget}</span>
                                            <span className="show-on-tablet" style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginLeft: '0.4rem', fontWeight: 'normal' }}>{task.batchSize ? t('PrepSchedule.batch_unit') : displayMetric(task.metric)}</span>
                                            {task.batchSize && recommendedTarget > 0 ? (
                                                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>{batchEquals(task, recommendedTarget)}</div>
                                            ) : null}
                                        </td>
                                        <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                                            {isDone && task.isDeepClean ? (
                                                <Check size={20} color="var(--success)" style={{ verticalAlign: 'middle' }} />
                                            ) : isDone ? (
                                                <>
                                                    <span style={{ fontSize: '1rem', fontWeight: 'bold', color: 'var(--success)' }}>{task.actualAmount}</span>
                                                    {task.batchSize && task.actualAmount ? (
                                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>{batchEquals(task, task.actualAmount)}</div>
                                                    ) : null}
                                                </>
                                            ) : task.cleaningRawId ? (
                                                <span style={{ fontSize: '0.8rem', color: 'var(--accent-primary)', fontWeight: 600 }}>{t('Limpieza.inSheet')}</span>
                                            ) : null /* blank until completed: the amount is asked in the Completar popup */}
                                        </td>
                                        <td className="hide-on-tablet" style={{ padding: '0.8rem 1rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.95rem', fontWeight: 500 }}>
                                            {taskUnitLabel(task)}
                                        </td>
                                        <td style={{ padding: '0.8rem 1rem' }}>
                                            {(() => {
                                                const cellText = isDone
                                                    ? (task.completionCookNames?.length
                                                        ? task.completionCookNames.join(', ')
                                                        : (task.completedBy || t('PrepSchedule.any_cook')))
                                                    : (task.assignedCookName && task.assignedCookName !== 'Any Cook'
                                                        ? task.assignedCookName
                                                        : t('PrepSchedule.any_cook'));
                                                const cellBg = isDone ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)';
                                                return (
                                                    <span style={{ display: 'block', padding: '0.5rem 0.75rem', borderRadius: '8px', background: cellBg, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                                                        {cellText}
                                                    </span>
                                                );
                                            })()}
                                        </td>
                                        <td className="status-column-responsive" style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                                            {isProcessing ? (
                                                <div className="spinner" style={{ width: '20px', height: '20px', margin: '0 auto', borderTopColor: 'var(--accent-primary)' }} />
                                            ) : isDone ? (
                                                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', justifyContent: 'center' }}>
                                                    {task.isDeepClean ? (
                                                        <DeepCleanThumbs size={40} beforeThumbUrl={task.deepCleanBeforeThumbUrl ?? null} afterThumbUrl={task.deepCleanAfterThumbUrl ?? null} onOpen={() => setDeepCleanViewing(task)} />
                                                    ) : (
                                                    /* Etiqueta: print (or reprint) the label of a task already completed today. */
                                                    <button
                                                        aria-label={t('PrepSchedule.label_btn')}
                                                        title={t('PrepSchedule.label_btn')}
                                                        onClick={() => setLabelQueue(q => [...q, {
                                                            ingredientId: task.ingredientId, name: task.ingredientName,
                                                            cookNames: task.completionCookNames && task.completionCookNames.length > 0 ? task.completionCookNames.join(', ') : (task.completedBy || ''),
                                                            quantity: task.actualAmount ? labelQuantity(task, task.actualAmount) : undefined,
                                                        }])}
                                                        style={{ background: 'transparent', border: '1px solid var(--border)', borderRadius: '8px', color: 'var(--text-primary)', cursor: 'pointer', minWidth: '40px', minHeight: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', padding: '0.3rem 0.6rem', fontSize: '0.85rem' }}>
                                                        <Printer size={16} />
                                                        <span className="hide-on-tablet">{t('PrepSchedule.label_btn')}</span>
                                                    </button>
                                                    )}
                                                    {task.cleaningRawId && isTodayList ? (
                                                        /* Several bolas a day: the sheet opens again to log the next one; each bola is undone from its list. */
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                                                        <button onClick={() => { setCleaningView('bola'); setCleaningRawId(task.cleaningRawId!); }} className="btn-primary" style={{ padding: '0.4rem 0.7rem', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                                            {t('Limpieza.addBola')}
                                                        </button>
                                                        <button onClick={() => { setCleaningView('sobras'); setCleaningRawId(task.cleaningRawId!); }} style={{ padding: '0.4rem 0.7rem', fontSize: '0.85rem', whiteSpace: 'nowrap', background: 'transparent', border: '1px solid var(--accent-primary)', borderRadius: '8px', color: 'var(--accent-primary)', fontFamily: 'inherit', cursor: 'pointer' }}>
                                                            {t('Limpieza.useLeftovers')}
                                                        </button>
                                                        </div>
                                                    ) : (
                                                    <button onClick={() => handleUndoTask(task)} style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontSize: '0.85rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                        <span className="hide-on-tablet">{t('PrepSchedule.undo_btn')}</span>
                                                        <span className="show-on-tablet"><X size={16} /></span>
                                                    </button>
                                                    )}
                                                </div>
                                            ) : (
                                                <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
                                                    <button onClick={() => {
                                                    if (task.cleaningRawId) { setCleaningView('bola'); setCleaningRawId(task.cleaningRawId); return; }
                                                    if (task.isDeepClean) { setDeepCleanCandidate(task); return; }
                                                    // The prepared amount is asked in the popup, starting blank every time.
                                                    setActuals(prev => { const n = { ...prev }; delete n[task.ingredientId]; return n; });
                                                    setCompleteRecommended(recommendedTarget);
                                                    setCompleteUnit(task.metric);
                                                    setCompleteCandidate(task);
                                                    setCompletionCooks([]);
                                                }} className="btn-primary" style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                        <span className="hide-on-tablet">{t('PrepSchedule.complete_btn')}</span>
                                                        <span className="show-on-tablet"><Check size={16} /></span>
                                                    </button>
                                                    <button onClick={() => {
                                                        setIsTodayTasks(isTodayList);
                                                        setDeleteTaskCandidate(task);
                                                    }} className="btn-secondary" style={{ padding: '0.4rem 0.6rem', fontSize: '0.85rem', color: 'white', background: 'var(--danger)', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                        <span className="hide-on-tablet">{t('PrepSchedule.delete_btn')}</span>
                                                        <span className="show-on-tablet"><Trash2 size={16} /></span>
                                                    </button>
                                                </div>
                                            )}
                                        </td>
                                        </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
        );
    };

    const renderMorningPrep = () => {
        const tmwDateStr = new Date(new Date().setDate(new Date().getDate() + 1)).toLocaleDateString(t('Nav.sales') === 'Ventas' ? 'es-ES' : 'en-US', { weekday: 'long', month: 'short', day: 'numeric' });

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                <div style={{ display: 'flex', gap: '2rem', borderBottom: '1px solid var(--border)', paddingBottom: '1rem', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                            <div style={{ background: 'rgba(245, 158, 11, 0.1)', padding: '0.6rem', borderRadius: '8px', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                                <MoonStar size={16} color="var(--warning)" />
                            </div>
                            {t('PrepSchedule.legend_night')}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                            <div style={{ background: 'rgba(168, 85, 247, 0.1)', padding: '0.6rem', borderRadius: '8px', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                                <Calendar size={16} color="#a855f7" />
                            </div>
                            {t('PrepSchedule.legend_scheduled')}
                        </div>
                    </div>

                    <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <Clock size={18} color="var(--warning)" />
                            <span style={{ color: 'var(--text-secondary)' }}>{t('PrepSchedule.pending', { count: filteredMorningTasks.filter(t => !t.completed).length + filteredTomorrowTasks.filter(t => !t.completed).length })}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <Check size={18} color="var(--success)" />
                            <span style={{ color: 'var(--text-secondary)' }}>{t('PrepSchedule.completed', { count: filteredMorningTasks.filter(t => t.completed).length + filteredTomorrowTasks.filter(t => t.completed).length })}</span>
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: '0.5rem', background: 'rgba(255,255,255,0.04)', padding: '0.3rem', borderRadius: '999px', border: '1px solid var(--border)' }}>
                        <button
                            onClick={() => setDayView('hoy')}
                            style={{ padding: '0.4rem 1.1rem', borderRadius: '999px', border: 'none', cursor: 'pointer', fontWeight: dayView === 'hoy' ? 600 : 400, background: dayView === 'hoy' ? 'var(--accent-primary)' : 'transparent', color: dayView === 'hoy' ? '#fff' : 'var(--text-secondary)', transition: 'all 0.15s' }}>
                            {t('PrepSchedule.day_today')}
                        </button>
                        <button
                            onClick={() => setDayView('manana')}
                            style={{ padding: '0.4rem 1.1rem', borderRadius: '999px', border: 'none', cursor: 'pointer', fontWeight: dayView === 'manana' ? 600 : 400, background: dayView === 'manana' ? 'var(--accent-primary)' : 'transparent', color: dayView === 'manana' ? '#fff' : 'var(--text-secondary)', transition: 'all 0.15s' }}>
                            {t('PrepSchedule.day_tomorrow')}
                        </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.25rem' }}>{t('PrepSchedule.filter_by_cook')}</span>
                        <select
                            value={cookFilter}
                            onChange={(e) => setCookFilter(e.target.value)}
                            style={{ minWidth: '200px', padding: '0.5rem 0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)', fontSize: '0.95rem' }}>
                            <option value="">{t('PrepSchedule.all_cooks')}</option>
                            {prepUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </select>
                    </div>
                    {dayView === 'hoy' && (() => {
                        const fold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
                        const q = fold(quickAddQuery.trim());
                        const onList = new Set(morningTasks.map(mt => mt.ingredientId));
                        const options = prepItems
                            .filter(item => !fold(item.category?.name || '').includes('descongelar'))
                            .filter(item => !isDeepCleanCategory(item.category?.nameEs) && !isDeepCleanCategory(item.category?.name))
                            .filter(item => !q || fold(`${item.nameEs || ''} ${item.name}`).includes(q))
                            .slice(0, 40);
                        return (
                            <div style={{ position: 'relative' }}>
                                {!quickAddOpen ? (
                                    <button
                                        onClick={() => setQuickAddOpen(true)}
                                        className="btn-secondary"
                                        style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.5rem 0.9rem', borderRadius: '8px', fontSize: '0.95rem', whiteSpace: 'nowrap' }}>
                                        <Plus size={16} /> {t('PrepSchedule.quick_add_btn')}
                                    </button>
                                ) : (
                                    <>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                            <input
                                                autoFocus
                                                value={quickAddQuery}
                                                onChange={(e) => setQuickAddQuery(e.target.value)}
                                                placeholder={t('PrepSchedule.quick_add_placeholder')}
                                                style={{ width: '260px', maxWidth: '70vw', padding: '0.5rem 0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--accent-primary)', fontSize: '0.95rem' }} />
                                            <button
                                                onClick={() => { setQuickAddOpen(false); setQuickAddQuery(''); }}
                                                aria-label={t('PrepSchedule.cancel')}
                                                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: '0.4rem', display: 'flex' }}>
                                                <X size={18} />
                                            </button>
                                        </div>
                                        <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 30, width: '320px', maxWidth: '85vw', maxHeight: '320px', overflowY: 'auto', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: '10px', boxShadow: '0 10px 30px rgba(0,0,0,0.35)' }}>
                                            {options.length === 0 ? (
                                                <div style={{ padding: '0.8rem 1rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('PrepSchedule.quick_add_empty')}</div>
                                            ) : options.map(item => {
                                                const bags = !!item.storesBags;
                                                const already = !bags && onList.has(item.id);
                                                return (
                                                    <button
                                                        key={item.id}
                                                        disabled={already || quickAdding}
                                                        onClick={() => {
                                                            if (bags) { setOpenBagFor(item.id); setQuickAddOpen(false); setQuickAddQuery(''); }
                                                            else handleQuickAddTask(item.id);
                                                        }}
                                                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', width: '100%', textAlign: 'left', padding: '0.7rem 1rem', background: 'transparent', border: 'none', borderBottom: '1px solid var(--border)', color: already ? 'var(--text-secondary)' : 'var(--text-primary)', cursor: already ? 'default' : 'pointer', fontSize: '0.95rem' }}>
                                                        <span>{item.nameEs || item.name}</span>
                                                        {already && <span style={{ fontSize: '0.75rem', whiteSpace: 'nowrap' }}>{t('PrepSchedule.quick_add_already')}</span>}
                                                        {bags && <span style={{ fontSize: '0.75rem', whiteSpace: 'nowrap', color: 'var(--accent-primary)' }}>{t('BagStorage.store_btn')}</span>}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </div>
                        );
                    })()}
                </div>

                {isLoading ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('PrepSchedule.loading')}</div>
                ) : dayView === 'hoy' ? (
                    <>
                        {/* Guardar sobras: bags of corazón de cebolla, corazón de tomate…, each with its own weight. */}
                        <BagStorageStrip
                            cooks={prepUsers}
                            locale={locale === 'es' ? 'es' : 'en'}
                            openIngredientId={openBagFor}
                            onOpenHandled={() => setOpenBagFor(null)}
                            onStored={(labels) => setLabelQueue(q => [...q, ...labels.map(l => ({
                                ingredientId: l.ingredientId, name: l.name, cookNames: l.cookNames, quantity: l.quantity,
                                initialStorage: l.storage, afterCompletion: true,
                            }))])}
                        />
                        {renderTaskTable(filterByCook(sortedMorningTasks), t('PrepSchedule.today_table_title'), t('PrepSchedule.no_tasks_today'), true)}
                    </>
                ) : (
                    renderTaskTable(filterByCook(sortedTomorrowTasks), `${t('PrepSchedule.day_tomorrow')} - ${tmwDateStr}`, `${t('PrepSchedule.no_tasks_tomorrow')}${tmwDateStr}`, false)
                )}
            </div>
        );
    };

    const handleSaveNightShift = guarded(async () => {
        // Confirm step: the crew must see and accept the target day.
        const targetLabel = formatAssignTarget(targetAssignDate);
        const selectedCount = Object.keys(nightDrafts).filter(id => nightDrafts[id].selected).length;
        const confirmMsg = locale === 'es'
            ? `¿Asignar ${selectedCount} tarea(s) para: ${targetLabel}?`
            : `Assign ${selectedCount} task(s) for: ${targetLabel}?`;
        if (!confirm(confirmMsg)) return;

        // Keep the list on screen while saving; only the button shows progress.
        setSavingNight(true);
        const tzDate = new Date(`${targetAssignDate}T12:00:00Z`);
        const calculatedTasks = await getDailyPrepTasks(tzDate);

        const tasksPayload = Object.keys(nightDrafts)
            .filter(id => nightDrafts[id].selected)
            .map(id => {
                const cal = calculatedTasks.find(t => t.ingredientId === id);
                let qty = 0;
                if (cal) {
                    if (cal.airTightSuggestedAmount !== undefined && cal.airTightSuggestedAmount > 0) {
                        qty = cal.airTightSuggestedAmount;
                    } else if (cal.hasRecurring && cal.recurringAmount !== undefined) {
                        qty = cal.recurringAmount;
                    }
                }

                return {
                    ingredientId: id,
                    qty: qty,
                    userId: nightDrafts[id].userId || undefined,
                    urgent: nightDrafts[id].urgent
                };
            });



        const res = await assignNightShiftTasks(tasksPayload, targetAssignDate);
        setSavingNight(false);
        if (res.success) {
            // Sent: the server now holds these picks, so the kept draft goes.
            clearAssignDraftFor(targetAssignDate);
            // Refresh in the background while the confirmation shows.
            const refresh = loadDataForTab('night');
            alert(t('PrepSchedule.alert_tasks_assigned'));
            await refresh;
        } else {
            alert(t('PrepSchedule.alert_save_error', { error: res.error ?? '' }));
        }
    });

    // Every change is also kept on this tablet until it is sent or the day resets.
    const keepNightDraft = (id: string, entry: AssignDraftEntry) => {
        saveAssignDraftEntry(targetAssignDate, assignDateMode, id, entry);
        setNightDrafts(prev => ({ ...prev, [id]: entry }));
    };

    const handleNightDraftToggle = (id: string, isSelected: boolean) => {
        const current = nightDrafts[id] ?? serverAssignEntry(id);
        keepNightDraft(id, { ...current, selected: isSelected });
    };

    const handleNightDraftChange = (id: string, field: 'qty' | 'userId' | 'urgent', value: any) => {
        const current = nightDrafts[id] ?? serverAssignEntry(id);
        keepNightDraft(id, { ...current, [field]: value });
    };

    const renderNightShift = () => {
        const nightCatKey = (cat: string) => cat.trim().toLowerCase();
        const nightFold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const nightQuery = nightFold(nightSearch.trim());
        const nightAssignable = prepItems
            .filter(item => !(item.category?.name || 'Uncategorized').toLowerCase().includes('descongelar'))
            // Limpieza Profunda is assigned from its own tab.
            .filter(item => !isDeepCleanCategory(item.category?.nameEs) && !isDeepCleanCategory(item.category?.name))
            // Guardar sobras tasks are done from their strip on Hoy, never assigned.
            .filter(item => !item.storesBags);
        const nightSelectedCount = nightAssignable.filter(item => nightDrafts[item.id]?.selected).length;
        const keptForTarget = getAssignDraftFor(targetAssignDate);
        const nightUnsentCount = nightAssignable.filter(item => {
            const kept = keptForTarget[item.id];
            if (!kept) return false;
            const server = serverAssignEntry(item.id);
            return kept.selected !== server.selected || (kept.selected && (kept.userId !== server.userId || kept.urgent !== server.urgent));
        }).length;
        const nightFlatRows = (() => {
            const filtered = nightAssignable
                .filter(item => !nightQuery || nightFold(`${item.name || ''} ${item.nameEs || ''}`).includes(nightQuery))
                .map(item => ({ item, catName: (item.category?.nameEs || item.category?.name || t('PrepSchedule.uncategorized')).trim() }));
            filtered.sort((a, b) => {
                const catCmp = nightCatKey(a.catName).localeCompare(nightCatKey(b.catName));
                if (catCmp !== 0) return catCmp;
                return (a.item.name || '').localeCompare(b.item.name || '');
            });
            const groups: Array<{ catName: string; items: typeof filtered }> = [];
            for (const row of filtered) {
                const last = groups[groups.length - 1];
                if (!last || nightCatKey(last.catName) !== nightCatKey(row.catName)) {
                    groups.push({ catName: row.catName, items: [row] });
                } else {
                    last.items.push(row);
                }
            }
            return groups.flatMap(({ catName, items: grp }) =>
                grp.map(({ item }, idx) => ({ item, catName, idx, groupSize: grp.length }))
            );
        })();

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                {/* Target-day banner: the crew must always SEE which day they are building */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.85rem 1.25rem', borderRadius: '12px', background: 'rgba(59, 130, 246, 0.12)', border: '1px solid var(--accent-primary)', fontSize: '1.05rem', fontWeight: 600 }}>
                    <CalendarDays size={20} color="var(--accent-primary)" />
                    <span>{locale === 'es' ? 'Asignando tareas para:' : 'Assigning tasks for:'}</span>
                    <span style={{ color: 'var(--accent-primary)', textTransform: 'capitalize' }}>{formatAssignTarget(targetAssignDate)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '1rem', borderBottom: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <div style={{ display: 'flex', gap: '0.5rem', background: 'rgba(255,255,255,0.04)', padding: '0.3rem', borderRadius: '999px', border: '1px solid var(--border)', width: 'fit-content' }}>
                            <button
                                onClick={() => { setAssignDateMode('hoy'); setTargetAssignDate(getBusinessDate()); }}
                                style={{ padding: '0.4rem 1.1rem', borderRadius: '999px', border: 'none', cursor: 'pointer', fontWeight: assignDateMode === 'hoy' ? 600 : 400, background: assignDateMode === 'hoy' ? 'var(--accent-primary)' : 'transparent', color: assignDateMode === 'hoy' ? '#fff' : 'var(--text-secondary)', transition: 'all 0.15s' }}>
                                {t('PrepSchedule.day_today')}
                            </button>
                            <button
                                onClick={() => { setAssignDateMode('manana'); setTargetAssignDate(getNextBusinessDate()); }}
                                style={{ padding: '0.4rem 1.1rem', borderRadius: '999px', border: 'none', cursor: 'pointer', fontWeight: assignDateMode === 'manana' ? 600 : 400, background: assignDateMode === 'manana' ? 'var(--accent-primary)' : 'transparent', color: assignDateMode === 'manana' ? '#fff' : 'var(--text-secondary)', transition: 'all 0.15s' }}>
                                {t('PrepSchedule.day_tomorrow')}
                            </button>
                            <button
                                onClick={() => setAssignDateMode('otra')}
                                style={{ padding: '0.4rem 1.1rem', borderRadius: '999px', border: 'none', cursor: 'pointer', fontWeight: assignDateMode === 'otra' ? 600 : 400, background: assignDateMode === 'otra' ? 'var(--accent-primary)' : 'transparent', color: assignDateMode === 'otra' ? '#fff' : 'var(--text-secondary)', transition: 'all 0.15s' }}>
                                {t('PrepSchedule.other_date')}
                            </button>
                        </div>
                        {assignDateMode === 'otra' && (
                            <DatePicker value={targetAssignDate} onChange={setTargetAssignDate} locale={locale as 'es' | 'en'} />
                        )}
                    </div>
                    <button onClick={handleSaveNightShift} disabled={savingNight} className="btn-primary" style={{ padding: '0.6rem 1.2rem', borderRadius: '12px', display: 'flex', gap: '0.5rem', alignItems: 'center', opacity: savingNight ? 0.6 : 1 }}>
                        <Check size={18} /> {savingNight ? (locale === 'es' ? 'Guardando…' : 'Saving…') : t('PrepSchedule.save_and_assign')}
                    </button>
                </div>
                {!isLoading && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', width: '100%', maxWidth: '520px' }}>
                            <Search size={20} color="var(--text-secondary)" style={{ position: 'absolute', left: '14px', pointerEvents: 'none' }} />
                            <input
                                type="search"
                                inputMode="search"
                                enterKeyHint="search"
                                autoComplete="off"
                                autoCorrect="off"
                                spellCheck={false}
                                placeholder={t('PrepSchedule.assign_search_placeholder')}
                                aria-label={t('PrepSchedule.assign_search_placeholder')}
                                value={nightSearch}
                                onChange={(e) => setNightSearch(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Escape') setNightSearch(''); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                style={{ width: '100%', height: '48px', padding: '0 3.2rem 0 2.8rem', borderRadius: '12px', border: '1px solid var(--border)', background: 'var(--bg-secondary)', color: 'var(--text-primary)', fontSize: '16px', WebkitAppearance: 'none' }}
                            />
                            {nightSearch && (
                                <button
                                    type="button"
                                    onClick={() => setNightSearch('')}
                                    aria-label={t('PrepSchedule.assign_search_clear')}
                                    title={t('PrepSchedule.assign_search_clear')}
                                    style={{ position: 'absolute', right: '4px', width: '44px', height: '44px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'transparent', border: 'none', borderRadius: '10px', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                                    <X size={20} />
                                </button>
                            )}
                        </div>
                        {(nightQuery || nightSelectedCount > 0 || nightUnsentCount > 0) && (
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                {nightQuery && <span>{t('PrepSchedule.assign_search_showing', { shown: nightFlatRows.length, total: nightAssignable.length })}</span>}
                                {nightSelectedCount > 0 && <span>{t('PrepSchedule.assign_selected_count', { count: nightSelectedCount })}</span>}
                                {nightUnsentCount > 0 && <span style={{ color: 'var(--warning, #b45309)' }}>{t('PrepSchedule.assign_unsent_kept', { count: nightUnsentCount })}</span>}
                            </div>
                        )}
                    </div>
                )}
                {isLoading ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('PrepSchedule.loading_tasks')}</div>
                ) : nightQuery && nightFlatRows.length === 0 ? (
                    <div className="glass-panel" style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                        <span>{t('PrepSchedule.assign_search_empty', { query: nightSearch.trim() })}</span>
                        <button type="button" onClick={() => setNightSearch('')} style={{ padding: '0.6rem 1.2rem', borderRadius: '10px', border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer' }}>
                            {t('PrepSchedule.assign_search_clear')}
                        </button>
                    </div>
                ) : (
                    <div className="glass-panel table-wrapper-responsive" style={{ overflowX: 'auto', padding: 0 }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '100%' }}>
                            <thead>
                                <tr style={{ background: 'rgba(255,255,255,0.05)', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                                    <th className="hide-on-tablet" style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_category')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_task')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', minWidth: '150px' }}>{t('PrepSchedule.th_preparer')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>{t('PrepSchedule.th_urgent')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {nightFlatRows.map(({ item, catName, idx, groupSize }) => {
                                    const draft = nightDrafts[item.id] || { selected: false, qty: '', userId: '' };
                                    return (
                                        <tr key={item.id} style={{ borderBottom: '1px solid var(--border)', background: draft.selected ? 'rgba(59, 130, 246, 0.05)' : 'transparent', transition: 'background 0.2s' }}>
                                            {idx === 0 && (
                                                <td className="hide-on-tablet" rowSpan={groupSize} style={{ background: 'var(--surface-2, rgba(0,0,0,0.03))', verticalAlign: 'middle', fontWeight: 700, fontSize: '0.95rem', borderRight: '2px solid var(--border)', textAlign: 'center', padding: '1rem' }}>{catName}</td>
                                            )}
                                            <td style={{ padding: '0.5rem 1rem' }}>
                                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'pointer', margin: 0, padding: '0.5rem', borderRadius: '8px', transition: 'background 0.2s' }}>
                                                    <input type="checkbox" checked={draft.selected} onChange={(e) => handleNightDraftToggle(item.id, e.target.checked)} style={{ width: '1.2rem', height: '1.2rem', cursor: 'pointer' }} />
                                                    <span style={{ fontSize: '0.95rem' }}>{item.name}</span>
                                                </label>
                                            </td>
                                            <td style={{ padding: '0.5rem 1rem' }}>
                                                <select className="prep-dropdown-responsive" value={draft.userId} onChange={(e) => handleNightDraftChange(item.id, 'userId', e.target.value)} disabled={!draft.selected} style={{ width: '100%', padding: '0.5rem', borderRadius: '8px', background: draft.selected ? '#e6f2ff' : 'rgba(255,255,255,0.05)', color: draft.selected ? '#000080' : 'white', border: '1px solid var(--border)' }}>
                                                    <option value="">{t('PrepSchedule.any_cook')}</option>
                                                    {teamMembers.map(m => (
                                                        <option key={m.id} value={m.id}>{m.name}</option>
                                                    ))}
                                                </select>
                                            </td>
                                            <td style={{ padding: '0.5rem 1rem', textAlign: 'center' }}>
                                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: draft.selected ? 'pointer' : 'not-allowed', color: draft.urgent ? 'var(--danger)' : 'var(--text-secondary)' }}>
                                                    <input type="checkbox" checked={draft.urgent} onChange={(e) => handleNightDraftChange(item.id, 'urgent', e.target.checked)} disabled={!draft.selected} style={{ width: '1.2rem', height: '1.2rem' }} />
                                                </label>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        );
    };

    const renderDefrostingStation = () => {
        const activeCookNumber = defrostSubTab === 'cocinero1' ? 1 : 2;
        const activeIngredients = defrostTasks.filter((ing: any) => {
            const effectiveCook = ing.cookAssignmentOverride ?? ing.category?.cookAssignment ?? 1;
            return effectiveCook === activeCookNumber;
        });

        // Filter out completed tasks from today (operational business day, 5 AM NY cutover)
        const todayStr = getBusinessDate();

        const handleCompleteDefrost = guarded(async (ing: any) => {
            const qtyStr = defrostQuantities[ing.id];
            const userId = globalDefrostCook;
            if (!qtyStr || !userId) {
                alert(t('PrepSchedule.err_select_preparer_qty'));
                return;
            }

            setCompleting(ing.id);
            const res = await safeCall(() => postPrepTask({ action: 'complete', ingredientId: ing.id, amount: parseFloat(qtyStr), userIds: [userId] }));

            if (res === null) {
                // safeCall already told the cook what happened.
            } else if (res.success) {
                const logs = await safeCall(() => getCompletedPrepLogs());
                if (logs) setCompletedLogs(logs);
                setDefrostQuantities(prev => ({ ...prev, [ing.id]: '' }));
                // Thawed product: label it for the fridge (never back to the freezer).
                setLabelQueue(q => [...q, {
                    ingredientId: ing.id, name: ing.nameEs || ing.name,
                    cookNames: prepUsers.find(u => u.id === userId)?.name || '',
                    quantity: `${Number(parseFloat(qtyStr).toFixed(2))} ${displayMetric(ing.metric).toLowerCase()}`.trim(),
                    fridgeOnly: true, thawedQty: parseFloat(qtyStr), afterCompletion: true,
                }]);
            } else {
                alert(t('PrepSchedule.err_complete_task'));
            }
            setCompleting(null);
        });

        const handleUndoDefrost = guarded(async (ing: any, logs: any[]) => {
            if (!confirm(t('PrepSchedule.confirm_undo_defrost'))) return;
            setCompleting(ing.id);

            let successCount = 0;
            let failed = false;
            for (const log of logs) {
                const res = await safeCall(() => postPrepTask({ action: 'undo', ingredientId: ing.id, amount: log.actualAmount, assignmentId: log.id }));
                if (res === null) { failed = true; break; }
                if (res?.success) successCount++;
            }

            if (successCount > 0) {
                const freshLogs = await safeCall(() => getCompletedPrepLogs());
                if (freshLogs) setCompletedLogs(freshLogs);
            } else if (failed) {
                // safeCall already told the cook what happened.
            } else {
                alert(t('PrepSchedule.err_undo_task'));
            }
            setCompleting(null);
        });

        let pendingCount = 0;
        let completedCount = 0;

        activeIngredients.forEach((ing: any) => {
            const isCompletedToday = completedLogs.some((log: any) => {
                const logEstStr = getBusinessDate(new Date(log.completedAt));
                return log.ingredientName === ing.name && logEstStr === todayStr;
            });
            if (isCompletedToday) completedCount++;
            else pendingCount++;
        });

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid var(--border)', marginBottom: '1rem', paddingBottom: '0.5rem' }}>
                    <div style={{ display: 'flex' }}>
                        <button
                            onClick={() => setDefrostSubTab('cocinero1')}
                            style={{ padding: '0.8rem 1.5rem', background: 'transparent', border: 'none', borderBottom: defrostSubTab === 'cocinero1' ? '2px solid #3b82f6' : '2px solid transparent', color: defrostSubTab === 'cocinero1' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: defrostSubTab === 'cocinero1' ? 'bold' : 'normal', cursor: 'pointer', fontSize: '1.05rem', transition: '0.2s' }}>
                            {t('PrepSchedule.defrost_cook1_tab')}
                        </button>
                        <button
                            onClick={() => setDefrostSubTab('cocinero2')}
                            style={{ padding: '0.8rem 1.5rem', background: 'transparent', border: 'none', borderBottom: defrostSubTab === 'cocinero2' ? '2px solid #ef4444' : '2px solid transparent', color: defrostSubTab === 'cocinero2' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: defrostSubTab === 'cocinero2' ? 'bold' : 'normal', cursor: 'pointer', fontSize: '1.05rem', transition: '0.2s' }}>
                            {t('PrepSchedule.defrost_cook2_tab')}
                        </button>
                    </div>

                    <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', marginTop: '0.5rem' }}>
                        <select
                            value={globalDefrostCook}
                            onChange={(e) => setGlobalDefrostCook(e.target.value)}
                            style={{ padding: '0.6rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>
                            <option value="">{t('PrepSchedule.select_user')}</option>
                            {teamMembers.map(m => (
                                <option key={m.id} value={m.id}>{m.name}</option>
                            ))}
                        </select>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <Clock size={18} color="var(--warning)" />
                            <span style={{ color: 'var(--text-secondary)' }}>{t('PrepSchedule.pending', { count: pendingCount })}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <Check size={18} color="var(--success)" />
                            <span style={{ color: 'var(--text-secondary)' }}>{t('PrepSchedule.completed', { count: completedCount })}</span>
                        </div>
                    </div>
                </div>

                {isLoading ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('PrepSchedule.loading_station')}</div>
                ) : (
                    <div className="glass-panel" style={{ overflowX: 'auto', padding: 0 }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '800px' }}>
                            <thead>
                                <tr style={{ background: 'rgba(255,255,255,0.05)', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_defrost_task')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_suggested')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_quantity')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>{t('PrepSchedule.th_action')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {activeIngredients.length === 0 ? (
                                    <tr>
                                        <td colSpan={4} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                            {t('PrepSchedule.no_defrost_for_cook', { n: activeCookNumber })}
                                        </td>
                                    </tr>
                                ) : activeIngredients.map((ing: any) => {
                                    const taskName = ing.name;

                                    // Check if completed today by inspecting logs
                                    const completedLogsToday = completedLogs.filter((log: any) => {
                                        const logEstStr = getBusinessDate(new Date(log.completedAt));
                                        return log.ingredientName === taskName && logEstStr === todayStr;
                                    });

                                    const isCompletedToday = completedLogsToday.length > 0;

                                    const todayIndex = getBusinessDayOfWeek(getBusinessDate());
                                    const ruleForToday = recurringRules.find((r: any) => r.ingredientId === ing.id && r.dayOfWeek === todayIndex);
                                    const suggested = ruleForToday ? ruleForToday.amount : 0;

                                    if (isCompletedToday) {
                                        const totalQty = completedLogsToday.reduce((sum: number, log: any) => sum + log.actualAmount, 0);
                                        const preparers = Array.from(new Set(completedLogsToday.map((log: any) => log.completedBy))).join(', ');
                                        return (
                                            <tr key={ing.id} style={{ borderBottom: '1px solid var(--border)', background: 'rgba(16, 185, 129, 0.05)' }}>
                                                <td style={{ padding: '1rem', textDecoration: 'line-through', color: 'var(--text-secondary)' }}>{ing.nameEs || taskName}</td>
                                                <td colSpan={2} style={{ padding: '1rem', color: 'var(--success)', fontWeight: 'bold' }}>
                                                    {t('PrepSchedule.defrost_completed_by', { qty: totalQty, metric: displayMetric(ing.metric), by: preparers })}
                                                </td>
                                                <td style={{ padding: '1rem', textAlign: 'center' }}>
                                                    <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
                                                    <button
                                                        aria-label={t('PrepSchedule.label_btn')}
                                                        title={t('PrepSchedule.label_btn')}
                                                        onClick={() => setLabelQueue(q => [...q, {
                                                            ingredientId: ing.id, name: ing.nameEs || ing.name, cookNames: preparers,
                                                            quantity: `${Number(totalQty.toFixed(2))} ${displayMetric(ing.metric).toLowerCase()}`.trim(),
                                                            fridgeOnly: true, thawedQty: totalQty,
                                                        }])}
                                                        className="btn-secondary"
                                                        style={{ padding: '0.4rem 0.7rem', display: 'flex', alignItems: 'center' }}>
                                                        <Printer size={16} />
                                                    </button>
                                                    <button
                                                        disabled={completing === ing.id}
                                                        onClick={() => handleUndoDefrost(ing, completedLogsToday)}
                                                        className="btn-secondary"
                                                        style={{ padding: '0.4rem 0.8rem', color: 'var(--danger)', borderColor: 'rgba(239, 68, 68, 0.3)' }}>
                                                        {completing === ing.id ? t('PrepSchedule.reverting') : t('PrepSchedule.undo_btn')}
                                                    </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    }

                                    return (
                                        <tr key={ing.id} style={{ borderBottom: '1px solid var(--border)', transition: 'background 0.2s' }}>
                                            <td style={{ padding: '1rem', fontWeight: 500 }}>
                                                {ing.nameEs || taskName}
                                                {ing.parent?.inventory && (
                                                    <div style={{ fontSize: '0.8rem', fontWeight: 400, color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                                                        {t('PrepSchedule.defrost_stock', {
                                                            frozen: Number((ing.parent.inventory.frozenQty ?? 0).toFixed(2)),
                                                            fridge: Number((ing.parent.inventory.thawingQty ?? 0).toFixed(2)),
                                                            metric: displayMetric(ing.parent.metric || ing.metric).toLowerCase(),
                                                        })}
                                                    </div>
                                                )}
                                            </td>
                                            <td style={{ padding: '1rem' }}>
                                                <button
                                                    onClick={() => setDefrostQuantities(prev => ({ ...prev, [ing.id]: suggested.toString() }))}
                                                    title={t('PrepSchedule.click_autofill')}
                                                    style={{ background: 'rgba(59, 130, 246, 0.1)', color: '#3b82f6', border: '1px solid var(--border)', padding: '0.4rem 0.8rem', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', transition: '0.2s' }}>
                                                    {suggested} {displayMetric(ing.metric)}
                                                </button>
                                            </td>
                                            <td style={{ padding: '1rem' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        step="0.1"
                                                        value={defrostQuantities[ing.id] || ''}
                                                        onChange={(e) => setDefrostQuantities(prev => ({ ...prev, [ing.id]: e.target.value }))}
                                                        style={{ width: '80px', padding: '0.6rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}
                                                    />
                                                    <span style={{ color: 'var(--text-secondary)' }}>{displayMetric(ing.metric)}</span>
                                                </div>
                                            </td>
                                            <td style={{ padding: '1rem', textAlign: 'center' }}>
                                                <button
                                                    disabled={completing === ing.id}
                                                    onClick={() => handleCompleteDefrost(ing)}
                                                    className="btn-primary"
                                                    style={{ padding: '0.6rem 1rem', background: completing === ing.id ? 'var(--text-secondary)' : '#3b82f6', opacity: (!globalDefrostCook || !defrostQuantities[ing.id]) ? 0.5 : 1 }}>
                                                    {completing === ing.id ? t('PrepSchedule.processing') : t('PrepSchedule.complete_btn')}
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        );
    };

    const renderRecurringPrep = () => {
        // Group and sort prep items for dropdown
        const groupedItems: Record<string, any[]> = {};
        prepItems.forEach(item => {
            const cat = item.category?.nameEs || item.category?.name || t('PrepSchedule.uncategorized');
            if (cat.toLowerCase().includes('descongelar') || isDeepCleanCategory(cat)) return;
            if (!groupedItems[cat]) groupedItems[cat] = [];
            groupedItems[cat].push(item);
        });

        const sortedCats = Object.keys(groupedItems).sort((a, b) => a.localeCompare(b));
        sortedCats.forEach(cat => {
            groupedItems[cat].sort((a, b) => a.name.localeCompare(b.name));
        });

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '1rem', borderBottom: '1px solid var(--border)' }}>
                    <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('PrepSchedule.recurring_desc')}</p>
                    <button className="btn-primary" onClick={() => setShowRecurringForm(!showRecurringForm)} style={{ padding: '0.6rem 1.2rem', borderRadius: '12px' }}>
                        {showRecurringForm ? t('PrepSchedule.cancel') : t('PrepSchedule.new_recurring')}
                    </button>
                </div>

                {showRecurringForm && (
                    <div style={{ background: 'rgba(255,255,255,0.02)', padding: '1.5rem', borderRadius: '12px', border: '1px solid var(--border)', display: 'flex', gap: '1rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                        <div style={{ flex: 2, minWidth: '200px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('PrepSchedule.label_prep_task')}</label>
                            <select value={newRecurringTask} onChange={(e) => setNewRecurringTask(e.target.value)} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>
                                <option value="">{t('PrepSchedule.select_task')}</option>
                                {sortedCats.map(cat => (
                                    <optgroup key={cat} label={cat}>
                                        {groupedItems[cat].map(item => (
                                            <option key={item.id} value={item.id}>{item.name}</option>
                                        ))}
                                    </optgroup>
                                ))}
                            </select>
                        </div>
                        <div style={{ flex: 2, minWidth: '200px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('PrepSchedule.label_base_ingredient')}</label>
                            <select value={newRecurringBase} onChange={(e) => setNewRecurringBase(e.target.value)} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>
                                <option value="">{t('PrepSchedule.select_base')}</option>
                                {baseIngredients.map(item => (
                                    <option key={item.id} value={item.id}>{item.name}</option>
                                ))}
                            </select>
                        </div>
                        <div style={{ flex: 1, minWidth: '150px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{locale === 'es' ? 'Día de la Semana' : 'Day of Week'}</label>
                            <select value={newRecurringDay} onChange={(e) => setNewRecurringDay(e.target.value)} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>
                                <option value="0">{t('PrepSchedule.weekday', { day: 0 })}</option>
                                <option value="1">{t('PrepSchedule.weekday', { day: 1 })}</option>
                                <option value="2">{t('PrepSchedule.weekday', { day: 2 })}</option>
                                <option value="3">{t('PrepSchedule.weekday', { day: 3 })}</option>
                                <option value="4">{t('PrepSchedule.weekday', { day: 4 })}</option>
                                <option value="5">{t('PrepSchedule.weekday', { day: 5 })}</option>
                                <option value="6">{t('PrepSchedule.weekday', { day: 6 })}</option>
                            </select>
                            {newRecurringDay === '1' && <span style={{ fontSize: '0.75rem', color: 'var(--accent-primary)', marginTop: '0.2rem' }}>{t('PrepSchedule.covers_monday_rule')}</span>}
                            {newRecurringDay === '3' && <span style={{ fontSize: '0.75rem', color: 'var(--accent-primary)', marginTop: '0.2rem' }}>{t('PrepSchedule.covers_wednesday_rule')}</span>}
                        </div>
                        <div style={{ flex: 1, minWidth: '120px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{locale === 'es' ? 'Demanda Total (Porciones)' : 'Total Demand (Portions)'}</label>
                            <input type="number" step="0.01" min="0" value={newRecurringAmount} onChange={(e) => setNewRecurringAmount(e.target.value)} placeholder="0.0" style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
                        </div>
                        <button className="btn-primary" onClick={handleCreateRecurringRule} style={{ padding: '0.8rem 1.5rem', borderRadius: '8px', height: 'fit-content', background: 'linear-gradient(135deg, #a855f7, #6b21a8)' }}>
                            {locale === 'es' ? 'Guardar Regla' : 'Save Rule'}
                        </button>
                    </div>
                )}

                {isLoading ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('PrepSchedule.loading')}</div>
                ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.5rem' }}>
                        {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, idx) => {
                            const dayRules = recurringRules.filter(r => r.dayOfWeek === idx);
                            const displayDay = t('PrepSchedule.weekday', { day: idx });

                            return (
                                <div key={day} className="glass-panel" style={{ padding: '1.5rem', background: 'rgba(255,255,255,0.01)' }}>
                                    <h3 style={{ margin: '0 0 1rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem', fontSize: '1.1rem' }}>
                                        <Calendar size={18} color={dayRules.length > 0 ? "var(--accent-primary)" : "var(--text-secondary)"} /> {displayDay}
                                    </h3>
                                    {dayRules.length === 0 ? (
                                        <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', textAlign: 'center', padding: '1rem' }}>{t('PrepSchedule.no_tasks')}</div>
                                    ) : (
                                        dayRules.map(rule => (
                                            <div key={rule.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.03)', padding: '0.8rem', borderRadius: '8px', marginBottom: '0.5rem' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                    <strong style={{ fontSize: '1rem' }}>{rule.ingredient.name}</strong>
                                                    <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{rule.ingredient.category.nameEs || rule.ingredient.category.name}</span>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem' }}>
                                                    <div style={{ background: 'rgba(168, 85, 247, 0.1)', color: '#a855f7', padding: '0.3rem 0.6rem', borderRadius: '8px', fontWeight: 'bold' }}>
                                                        {rule.amount} {rule.ingredient.metric || 'kg'}
                                                    </div>
                                                    <button onClick={() => handleRemoveRecurringRule(rule.id)} style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}><Trash2 size={16} /></button>
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    const renderCompletedLogs = () => {
        const sortedLogs = [...completedLogs].sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

        const groupedLogs = sortedLogs.reduce((acc, log: any) => {
            const dateObj = new Date(log.completedAt);
            const rawMonthStr = dateObj.toLocaleDateString(locale === 'es' ? 'es-ES' : 'en-US', { month: 'long', year: 'numeric' });
            const monthYear = rawMonthStr.charAt(0).toUpperCase() + rawMonthStr.slice(1);

            const rawDayStr = dateObj.toLocaleDateString(locale === 'es' ? 'es-ES' : 'en-US', { weekday: 'long', day: 'numeric', month: 'long' });
            const dayStr = rawDayStr.charAt(0).toUpperCase() + rawDayStr.slice(1);

            if (!acc[monthYear]) acc[monthYear] = {};
            if (!acc[monthYear][dayStr]) acc[monthYear][dayStr] = [];

            acc[monthYear][dayStr].push(log);
            return acc;
        }, {} as Record<string, Record<string, typeof completedLogs>>);

        const monthKeys = Object.keys(groupedLogs);

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '1rem', borderBottom: '1px solid var(--border)' }}>
                    <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('PrepSchedule.logs_desc')}</p>
                </div>
                {isLoading ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('PrepSchedule.loading')}</div>
                ) : completedLogs.length === 0 ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)', background: 'rgba(255,255,255,0.01)', borderRadius: '12px' }}>
                        <p>{t('PrepSchedule.no_logs')}</p>
                    </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        {monthKeys.map((monthYear, mIdx) => {
                            const days = groupedLogs[monthYear];
                            const dayKeys = Object.keys(days);
                            const totalLogsInMonth = dayKeys.reduce((sum, day) => sum + days[day].length, 0);

                            return (
                                <details key={monthYear} open={mIdx === 0} style={{ background: 'rgba(255,255,255,0.02)', borderRadius: '12px', border: '1px solid var(--border)', overflow: 'hidden' }}>
                                    <summary style={{ padding: '1rem 1.5rem', cursor: 'pointer', fontWeight: 600, fontSize: '1.2rem', background: 'rgba(0,0,0,0.2)', borderBottom: '1px solid var(--border)', listStyle: 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                                            <Calendar size={18} color="var(--accent-primary)" />
                                            <span>{monthYear}</span>
                                        </div>
                                        <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', fontWeight: 'normal', background: 'rgba(255,255,255,0.1)', padding: '0.2rem 0.6rem', borderRadius: '12px' }}>{totalLogsInMonth} {locale === 'es' ? 'tareas' : 'tasks'}</span>
                                    </summary>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '1rem' }}>
                                        {dayKeys.map((dayStr, dIdx) => (
                                            <details key={dayStr} open={mIdx === 0 && dIdx === 0} style={{ background: 'rgba(255,255,255,0.02)', borderRadius: '8px', border: '1px solid var(--border)', marginLeft: '1rem', overflow: 'hidden' }}>
                                                <summary style={{ padding: '0.8rem 1.2rem', cursor: 'pointer', fontWeight: 500, fontSize: '1rem', background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid var(--border)', listStyle: 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                        <span style={{ color: 'var(--text-primary)' }}>{dayStr}</span>
                                                    </div>
                                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{days[dayStr].length} {locale === 'es' ? 'tareas' : 'tasks'}</span>
                                                </summary>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '1rem' }}>
                                                    {days[dayStr].map((log: any) => (
                                                        <div key={log.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)', padding: '1rem 1.5rem', borderRadius: '12px', border: '1px solid var(--border)' }}>
                                                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                <strong style={{ fontSize: '1.1rem' }}>{log.ingredientName}</strong>
                                                                <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{log.category} • {t('PrepSchedule.prepped_by', { name: log.completedBy ?? '' })}</span>
                                                            </div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '2rem' }}>
                                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                                                                    <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('PrepSchedule.th_quantity')}</span>
                                                                    <div style={{ color: 'var(--success)', fontWeight: 'bold' }}>
                                                                        {log.actualAmount} kg
                                                                    </div>
                                                                </div>
                                                                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                                                    {new Date(log.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </details>
                                        ))}
                                    </div>
                                </details>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    const handleAddTeamMember = guarded(async () => {
        const name = prompt(t('PrepSchedule.prompt_worker_name'));
        if (!name) return;
        setIsLoading(true);
        await addTeamMember(name);
        setTeamMembers(await getTeamMembers());
        setIsLoading(false);
    });

    const handleRemoveTeamMember = guarded(async (id: string, name: string) => {
        if (!confirm(locale === 'es'
            ? `¿Archivar al cocinero "${name}"? Ya no aparecerá en listas activas pero su historial se conservará.`
            : `Archive cook "${name}"? They will no longer appear in active lists but their history will be preserved.`
        )) return;
        setIsLoading(true);
        const res = await removeTeamMember(id);
        if (!res.success) {
            alert(res.error || (locale === 'es' ? 'Error al archivar' : 'Failed to archive'));
        } else {
            setTeamMembers(await getTeamMembers());
        }
        setIsLoading(false);
    });

    const [newTaskName, setNewTaskName] = useState('');
    const [newTaskCatId, setNewTaskCatId] = useState('');
    const [newTaskParentId, setNewTaskParentId] = useState('');
    const [newTaskMetric, setNewTaskMetric] = useState('units');
    const [newTaskSubtract, setNewTaskSubtract] = useState(false);
    const [newTaskRecipeId, setNewTaskRecipeId] = useState('');
    const [newTaskHervido, setNewTaskHervido] = useState(false);
    const [showAddTaskModal, setShowAddTaskModal] = useState(false);
    const [isManageOptionsOpen, setIsManageOptionsOpen] = useState(false);
    const [taskSearchQuery, setTaskSearchQuery] = useState('');

    const [showEditTaskModal, setShowEditTaskModal] = useState(false);
    const [editingTask, setEditingTask] = useState<any>(null);
    const [editTaskName, setEditTaskName] = useState('');
    const [editTaskCatId, setEditTaskCatId] = useState('');
    const [editTaskParentId, setEditTaskParentId] = useState('');
    const [editTaskMetric, setEditTaskMetric] = useState('units');
    const [editTaskSubtract, setEditTaskSubtract] = useState(false);
    const [editTaskRecipeId, setEditTaskRecipeId] = useState('');
    const [editTaskHervido, setEditTaskHervido] = useState(false);

    const handleAddPrepTask = guarded(async () => {
        if (!newTaskName) return alert(t('PrepSchedule.err_enter_task_name'));
        if (!newTaskCatId) return alert(t('PrepSchedule.err_select_category'));
        setIsLoading(true);
        await addPrepTaskItem(newTaskName, newTaskCatId, newTaskMetric, newTaskParentId || undefined, newTaskSubtract, newTaskRecipeId || undefined, newTaskHervido ? 'HERVIDO' : 'MANUAL');
        setPrepItems(await getPrepTaskItems());
        setNewTaskName('');
        setNewTaskCatId('');
        setNewTaskParentId('');
        setNewTaskMetric('units');
        setNewTaskSubtract(false);
        setNewTaskRecipeId('');
        setNewTaskHervido(false);
        setShowAddTaskModal(false);
        setIsLoading(false);
    });

    const handleOpenEditTask = (task: any) => {
        setEditingTask(task);
        setEditTaskName(task.name);
        setEditTaskCatId(task.categoryId);
        setEditTaskParentId(task.parentId || '');
        setEditTaskMetric(task.metric || 'units');
        setEditTaskSubtract(task.subtractFromInventory || false);
        setEditTaskRecipeId(task.digitalRecipeId || '');
        setEditTaskHervido(task.esfuerzo === 'HERVIDO');
        setShowEditTaskModal(true);
    };

    const handleSaveEditTask = guarded(async () => {
        if (!editTaskName) return alert(t('PrepSchedule.err_enter_task_name'));
        if (!editTaskCatId) return alert(t('PrepSchedule.err_select_category'));
        setIsLoading(true);
        await editPrepTaskItem(editingTask.id, editTaskName, editTaskCatId, editTaskMetric, editTaskParentId || undefined, editTaskSubtract, editTaskRecipeId || undefined, editTaskHervido ? 'HERVIDO' : 'MANUAL');
        setPrepItems(await getPrepTaskItems());
        setShowEditTaskModal(false);
        setEditingTask(null);
        setIsLoading(false);
    });

    const handleRemovePrepTask = guarded(async (id: string, uses: number) => {
        if (uses > 0) return alert(t('PrepSchedule.err_task_in_use'));
        if (!confirm(t('PrepSchedule.confirm_delete_task'))) return;
        setIsLoading(true);
        await removePrepTaskItem(id);
        setPrepItems(await getPrepTaskItems());
        setIsLoading(false);
    });

    const renderTeamAndTasks = () => {
        const query = taskSearchQuery.toLowerCase().trim();
        // Hoisted: the row map below names its callback param `t`, shadowing the translator.
        const editTaskTitle = t('PrepSchedule.edit_task');
        const deleteTaskTitle = t('PrepSchedule.delete_task_title');
        const cannotDeleteTitle = t('PrepSchedule.cannot_delete_in_use');
        const grouped: Record<string, Record<string, any[]>> = {};
        prepItems.forEach(item => {
            const cat = item.category?.nameEs || item.category?.name || t('PrepSchedule.uncategorized');
            let parent = item.parent?.name || t('PrepSchedule.base_tasks_group');
            // Explicitly classify 'Descongelar' without parent as belonging directly to the 'Descongelar Tasks' group to stand out
            if (cat === 'Descongelar' && !item.parentId) {
                parent = t('PrepSchedule.defrost_tasks_group');
            }

            if (query) {
                const matchesItem = item.name.toLowerCase().includes(query);
                const matchesParent = parent.toLowerCase().includes(query);
                if (!matchesItem && !matchesParent) return;
            }

            if (!grouped[cat]) grouped[cat] = {};
            if (!grouped[cat][parent]) grouped[cat][parent] = [];
            grouped[cat][parent].push(item);
        });

        return (
            <div style={{ display: 'flex', gap: '2rem' }}>
                <div className="glass-panel" style={{ flex: 1, padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '1rem' }}>
                        <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.8rem' }}><Users size={20} color="var(--accent-primary)" /> {locale === 'es' ? 'Cocineros' : 'Kitchen Workers'}</h3>
                        <button onClick={handleAddTeamMember} className="btn-primary" style={{ padding: '0.4rem 0.8rem', fontSize: '0.9rem' }}>{locale === 'es' ? '+ Agregar Cocinero' : '+ Add Worker'}</button>
                    </div>
                    {teamMembers.map(m => (
                        <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)', padding: '0.8rem 1rem', borderRadius: '8px' }}>
                            <span>{m.name}</span>
                            <button onClick={() => handleRemoveTeamMember(m.id, m.name)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--danger)' }}><Trash2 size={16} /></button>
                        </div>
                    ))}
                </div>

                <div className="glass-panel" style={{ flex: 2, padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
                        <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.8rem' }}><Layers size={20} color="#a855f7" /> {locale === 'es' ? 'Tareas de Prep Elegibles' : 'Eligible Prep Tasks'}</h3>
                        
                        <div style={{ display: 'flex', gap: '1rem', flex: 1, justifyContent: 'flex-end', alignItems: 'center' }}>
                            <div style={{ position: 'relative', flex: 1, maxWidth: '300px' }}>
                                <Search size={16} color="var(--text-secondary)" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
                                <input 
                                    type="text" 
                                    placeholder={t('PrepSchedule.placeholder_search_task')}
                                    value={taskSearchQuery}
                                    onChange={(e) => setTaskSearchQuery(e.target.value)}
                                    style={{ width: '100%', padding: '0.5rem 2rem', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-secondary)', color: 'var(--text-primary)', height: '36px' }}
                                />
                                {taskSearchQuery && (
                                    <button onClick={() => setTaskSearchQuery('')} style={{ background: 'transparent', border: 'none', position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                                        <X size={14} />
                                    </button>
                                )}
                            </div>
                            <button onClick={() => setIsManageOptionsOpen(true)} className="btn-secondary" style={{ padding: '0.5rem 1rem', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem', borderRadius: '8px', height: '36px', whiteSpace: 'nowrap' }}>
                                <Settings size={16} /> {locale === 'es' ? 'Gestionar Categorías' : 'Manage Categories'}
                            </button>
                            <button onClick={() => setShowAddTaskModal(true)} className="btn-primary" style={{ padding: '0.5rem 1rem', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem', borderRadius: '8px', height: '36px', whiteSpace: 'nowrap' }}>
                                <Plus size={16} /> {locale === 'es' ? 'Agregar Tarea' : 'Add Task'}
                            </button>
                        </div>
                    </div>

                    <div className="glass-panel" style={{ overflowX: 'auto', padding: 0, marginTop: '1rem' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '600px' }}>
                            <thead>
                                <tr style={{ background: 'rgba(255,255,255,0.05)', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_category')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>Base / {t('PrepSchedule.th_ingredient')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)' }}>{t('PrepSchedule.th_task')} / {t('PrepSchedule.th_metric')}</th>
                                    <th style={{ padding: '1rem', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>{t('PrepSchedule.th_actions')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {Object.keys(grouped).sort().map(catName => {
                                    const parents = grouped[catName];
                                    const catRows = Object.keys(parents).reduce((sum, p) => sum + parents[p].length, 0);
                                    let isFirstCatRow = true;

                                    return Object.keys(parents).sort().map(parentName => {
                                        const tasks = parents[parentName];
                                        const parRows = tasks.length;
                                        let isFirstParRow = true;

                                        return tasks.map(t => {
                                            const renderCat = isFirstCatRow;
                                            const renderPar = isFirstParRow;
                                            isFirstCatRow = false;
                                            isFirstParRow = false;

                                            return (
                                                <tr key={t.id} style={{ borderBottom: '1px solid var(--border)', transition: 'background 0.2s' }}>
                                                    {renderCat && <td rowSpan={catRows} style={{ padding: '1rem', verticalAlign: 'top', fontWeight: 'bold', borderRight: '1px solid var(--border)' }}>{catName}</td>}
                                                    {renderPar && <td rowSpan={parRows} style={{ padding: '1rem', verticalAlign: 'top', color: 'var(--text-secondary)', borderRight: '1px solid var(--border)' }}>{parentName}</td>}
                                                    <td style={{ padding: '0.8rem 1rem' }}>
                                                        <span style={{ fontSize: '0.95rem' }}>{t.name}</span>
                                                        <span style={{ marginLeft: '0.8rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>({t.metric})</span>
                                                    </td>
                                                    <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                                                        <div style={{ display: 'flex', justifyContent: 'center', gap: '0.8rem', alignItems: 'center' }}>
                                                            <button onClick={() => handleOpenEditTask(t)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-primary)' }} title={editTaskTitle}><Pencil size={16} /></button>
                                                            <button onClick={() => handleRemovePrepTask(t.id, t._count.usedInPreps)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: t._count.usedInPreps > 0 ? 'var(--text-secondary)' : 'var(--danger)' }} title={t._count.usedInPreps > 0 ? cannotDeleteTitle : deleteTaskTitle}><Trash2 size={16} /></button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        });
                                    });
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        );
    };

    const PrepRuleRow = ({ item, rules, level }: { item: any, rules: any[], level: number }) => {
        const rule = rules.find((r: any) => r.ingredientId === item.id && r.ruleType === 'REGULAR');
        const [activeDays, setActiveDays] = useState<number[]>(rule ? rule.activeDays || [] : []);
        const [calcMode, setCalcMode] = useState(rule ? rule.calculationMode || 'ALGORITHM' : 'ALGORITHM');
        const [fixedAmount, setFixedAmount] = useState<string>(rule && rule.fixedAmount !== null ? rule.fixedAmount.toString() : '');
        const [triggerThreshold, setTriggerThreshold] = useState<string>(rule && rule.triggerThreshold !== null ? rule.triggerThreshold.toString() : '');
        const daysShort = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];

        const hasChanges = () => {
            if (!rule && activeDays.length === 0) return false;
            // Simplified check to show save button (you could make it deeper if needed)
            return true;
        };

        const handleSave = guarded(async () => {
            const parsedAmount = parseFloat(fixedAmount);
            const parsedTrigger = parseFloat(triggerThreshold);
            await createOrUpdatePrepRule({
                ingredientId: item.id,
                ruleType: 'REGULAR',
                activeDays: activeDays,
                calculationMode: calcMode,
                fixedAmount: isNaN(parsedAmount) ? null : parsedAmount,
                coverageDays: [1], // Default 1 for alg mode backwards compatibility
                emergencyDays: 3,
                emergencyThreshold: 1.5,
                triggerThreshold: isNaN(parsedTrigger) ? null : parsedTrigger
            });
            loadDataForTab('airtight');
        });

        // If item has a parent, use the parent's inventory total stock. Otherwise, use the item's total stock if it's a base ingredient itself.
        const activeInventory = item.parent ? item.parent.inventory : item.inventory;
        const currentStock = activeInventory ? (activeInventory.frozenQty + activeInventory.thawingQty) : 0;
        const displayMetric = item.parent ? item.parent.metric : item.metric;

        return (
            <tr style={{ background: level === 0 ? 'var(--bg-secondary)' : 'transparent', borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '0.8rem 1rem', paddingLeft: level === 0 ? '1rem' : '3rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontWeight: level === 0 ? '600' : 'normal', color: 'var(--text-primary)' }}>{item.name}</span>
                        {level > 0 && <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>← {item.parent?.name}</span>}
                    </div>
                </td>
                <td style={{ padding: '0.8rem 1rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currentStock}</span> {displayMetric}
                </td>
                <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                    <input
                        type="number"
                        placeholder={t('PrepSchedule.placeholder_threshold')}
                        value={triggerThreshold}
                        onChange={(e) => setTriggerThreshold(e.target.value)}
                        style={{
                            width: '70px', padding: '0.4rem', borderRadius: '4px', border: '1px solid var(--border)',
                            background: 'var(--bg-primary)', color: 'var(--text-primary)', textAlign: 'center'
                        }}
                    />
                </td>
                <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                    <div style={{ display: 'flex', gap: '0.2rem', justifyContent: 'center' }}>
                        {daysShort.map((d, i) => (
                            <button
                                key={d}
                                onClick={() => setActiveDays(prev => prev.includes(i) ? prev.filter(x => x !== i) : [...prev, i])}
                                style={{
                                    width: '28px', height: '28px', borderRadius: '50%', border: 'none', cursor: 'pointer',
                                    background: activeDays.includes(i) ? 'var(--accent-primary)' : 'var(--border)',
                                    color: activeDays.includes(i) ? 'white' : 'var(--text-secondary)',
                                    fontSize: '0.8rem', fontWeight: 'bold'
                                }}
                            >
                                {d}
                            </button>
                        ))}
                    </div>
                </td>
                <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', justifyContent: 'center' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                            <input
                                type="checkbox"
                                checked={calcMode === 'ALGORITHM'}
                                onChange={(e) => setCalcMode(e.target.checked ? 'ALGORITHM' : 'MANUAL')}
                            /> {t('PrepSchedule.algorithm')}
                        </label>
                        <input
                            type="number"
                            placeholder={t('PrepSchedule.placeholder_amount')}
                            value={fixedAmount}
                            onChange={(e) => setFixedAmount(e.target.value)}
                            disabled={calcMode === 'ALGORITHM'}
                            style={{
                                width: '60px', padding: '0.4rem', borderRadius: '4px', border: '1px solid var(--border)',
                                background: calcMode === 'ALGORITHM' ? 'rgba(0,0,0,0.05)' : 'var(--bg-primary)'
                            }}
                        />
                    </div>
                </td>
                <td style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>
                    <button onClick={handleSave} className="btn-primary" style={{ padding: '0.4rem 0.8rem', fontSize: '0.8rem', opacity: hasChanges() ? 1 : 0.5 }}>
                        {t('PrepSchedule.save')}
                    </button>
                </td>
            </tr>
        );
    };

    const renderAirTightRules = () => {
        // Group by Categoría
        const grouped: Record<string, Record<string, any[]>> = {};
        prepItems.forEach(item => {
            const catName = item.category?.nameEs || item.category?.name || t('PrepSchedule.common_category');
            const parentName = item.parent?.name || 'Top Level';
            if (!grouped[catName]) grouped[catName] = {};
            if (!grouped[catName][parentName]) grouped[catName][parentName] = [];
            grouped[catName][parentName].push(item);
        });

        // Helper to quickly apply rule setting to all inside category
        const handleCategoryApplyAll = guarded(async (catName: string, categoryId: string) => {
            if (!confirm(t('PrepSchedule.confirm_apply_category', { category: catName }))) return;
            const res = await applyRulesToCategory(categoryId, {
                activeDays: [0, 1, 2, 3, 4, 5, 6],
                calculationMode: 'ALGORITHM',
                fixedAmount: null,
                coverageDays: [1]
            });
            if (res.success) {
                loadDataForTab('airtight');
            }
        });

        return (
            <MatrixErrorBoundary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '1rem', borderBottom: '1px solid var(--border)' }}>
                        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('PrepSchedule.rules_matrix_title')}</p>
                    </div>

                    {isLoading ? (
                        <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>{t('PrepSchedule.loading')}</div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
                            {Object.keys(grouped).sort().map(catName => {
                                const parents = grouped[catName];
                                // Get category ID roughly from first item to pass to mass action
                                const sampleItem = Object.values(parents)[0][0];
                                const categoryId = sampleItem?.categoryId;

                                return (
                                    <div key={catName} className="glass-panel" style={{ padding: '0', overflow: 'hidden' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-secondary)', padding: '1rem 1.5rem', borderBottom: '1px solid var(--border)' }}>
                                            <h3 style={{ margin: 0, fontWeight: 600 }}>{catName}</h3>
                                            {categoryId && (
                                                <button onClick={() => handleCategoryApplyAll(catName, categoryId)} className="btn-secondary" style={{ fontSize: '0.8rem', padding: '0.4rem 0.8rem' }}>
                                                    {t('PrepSchedule.apply_daily_algorithm_all')}
                                                </button>
                                            )}
                                        </div>
                                        <div style={{ overflowX: 'auto' }}>
                                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                                <thead>
                                                    <tr style={{ background: 'rgba(255,255,255,0.02)', textAlign: 'left', borderBottom: '1px solid var(--border)', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                                        <th style={{ padding: '0.8rem 1rem' }}>{t('PrepSchedule.th_insumo')}</th>
                                                        <th style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>{t('PrepSchedule.th_total_stock')}</th>
                                                        <th style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>{t('PrepSchedule.th_threshold')}</th>
                                                        <th style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>{t('PrepSchedule.th_production_window')}</th>
                                                        <th style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>{t('PrepSchedule.th_calculation')}</th>
                                                        <th style={{ padding: '0.8rem 1rem', textAlign: 'center' }}>{t('PrepSchedule.th_action')}</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {Object.keys(parents).sort().map(parentName => {
                                                        const items = parents[parentName] || [];
                                                        if (!items || items.length === 0) return null;

                                                        // Map top level if present
                                                        const topLevel = items.find(i => i?.parentId === null || i?.name === parentName) || items[0];
                                                        if (!topLevel) return null;

                                                        const children = items.filter(i => i?.id !== topLevel?.id);

                                                        return (
                                                            <React.Fragment key={`group-${parentName}`}>
                                                                {topLevel && <PrepRuleRow item={topLevel} rules={airTightRules || []} level={0} />}
                                                                {children?.map(child => (
                                                                    child && <PrepRuleRow key={child.id} item={child} rules={airTightRules || []} level={1} />
                                                                ))}
                                                            </React.Fragment>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </MatrixErrorBoundary>
        );
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', maxWidth: '1200px', margin: '0 auto' }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                    <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem', color: 'var(--text-primary)' }}>{t('PrepSchedule.title')}</h1>
                    <p style={{ color: 'var(--text-secondary)' }}>{t('PrepSchedule.subtitle')}</p>
                </div>
                <div className="glass-panel" style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem 1.5rem', borderRadius: '16px' }}>
                    <div style={{ background: 'rgba(59, 130, 246, 0.2)', padding: '0.8rem', borderRadius: '12px' }}>
                        <Layers size={24} color="var(--accent-primary)" />
                    </div>
                    <div>
                        <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{t('PrepSchedule.focus_date')}</div>
                        <div style={{ fontWeight: 600, fontSize: '1.1rem' }}>{new Date().toLocaleDateString(t('Nav.sales') === 'Ventas' ? 'es-ES' : 'en-US', { weekday: 'short', month: 'long', day: 'numeric' })}</div>
                    </div>
                </div>
            </div>

            {/* Main Tabs Container */}
            <div className="glass-panel" style={{ padding: '0' }}>
                {loadFailed && (
                    <div role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', padding: '0.9rem 1.2rem', background: 'rgba(239,68,68,0.12)', borderBottom: '1px solid rgba(239,68,68,0.35)', color: 'var(--text-primary)' }}>
                        <span>{t('PrepSchedule.err_load_list')}</span>
                        <button onClick={() => loadDataForTab(activeTab)} className="btn-primary" style={{ padding: '0.5rem 1rem', whiteSpace: 'nowrap' }}>{t('PrepSchedule.retry_btn')}</button>
                    </div>
                )}

                {/* Tab Controls */}
                <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', background: 'rgba(0,0,0,0.1)' }}>
                    <button
                        onClick={() => setActiveTab('morning')}
                        style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'morning' ? '2px solid var(--accent-primary)' : '2px solid transparent', color: activeTab === 'morning' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'morning' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                        <ChefHat size={20} color={activeTab === 'morning' ? 'var(--accent-primary)' : 'inherit'} />
                        {t('PrepSchedule.tab_morning')}
                    </button>
                    <button
                        onClick={() => setActiveTab('night')}
                        style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'night' ? '2px solid var(--warning)' : '2px solid transparent', color: activeTab === 'night' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'night' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                        <MoonStar size={20} color={activeTab === 'night' ? 'var(--warning)' : 'inherit'} />
                        {t('PrepSchedule.tab_night')}
                    </button>
                    <button
                        onClick={() => setActiveTab('defrosting')}
                        style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'defrosting' ? '2px solid #3b82f6' : '2px solid transparent', color: activeTab === 'defrosting' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'defrosting' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                        <Snowflake size={20} color={activeTab === 'defrosting' ? '#3b82f6' : 'inherit'} />
                        {t('PrepSchedule.tab_defrosting')}
                    </button>
                    <button
                        onClick={() => setActiveTab('deepclean')}
                        style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'deepclean' ? '2px solid #14b8a6' : '2px solid transparent', color: activeTab === 'deepclean' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'deepclean' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                        <Sparkles size={20} color={activeTab === 'deepclean' ? '#14b8a6' : 'inherit'} />
                        {t('DeepClean.tab')}
                    </button>
                    {isAdmin && (
                        <>
                            <button
                                onClick={() => setActiveTab('thawschedule')}
                                style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'thawschedule' ? '2px solid #06b6d4' : '2px solid transparent', color: activeTab === 'thawschedule' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'thawschedule' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                                <CalendarDays size={20} color={activeTab === 'thawschedule' ? '#06b6d4' : 'inherit'} />
                                {t('PrepSchedule.tab_thaw_schedule')}
                            </button>
                            <button
                                onClick={() => setActiveTab('recurring')}
                                style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'recurring' ? '2px solid #a855f7' : '2px solid transparent', color: activeTab === 'recurring' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'recurring' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                                <Repeat size={20} color={activeTab === 'recurring' ? '#a855f7' : 'inherit'} />
                                {t('PrepSchedule.tab_recurring')}
                            </button>
                            <button
                                onClick={() => setActiveTab('completed')}
                                style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'completed' ? '2px solid var(--success)' : '2px solid transparent', color: activeTab === 'completed' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'completed' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                                <Check size={20} color={activeTab === 'completed' ? 'var(--success)' : 'inherit'} />
                                {t('PrepSchedule.tab_logs')}
                            </button>
                            <button
                                onClick={() => setActiveTab('team')}
                                style={{ flex: 1, padding: '1.2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', background: 'transparent', border: 'none', borderBottom: activeTab === 'team' ? '2px solid var(--accent-secondary)' : '2px solid transparent', color: activeTab === 'team' ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: activeTab === 'team' ? 600 : 400, fontSize: '1.1rem', cursor: 'pointer', transition: 'all 0.2s' }}>
                                <Users size={20} color={activeTab === 'team' ? 'var(--accent-secondary)' : 'inherit'} />
                                {t('PrepSchedule.tab_team')}
                            </button>
                        </>
                    )}
                </div>

                {/* Tab Output Section */}
                <div style={{ padding: '2rem' }}>
                    {activeTab === 'morning' && renderMorningPrep()}
                    {activeTab === 'night' && renderNightShift()}
                    {activeTab === 'recurring' && renderAirTightRules()}
                    {activeTab === 'completed' && renderCompletedLogs()}
                    {activeTab === 'team' && renderTeamAndTasks()}
                    {activeTab === 'defrosting' && renderDefrostingStation()}
                    {activeTab === 'thawschedule' && <WeeklyThawScheduleGrid />}
                    {activeTab === 'deepclean' && <DeepCleanTab cooks={prepUsers} />}
                </div>

            </div>

            {/* DELETE MODAL */}
            {deleteTaskCandidate && (
                <div style={{
                    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)',
                    zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem'
                }}>
                    <div style={{ background: 'var(--bg-primary)', padding: '2rem', borderRadius: '12px', width: '400px', maxWidth: '100%', border: '1px solid var(--border)' }}>
                        <h3 style={{ margin: '0 0 1rem 0' }}>{t('PrepSchedule.delete_task_title')}</h3>
                        <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem' }}>{deleteTaskCandidate.ingredientName}</p>

                        {!deleteTaskReason ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                <button onClick={() => setDeleteTaskReason('NOT_NECESSARY')} className="btn-secondary" style={{ padding: '0.8rem', width: '100%', justifyContent: 'center' }}>
                                    {t('PrepSchedule.reason_not_necessary')}
                                </button>
                                {isTodayTasks && (
                                    <button onClick={() => setDeleteTaskReason('MISTAKE')} className="btn-secondary" style={{ padding: '0.8rem', width: '100%', justifyContent: 'center', color: 'var(--danger)', borderColor: 'rgba(239, 68, 68, 0.3)' }}>
                                        {t('PrepSchedule.reason_mistake')}
                                    </button>
                                )}
                                <div style={{ marginTop: '1rem', display: 'flex', justifyContent: 'center' }}>
                                    <button onClick={() => setDeleteTaskCandidate(null)} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('PrepSchedule.cancel')}</button>
                                </div>
                            </div>
                        ) : deleteTaskReason === 'MISTAKE' ? (
                            <div>
                                <p style={{ marginBottom: '1.5rem', color: 'var(--danger)' }}>{t('PrepSchedule.confirm_permanent_delete')}</p>
                                <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
                                    <button onClick={() => setDeleteTaskReason(null)} className="btn-secondary">{t('PrepSchedule.back')}</button>
                                    <button onClick={handleConfirmDeleteComplete} className="btn-primary" style={{ background: 'var(--danger)' }}>{t('PrepSchedule.delete_btn')}</button>
                                </div>
                            </div>
                        ) : (
                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>{t('PrepSchedule.authorized_by')}</label>
                                <select value={deleteTaskCook} onChange={(e) => setDeleteTaskCook(e.target.value)} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)', marginBottom: '1.5rem' }}>
                                    <option value="">{t('PrepSchedule.select_user')}</option>
                                    {prepUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                                </select>
                                <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
                                    <button onClick={() => setDeleteTaskReason(null)} className="btn-secondary">{t('PrepSchedule.back')}</button>
                                    <button onClick={handleConfirmDeleteComplete} className="btn-primary" disabled={!deleteTaskCook}>{t('PrepSchedule.confirm')}</button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* COMPLETE TASK MODAL */}
            {completeCandidate && (
                <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
                    <div style={{ background: 'var(--bg-primary)', padding: '2rem', borderRadius: '12px', width: '400px', maxWidth: '100%', border: '1px solid var(--border)' }}>
                        <h3 style={{ margin: '0 0 0.5rem 0' }}>{t('PrepSchedule.complete_modal_title')}</h3>
                        <p style={{ color: 'var(--text-secondary)', marginBottom: '1.25rem' }}>{completeCandidate.ingredientName}</p>
                        <label htmlFor="complete-amount" style={{ display: 'block', fontWeight: 600, marginBottom: '0.5rem' }}>{t('PrepSchedule.complete_amount_label')}</label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.4rem' }}>
                            <input id="complete-amount" type="number" inputMode="decimal" step="0.01" min="0" autoFocus
                                value={actuals[completeCandidate.ingredientId] || ''}
                                onChange={(e) => handleActualChange(completeCandidate.ingredientId, e.target.value)}
                                style={{ width: '130px', height: '48px', padding: '0 0.75rem', border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: '1.2rem', fontWeight: 600, textAlign: 'center' }} />
                            {unitChoicesFor(completeCandidate).length > 0 ? (
                                <select aria-label={t('PrepSchedule.th_unit')} value={completeUnit} onChange={(e) => setCompleteUnit(e.target.value)}
                                    style={{ height: '48px', padding: '0 0.6rem', border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: '1rem' }}>
                                    {unitChoicesFor(completeCandidate).map(u => <option key={u} value={u}>{displayMetric(u)}</option>)}
                                </select>
                            ) : (
                                <span style={{ color: 'var(--text-secondary)' }}>{completeCandidate.batchSize ? taskUnitLabel(completeCandidate) : displayMetric(completeCandidate.isPortioned ? 'units' : completeCandidate.metric)}</span>
                            )}
                        </div>
                        {completeUnit !== completeCandidate.metric && parseFloat(actuals[completeCandidate.ingredientId]) > 0 && unitChoicesFor(completeCandidate).length > 0 && (
                            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: '0 0 0.4rem 0' }}>
                                = {toTaskUnit(parseFloat(actuals[completeCandidate.ingredientId]), completeCandidate)} {displayMetric(completeCandidate.metric).toLowerCase()}
                            </p>
                        )}
                        {completeCandidate.batchSize && parseFloat(actuals[completeCandidate.ingredientId]) > 0 ? (
                            <p style={{ color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 600, margin: '0 0 0.4rem 0' }}>
                                {batchEquals(completeCandidate, parseFloat(actuals[completeCandidate.ingredientId]))}
                            </p>
                        ) : null}
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: '0 0 1.25rem 0' }}>
                            {t('PrepSchedule.complete_recommended', { amount: completeRecommended, unit: (completeCandidate.batchSize ? t('PrepSchedule.batch_unit') : displayMetric(completeCandidate.metric)).toLowerCase() })}
                        </p>
                        <p style={{ fontWeight: 600, margin: '0 0 0.5rem 0' }}>{t('PrepSchedule.complete_title')}</p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.5rem' }}>
                            {prepUsers.map(u => (
                                <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minHeight: '44px', cursor: 'pointer', padding: '0.5rem 0.75rem', borderRadius: '8px', background: completionCooks.includes(u.id) ? 'rgba(34,197,94,0.1)' : 'transparent', border: `1px solid ${completionCooks.includes(u.id) ? 'rgba(34,197,94,0.4)' : 'var(--border)'}`, transition: 'all 0.15s' }}>
                                    <input type="checkbox" checked={completionCooks.includes(u.id)}
                                        onChange={() => setCompletionCooks(prev => prev.includes(u.id) ? prev.filter(id => id !== u.id) : [...prev, u.id])}
                                        style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: 'var(--accent-primary)' }} />
                                    <span style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>{u.name}</span>
                                </label>
                            ))}
                        </div>
                        <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
                            <button onClick={() => { setCompleteCandidate(null); setCompletionCooks([]); }} className="btn-secondary">
                                {t('PrepSchedule.cancel')}
                            </button>
                            <button onClick={handleConfirmComplete} className="btn-primary" disabled={completionCooks.length === 0 || !(parseFloat(actuals[completeCandidate.ingredientId]) > 0)}>
                                {t('PrepSchedule.confirm')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {deepCleanCandidate && (
                <DeepCleanCompleteModal
                    ingredientId={deepCleanCandidate.ingredientId}
                    taskName={deepCleanCandidate.ingredientName}
                    assignmentId={deepCleanCandidate.assignmentId}
                    cooks={prepUsers}
                    onClose={() => setDeepCleanCandidate(null)}
                    onDone={({ assignmentId, cookNames, beforeThumbUrl, afterThumbUrl }) => {
                        const id = deepCleanCandidate.ingredientId;
                        const done = (t: PrepTask): PrepTask => t.ingredientId === id
                            ? { ...t, completed: true, actualAmount: 1, completedBy: cookNames, completionCookNames: cookNames ? cookNames.split(', ') : t.completionCookNames, assignmentId: assignmentId ?? t.assignmentId, deepCleanBeforeThumbUrl: beforeThumbUrl, deepCleanAfterThumbUrl: afterThumbUrl }
                            : t;
                        setMorningTasks(prev => prev.map(done));
                        setTomorrowTasks(prev => prev.map(done));
                        setDeepCleanCandidate(null);
                    }}
                />
            )}

            {deepCleanViewing && (
                <DeepCleanPhotoViewer
                    title={deepCleanViewing.ingredientName}
                    beforeUrl={deepCleanViewing.deepCleanBeforeThumbUrl ? deepCleanViewing.deepCleanBeforeThumbUrl.replace(/-thumb\.jpg$/, '.jpg') : null}
                    afterUrl={deepCleanViewing.deepCleanAfterThumbUrl ? deepCleanViewing.deepCleanAfterThumbUrl.replace(/-thumb\.jpg$/, '.jpg') : null}
                    onClose={() => setDeepCleanViewing(null)}
                />
            )}

            {labelQueue.length > 0 && (
                <LabelPrintModal
                    key={`${labelQueue[0].ingredientId}-${labelQueue.length}`}
                    ingredientId={labelQueue[0].ingredientId}
                    fallbackName={labelQueue[0].name}
                    cookNames={labelQueue[0].cookNames}
                    initialQuantity={labelQueue[0].quantity}
                    fridgeOnly={labelQueue[0].fridgeOnly}
                    thawedQty={labelQueue[0].thawedQty}
                    initialStorage={labelQueue[0].initialStorage}
                    remaining={labelQueue.length - 1}
                    afterCompletion={labelQueue[0].afterCompletion}
                    locale={locale === 'es' ? 'es' : 'en'}
                    onClose={() => setLabelQueue(q => q.slice(1))}
                />
            )}

            {cleaningRawId && (
                <CleaningSheet
                    rawId={cleaningRawId}
                    initialView={cleaningView}
                    locale={locale === 'es' ? 'es' : 'en'}
                    onClose={() => setCleaningRawId(null)}
                    onChanged={() => loadDataForTab('morning')}
                    onDone={(produced, cookNames) => {
                        setCleaningRawId(null);
                        loadDataForTab('morning');
                        setLabelQueue(q => [...q, ...produced.map(pr => ({
                            ingredientId: pr.ingredientId, name: pr.name, cookNames,
                            quantity: `${pr.qty} ${locale === 'es' ? 'porciones' : 'portions'}`,
                            afterCompletion: true,
                        }))]);
                    }}
                />
            )}

            {/* ADD TASK MODAL */}
            {showAddTaskModal && (
                <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
                    <div style={{ background: 'var(--bg-primary)', padding: '2rem', borderRadius: '12px', width: '500px', maxWidth: '100%', border: '1px solid var(--border)' }}>
                        <h3 style={{ margin: '0 0 1.5rem 0' }}>{t('PrepSchedule.add_task_title')}</h3>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{locale === 'es' ? 'Nombre de la Tarea' : 'Task Name'}</label>
                                <input type="text" placeholder={t('PrepSchedule.placeholder_task_name')} value={newTaskName} onChange={e => setNewTaskName(e.target.value)} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
                            </div>

                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('PrepSchedule.th_category')}</label>
                                <SearchableSelect
                                    value={newTaskCatId}
                                    onChange={(val) => setNewTaskCatId(val)}
                                    options={[{ value: '', label: t('PrepSchedule.select_category_placeholder') }, ...[...categories].sort((a, b) => a.name.localeCompare(b.name)).map(c => ({ value: c.id, label: c.name }))]}
                                    placeholder={t('PrepSchedule.select_category_placeholder')}
                                />
                            </div>

                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{locale === 'es' ? 'Enlace a Ingrediente Base (Opcional)' : 'Base Ingredient Link (Optional)'}</label>
                                <SearchableSelect
                                    value={newTaskParentId}
                                    onChange={(val) => setNewTaskParentId(val)}
                                    options={[{ value: '', label: t('PrepSchedule.none_option') }, ...[...baseIngredients].sort((a, b) => a.name.localeCompare(b.name)).map(b => ({ value: b.id, label: b.name }))]}
                                    placeholder={t('PrepSchedule.none_option')}
                                />
                            </div>

                            <div>
                                <label style={{ marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                    <BookOpen size={16} color="var(--accent-primary)" />
                                    {locale === 'es' ? 'Vincular con Receta (Aparecerá en Preparaciones)' : 'Link to Recipe Book'}
                                </label>
                                <SearchableSelect
                                    value={newTaskRecipeId}
                                    onChange={(val) => setNewTaskRecipeId(val)}
                                    options={[{ value: '', label: t('PrepSchedule.none_option') }, ...[...digitalRecipes].sort((a, b) => a.name.localeCompare(b.name)).map(r => ({ value: r.id, label: `${r.recipeCode} - ${r.name}` }))]}
                                    placeholder={t('PrepSchedule.none_option')}
                                />
                            </div>

                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{locale === 'es' ? 'Unidad / Métrica' : 'Unit / Metric'}</label>
                                <select value={newTaskMetric} onChange={e => setNewTaskMetric(e.target.value)} disabled={!!newTaskParentId} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: newTaskParentId ? 'rgba(255,255,255,0.05)' : 'var(--bg-secondary)', color: newTaskParentId ? 'var(--text-secondary)' : 'var(--text-primary)', border: '1px solid var(--border)' }}>
                                    <option value="units">{t('PrepSchedule.unit_units')}</option>
                                    <option value="Lbs">{t('PrepSchedule.unit_lbs')}</option>
                                    <option value="oz">{t('PrepSchedule.unit_oz')}</option>
                                    <option value="kilogramos (kg)">{t('PrepSchedule.unit_kg')}</option>
                                    <option value="Grams">{t('PrepSchedule.unit_grams')}</option>
                                    <option value="Pound">{t('PrepSchedule.unit_pound')}</option>
                                    <option value="liters">{t('PrepSchedule.unit_liters')}</option>
                                    <option value="gallons">{t('PrepSchedule.unit_gallons')}</option>
                                </select>
                            </div>

                            {newTaskParentId && (
                                <div>
                                    {categories.find(c => c.id === newTaskCatId)?.name === 'Descongelar' ? (
                                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'not-allowed', color: 'var(--accent-primary)' }}>
                                            <input
                                                type="checkbox"
                                                checked={true}
                                                readOnly
                                                style={{ width: '1.2rem', height: '1.2rem', accentColor: 'var(--accent-primary)' }}
                                            />
                                            {locale === 'es' ? 'Descongelar (Mueve a Descongelados, no resta inventario)' : 'Defrost (Moves to Unfrozen, does not reduce inventory)'}
                                        </label>
                                    ) : (
                                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                                            <input
                                                type="checkbox"
                                                checked={newTaskSubtract}
                                                onChange={(e) => setNewTaskSubtract(e.target.checked)}
                                                style={{ width: '1.2rem', height: '1.2rem' }}
                                            />
                                            {locale === 'es' ? 'Restar del Inventario al Completar' : 'Subtract from Inventory on Completion'}
                                        </label>
                                    )}
                                </div>
                            )}

                            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.25rem', marginTop: '0.25rem' }}>
                                <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.75rem' }}>
                                    {locale === 'es' ? 'Clasificación de esfuerzo' : 'Effort Classification'}
                                </div>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                                    <input
                                        type="checkbox"
                                        checked={newTaskHervido}
                                        onChange={(e) => setNewTaskHervido(e.target.checked)}
                                        style={{ width: '1.2rem', height: '1.2rem' }}
                                    />
                                    {locale === 'es' ? 'Tarea de hervido (pasiva)' : 'Boiling task (passive)'}
                                </label>
                                <p style={{ margin: '0.4rem 0 0 2rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                                    {locale === 'es' ? 'Marca esto si la tarea es solo hervir o descongelar (no cuenta como prep manual).' : 'Check this if the task is only boiling or defrosting (does not count as manual prep).'}
                                </p>
                            </div>
                        </div>

                        <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end', marginTop: '2rem' }}>
                            <button onClick={() => setShowAddTaskModal(false)} className="btn-secondary">{t('PrepSchedule.cancel')}</button>
                            <button onClick={handleAddPrepTask} className="btn-primary">{t('PrepSchedule.save_task')}</button>
                        </div>
                    </div>
                </div>
            )}

            {/* EDIT TASK MODAL */}
            {showEditTaskModal && editingTask && (
                <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
                    <div style={{ background: 'var(--bg-primary)', padding: '2rem', borderRadius: '12px', width: '500px', maxWidth: '100%', border: '1px solid var(--border)' }}>
                        <h3 style={{ margin: '0 0 1.5rem 0' }}>{locale === 'es' ? 'Editar Tarea' : 'Edit Task'}</h3>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{locale === 'es' ? 'Nombre de la Tarea' : 'Task Name'}</label>
                                <input type="text" value={editTaskName} onChange={e => setEditTaskName(e.target.value)} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
                            </div>

                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{t('PrepSchedule.th_category')}</label>
                                <SearchableSelect
                                    value={editTaskCatId}
                                    onChange={(val) => setEditTaskCatId(val)}
                                    options={[...categories].sort((a, b) => a.name.localeCompare(b.name)).map(c => ({ value: c.id, label: c.name }))}
                                    placeholder={t('PrepSchedule.select_category_placeholder')}
                                />
                            </div>

                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{locale === 'es' ? 'Enlace a Ingrediente Base (Opcional)' : 'Base Ingredient Link (Optional)'}</label>
                                <SearchableSelect
                                    value={editTaskParentId}
                                    onChange={(val) => setEditTaskParentId(val)}
                                    options={[{ value: '', label: t('PrepSchedule.none_option') }, ...[...baseIngredients].sort((a, b) => a.name.localeCompare(b.name)).map(b => ({ value: b.id, label: b.name }))]}
                                    placeholder={t('PrepSchedule.none_option')}
                                />
                            </div>

                            <div>
                                <label style={{ marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                    <BookOpen size={16} color="var(--accent-primary)" />
                                    {locale === 'es' ? 'Vincular con Receta (Aparecerá en Preparaciones)' : 'Link to Recipe Book'}
                                </label>
                                <SearchableSelect
                                    value={editTaskRecipeId}
                                    onChange={(val) => setEditTaskRecipeId(val)}
                                    options={[{ value: '', label: t('PrepSchedule.none_option') }, ...[...digitalRecipes].sort((a, b) => a.name.localeCompare(b.name)).map(r => ({ value: r.id, label: `${r.recipeCode} - ${r.name}` }))]}
                                    placeholder={t('PrepSchedule.none_option')}
                                />
                            </div>

                            <div>
                                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{locale === 'es' ? 'Unidad / Métrica' : 'Unit / Metric'}</label>
                                <select value={editTaskMetric} onChange={e => setEditTaskMetric(e.target.value)} disabled={!!editTaskParentId} style={{ width: '100%', padding: '0.8rem', borderRadius: '8px', background: editTaskParentId ? 'rgba(255,255,255,0.05)' : 'var(--bg-secondary)', color: editTaskParentId ? 'var(--text-secondary)' : 'var(--text-primary)', border: '1px solid var(--border)' }}>
                                    <option value="units">{t('PrepSchedule.unit_units')}</option>
                                    <option value="Lbs">{t('PrepSchedule.unit_lbs')}</option>
                                    <option value="oz">{t('PrepSchedule.unit_oz')}</option>
                                    <option value="kilogramos (kg)">{t('PrepSchedule.unit_kg')}</option>
                                    <option value="Grams">{t('PrepSchedule.unit_grams')}</option>
                                    <option value="liters">{t('PrepSchedule.unit_liters')}</option>
                                    <option value="gallons">{t('PrepSchedule.unit_gallons')}</option>
                                </select>
                            </div>

                            {editTaskParentId && (
                                <div>
                                    {categories.find(c => c.id === editTaskCatId)?.name === 'Descongelar' ? (
                                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'not-allowed', color: 'var(--accent-primary)' }}>
                                            <input
                                                type="checkbox"
                                                checked={true}
                                                readOnly
                                                style={{ width: '1.2rem', height: '1.2rem', accentColor: 'var(--accent-primary)' }}
                                            />
                                            {locale === 'es' ? 'Descongelar (Mueve a Descongelados, no resta inventario)' : 'Defrost (Moves to Unfrozen, does not reduce inventory)'}
                                        </label>
                                    ) : (
                                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                                            <input
                                                type="checkbox"
                                                checked={editTaskSubtract}
                                                onChange={(e) => setEditTaskSubtract(e.target.checked)}
                                                style={{ width: '1.2rem', height: '1.2rem' }}
                                            />
                                            {locale === 'es' ? 'Restar del Inventario al Completar' : 'Subtract from Inventory on Completion'}
                                        </label>
                                    )}
                                </div>
                            )}

                            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.25rem', marginTop: '0.25rem' }}>
                                <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.75rem' }}>
                                    {locale === 'es' ? 'Clasificación de esfuerzo' : 'Effort Classification'}
                                </div>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                                    <input
                                        type="checkbox"
                                        checked={editTaskHervido}
                                        onChange={(e) => setEditTaskHervido(e.target.checked)}
                                        style={{ width: '1.2rem', height: '1.2rem' }}
                                    />
                                    {locale === 'es' ? 'Tarea de hervido (pasiva)' : 'Boiling task (passive)'}
                                </label>
                                <p style={{ margin: '0.4rem 0 0 2rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                                    {locale === 'es' ? 'Marca esto si la tarea es solo hervir o descongelar (no cuenta como prep manual).' : 'Check this if the task is only boiling or defrosting (does not count as manual prep).'}
                                </p>
                            </div>
                        </div>

                        <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end', marginTop: '2rem' }}>
                            <button onClick={() => { setShowEditTaskModal(false); setEditingTask(null); }} className="btn-secondary">{t('PrepSchedule.cancel')}</button>
                            <button onClick={handleSaveEditTask} className="btn-primary">{locale === 'es' ? 'Guardar Cambios' : 'Save Changes'}</button>
                        </div>
                    </div>
                </div>
            )}

            <ManageOptionsModal
                isOpen={isManageOptionsOpen}
                onClose={() => {
                    setIsManageOptionsOpen(false);
                    loadDataForTab('team');
                }}
                categoryType="TASK"
            />
            {/* RECIPE VIEW MODAL */}
            {viewingRecipeId && (
                <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
                    <div style={{ background: 'var(--bg-primary)', padding: '2rem', borderRadius: '12px', width: '800px', maxWidth: '100%', border: '1px solid var(--border)', maxHeight: '90vh', overflowY: 'auto' }}>
                        {(() => {
                            const recipe = digitalRecipes.find(r => r.id === viewingRecipeId);
                            if (!recipe) return <div style={{ textAlign: 'center' }}>{t('PrepSchedule.loading_recipe')}</div>;

                            let items: any[] = [];
                            try { const _i = JSON.parse((recipe as any).ingredientsJson || '[]'); if (Array.isArray(_i)) items = _i; } catch (e) { }

                            let steps: any[] = [];
                            try { const _s = JSON.parse((recipe as any).procedureJson || '[]'); if (Array.isArray(_s)) steps = _s; } catch (e) { }

                            const groupedIngrs = items.reduce((acc: Record<string, any[]>, ingr: any) => {
                                const g = ingr.groupName || 'Main Components';
                                if (!acc[g]) acc[g] = [];
                                acc[g].push(ingr);
                                return acc;
                            }, {});
                            const groupKeys = Object.keys(groupedIngrs);

                            return (
                                <div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.5rem', borderBottom: '1px solid var(--border)', paddingBottom: '1rem' }}>
                                        <div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                                                <h2 style={{ margin: 0 }}>{recipe.name}</h2>
                                                <span style={{ background: 'rgba(255,255,255,0.1)', padding: '0.3rem 0.8rem', borderRadius: '20px', fontSize: '0.8rem' }}>{recipe.recipeCode}</span>
                                            </div>
                                            {(recipe as any).yield && <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginTop: '0.5rem', display: 'block' }}>{t('PrepSchedule.recipe_yield', { value: String((recipe as any).yield) })}</span>}
                                        </div>
                                        <button onClick={() => setViewingRecipeId(null)} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '1.5rem', lineHeight: 1 }}>&times;</button>
                                    </div>

                                    <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem' }}>{recipe.overview || t('PrepSchedule.no_overview')}</p>

                                    <h4 style={{ marginBottom: '1rem', color: 'var(--text-primary)', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>{t('PrepSchedule.recipe_ingredients')}</h4>
                                    {groupKeys.length === 0 ? (
                                        <p style={{ color: 'var(--text-secondary)', fontStyle: 'italic', marginBottom: '2rem' }}>{t('PrepSchedule.no_ingredients_defined')}</p>
                                    ) : (
                                        groupKeys.map(groupName => (
                                            <div key={groupName} style={{ marginBottom: '1.5rem' }}>
                                                {(groupKeys.length > 1 || groupName !== 'Main Components') && (
                                                    <h5 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--accent-primary)', marginBottom: '0.6rem', paddingBottom: '0.3rem', borderBottom: '1px solid var(--border)', margin: '0 0 0.6rem 0' }}>{groupName}</h5>
                                                )}
                                                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                                    <thead>
                                                        <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-secondary)', textAlign: 'left' }}>
                                                            <th style={{ padding: '0.5rem' }}>{t('PrepSchedule.th_ingredient')}</th>
                                                            <th style={{ padding: '0.5rem' }}>{t('PrepSchedule.th_quantity')}</th>
                                                            <th style={{ padding: '0.5rem' }}>{t('PrepSchedule.th_unit_short')}</th>
                                                            <th style={{ padding: '0.5rem' }}>{t('PrepSchedule.th_notes')}</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {groupedIngrs[groupName].map((it: any, i: number) => (
                                                            <tr key={i} style={{ borderBottom: '1px solid var(--border)', background: i % 2 === 0 ? 'rgba(0,0,0,0.1)' : 'transparent' }}>
                                                                <td style={{ padding: '0.5rem', fontWeight: 500 }}>{it.ingredient}</td>
                                                                <td style={{ padding: '0.5rem', color: 'var(--accent-primary)' }}>{it.quantity}</td>
                                                                <td style={{ padding: '0.5rem' }}>{it.metric}</td>
                                                                <td style={{ padding: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>{it.notes}</td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        ))
                                    )}

                                    <h4 style={{ marginBottom: '1rem', color: 'var(--text-primary)', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>{t('PrepSchedule.recipe_procedure')}</h4>
                                    <div style={{ marginBottom: '2rem', display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
                                        {steps.map((st: any, i: number) => (
                                            <div key={i} style={{ display: 'flex', gap: '1rem', background: 'rgba(255,255,255,0.02)', padding: '1rem', borderRadius: '8px', border: '1px solid var(--border)' }}>
                                                <div style={{ fontWeight: 'bold', color: 'var(--accent-primary)', flexShrink: 0 }}>{i + 1}.</div>
                                                <div style={{ lineHeight: '1.5', whiteSpace: 'pre-wrap' }}>{typeof st === 'string' ? st : (st.text ?? '')}</div>
                                            </div>
                                        ))}
                                    </div>

                                    {recipe.chefNotes && (
                                        <>
                                            <h4 style={{ marginBottom: '1rem', color: 'var(--warning)', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>{t('PrepSchedule.recipe_chef_notes')}</h4>
                                            <div style={{ background: 'rgba(245, 158, 11, 0.05)', padding: '1.5rem', borderRadius: '8px', border: '1px solid rgba(245, 158, 11, 0.2)', whiteSpace: 'pre-wrap', lineHeight: '1.5' }}>
                                                {recipe.chefNotes}
                                            </div>
                                        </>
                                    )}
                                </div>
                            );
                        })()}
                    </div>
                </div>
            )}
        </div>
    );
}
