import { ext, logDiagnostic } from './browserApi';
import { DEFAULT_DIFF_OPTIONS, HISTORY_MAX_ENTRIES, HISTORY_PREVIEW_BYTES } from './constants';
import type { ActivePairState, CapturedExchange, DiffOptions, HistoryEntry } from './types';

const ACTIVE_PAIR_SLOTS_KEY = 'rd_active_slots_v2';
const ACTIVE_OPTIONS_KEY = 'rd_active_options_v2';
const HISTORY_KEY = 'rd_history_v2';
const pendingKey = (slot: 'A' | 'B') => `rd_devtools_pending_${slot}_v1`;

function getSessionArea(): chrome.storage.StorageArea | null {
  if (ext?.storage?.session) {
    return ext.storage.session;
  }
  return null;
}

/**
 * Loads the active A/B pair and diff options separately so option toggles
 * never re-serialize full 2 MB bodies.
 */
export async function loadActivePair(): Promise<ActivePairState> {
  const area = getSessionArea();
  if (!area) {
    return { slotA: null, slotB: null, options: { ...DEFAULT_DIFF_OPTIONS } };
  }
  try {
    const res = await area.get([ACTIVE_PAIR_SLOTS_KEY, ACTIVE_OPTIONS_KEY]);
    const savedSlots = res[ACTIVE_PAIR_SLOTS_KEY] as
      | { slotA?: CapturedExchange | null; slotB?: CapturedExchange | null }
      | undefined;
    const savedOpts = res[ACTIVE_OPTIONS_KEY] as Partial<DiffOptions> | undefined;
    return {
      slotA: savedSlots?.slotA ?? null,
      slotB: savedSlots?.slotB ?? null,
      options: { ...DEFAULT_DIFF_OPTIONS, ...(savedOpts ?? {}) },
    };
  } catch (err) {
    logDiagnostic('warn', 'storage', `Failed to load active session: ${err instanceof Error ? err.message : String(err)}`);
    return { slotA: null, slotB: null, options: { ...DEFAULT_DIFF_OPTIONS } };
  }
}

export async function saveActiveSlots(
  slotA: CapturedExchange | null,
  slotB: CapturedExchange | null,
): Promise<{ ok: boolean; error?: string }> {
  const area = getSessionArea();
  if (!area) return { ok: false, error: 'Session storage unavailable in this context.' };
  try {
    await area.set({ [ACTIVE_PAIR_SLOTS_KEY]: { slotA, slotB } });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Session storage quota exceeded.';
    logDiagnostic('warn', 'storage', msg);
    return { ok: false, error: msg };
  }
}

export async function saveDiffOptions(options: DiffOptions): Promise<void> {
  const area = getSessionArea();
  if (!area) return;
  try {
    await area.set({ [ACTIVE_OPTIONS_KEY]: options });
  } catch (err) {
    logDiagnostic('warn', 'storage', `Failed to save diff options: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function clearActivePair(): Promise<void> {
  await saveActiveSlots(null, null);
}

/**
 * Truncates text cleanly by UTF-8 bytes without splitting UTF-16 surrogate pairs.
 */
export function truncatePreview(text: string, maxBytes = HISTORY_PREVIEW_BYTES): string {
  if (!text) return '';
  const encoder = new TextEncoder();
  const encoded = encoder.encode(text);
  if (encoded.byteLength <= maxBytes) return text;
  // Walk code points safely to avoid splitting surrogate pairs.
  let used = 0;
  let result = '';
  for (const ch of text) {
    const len = encoder.encode(ch).byteLength;
    if (used + len > maxBytes) break;
    result += ch;
    used += len;
  }
  return `${result}\n…[truncated for history]`;
}

export async function loadHistory(): Promise<HistoryEntry[]> {
  const area = getSessionArea();
  if (!area) return [];
  try {
    const res = await area.get(HISTORY_KEY);
    const items = res[HISTORY_KEY];
    return Array.isArray(items) ? (items as HistoryEntry[]) : [];
  } catch (err) {
    logDiagnostic('warn', 'storage', `Failed to load history: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export async function pushHistoryEntry(entry: HistoryEntry): Promise<HistoryEntry[]> {
  const area = getSessionArea();
  if (!area) return [entry];
  try {
    const existing = await loadHistory();
    const next = [entry, ...existing.filter((e) => e.id !== entry.id)].slice(
      0,
      HISTORY_MAX_ENTRIES,
    );
    await area.set({ [HISTORY_KEY]: next });
    return next;
  } catch (err) {
    logDiagnostic('warn', 'storage', `Failed to save history entry: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export async function clearHistory(): Promise<void> {
  const area = getSessionArea();
  if (!area) return;
  try {
    await area.remove(HISTORY_KEY);
  } catch (err) {
    logDiagnostic('warn', 'storage', `Failed to clear history: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Saves a capture per-slot (avoids read-modify-write races across A and B). */
export async function savePendingDevToolsCapture(exchange: CapturedExchange): Promise<void> {
  const area = getSessionArea();
  if (!area) return;
  try {
    await area.set({ [pendingKey(exchange.slot)]: exchange });
  } catch (err) {
    logDiagnostic('warn', 'storage', `Failed to buffer DevTools capture: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function clearPendingDevToolsCapture(slot?: 'A' | 'B'): Promise<void> {
  const area = getSessionArea();
  if (!area) return;
  try {
    if (slot) {
      await area.remove(pendingKey(slot));
    } else {
      await area.remove([pendingKey('A'), pendingKey('B')]);
    }
  } catch {
    // Non-fatal
  }
}

export async function consumePendingDevToolsCaptures(): Promise<Partial<Record<'A' | 'B', CapturedExchange>>> {
  const area = getSessionArea();
  if (!area) return {};
  try {
    const res = await area.get([pendingKey('A'), pendingKey('B')]);
    const a = res[pendingKey('A')] as CapturedExchange | undefined;
    const b = res[pendingKey('B')] as CapturedExchange | undefined;
    if (a || b) {
      await area.remove([pendingKey('A'), pendingKey('B')]);
    }
    return { A: a, B: b };
  } catch {
    return {};
  }
}
