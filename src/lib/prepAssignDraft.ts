/**
 * Unsaved picks on Preparaciones > Asignar Preparaciones, kept on this tablet.
 *
 * Every check, Preparador pick and Urgente flag the crew changes is stored in
 * localStorage until "Guardar y Asignar" sends it, so leaving the tab, the page
 * or the app no longer drops it. The draft belongs to the business day it was
 * made in (getBusinessDate, same 5 AM New York cutover as the rest of the app):
 * at the cutover anything still unsent is discarded.
 */
import { getBusinessDate } from '@/lib/businessDay';

export type AssignDraftEntry = { selected: boolean; qty: string; userId: string; urgent: boolean };
export type AssignDateMode = 'hoy' | 'manana' | 'otra';

type StoredDraft = {
    v: 1;
    businessDate: string;
    target?: string;
    mode?: AssignDateMode;
    byTarget: Record<string, Record<string, AssignDraftEntry>>;
};

const KEY = 'fusionista_assign_draft';

function emptyDraft(): StoredDraft {
    return { v: 1, businessDate: getBusinessDate(), byTarget: {} };
}

export function readAssignDraft(): StoredDraft {
    if (typeof window === 'undefined') return emptyDraft();
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) return emptyDraft();
        const parsed = JSON.parse(raw) as StoredDraft;
        // Made on an earlier business day: the daily reset clears it.
        if (!parsed || parsed.v !== 1 || parsed.businessDate !== getBusinessDate() || typeof parsed.byTarget !== 'object') {
            window.localStorage.removeItem(KEY);
            return emptyDraft();
        }
        return parsed;
    } catch {
        return emptyDraft();
    }
}

function writeAssignDraft(draft: StoredDraft) {
    if (typeof window === 'undefined') return;
    try {
        const hasPicks = Object.values(draft.byTarget).some(m => Object.keys(m).length > 0);
        if (!hasPicks) window.localStorage.removeItem(KEY);
        else window.localStorage.setItem(KEY, JSON.stringify(draft));
    } catch {
        // Storage full or blocked: the list still works, it just isn't kept.
    }
}

/** Unsent changes for one target day, by ingredient id. */
export function getAssignDraftFor(target: string): Record<string, AssignDraftEntry> {
    return readAssignDraft().byTarget[target] ?? {};
}

/** Day and mode the crew was last building, if they left unsent picks today. */
export function getAssignDraftTarget(): { target: string; mode: AssignDateMode } | null {
    const d = readAssignDraft();
    if (!d.target || !d.mode) return null;
    if (Object.keys(d.byTarget[d.target] ?? {}).length === 0) return null;
    return { target: d.target, mode: d.mode };
}

export function saveAssignDraftEntry(target: string, mode: AssignDateMode, ingredientId: string, entry: AssignDraftEntry) {
    const d = readAssignDraft();
    d.byTarget[target] = { ...(d.byTarget[target] ?? {}), [ingredientId]: entry };
    d.target = target;
    d.mode = mode;
    writeAssignDraft(d);
}

/** After "Guardar y Asignar" succeeds the server has the picks: drop that day's draft. */
export function clearAssignDraftFor(target: string) {
    const d = readAssignDraft();
    delete d.byTarget[target];
    writeAssignDraft(d);
}
