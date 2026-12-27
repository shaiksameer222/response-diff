import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { diffExchanges } from '../../core/diffEngine';
import { executeFetchReplay, requestOriginPermissionDirect } from '../../core/fetchReplay';
import { buildJsonReport, buildMarkdownReport } from '../../core/exportReport';
import { ext, logDiagnostic } from '../../shared/browserApi';
import { DEFAULT_DIFF_OPTIONS } from '../../shared/constants';
import { slugifyUrlForFilename } from '../../shared/hash';
import type { RuntimeMessage } from '../../shared/messages';
import { appendHeaderValue, hasCookieHeader, hasExplicitAuthHeader } from '../../shared/redact';
import {
  clearActivePair,
  clearHistory,
  clearPendingDevToolsCapture,
  consumePendingDevToolsCaptures,
  loadActivePair,
  loadHistory,
  pushHistoryEntry,
  saveActiveSlots,
  saveDiffOptions,
  truncatePreview,
} from '../../shared/storage';
import type {
  CapturedExchange,
  DiffOptions,
  HistoryEntry,
  RequestSpec,
  SlotBMode,
  SlotId,
} from '../../shared/types';

export interface ComposerState {
  url: string;
  method: string;
  headersText: string;
  body: string;
  slotBMode: SlotBMode;
  customAuthName: string;
  customAuthValue: string;
}

export const DEFAULT_COMPOSER: ComposerState = {
  url: '',
  method: 'GET',
  headersText: '',
  body: '',
  slotBMode: 'unauth',
  customAuthName: 'Authorization',
  customAuthValue: '',
};

export function parseHeadersText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    appendHeaderValue(out, trimmed.slice(0, colon), trimmed.slice(colon + 1).trim());
  }
  return out;
}

export function formatHeadersText(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v.replace(/\n/g, ' | ')}`)
    .join('\n');
}

function validateReplayUrl(raw: string): {
  ok: true;
  url: string;
} | {
  ok: false;
  error: string;
  suggestedUrl?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a target URL (e.g., https://api.example.com/me).' };
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[\:\:1\])(:|\/|$)/i.test(trimmed);
    const scheme = isLocal ? 'http://' : 'https://';
    return {
      ok: false,
      error: `Missing URL scheme — did you mean ${scheme}${trimmed}?`,
      suggestedUrl: `${scheme}${trimmed}`,
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        error: `Unsupported scheme "${parsed.protocol}". Direct Fetch requires http:// or https://.`,
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: 'Invalid URL syntax. Check host, port, and path.' };
  }
}

export function useDiffSession() {
  const [slotA, setSlotA] = useState<CapturedExchange | null>(null);
  const [slotB, setSlotB] = useState<CapturedExchange | null>(null);
  const [options, setOptions] = useState<DiffOptions>({ ...DEFAULT_DIFF_OPTIONS });
  const [composer, setComposerRaw] = useState<ComposerState>(DEFAULT_COMPOSER);
  const [urlError, setUrlError] = useState<{ message: string; suggestedUrl?: string } | null>(null);
  const [loadingSlot, setLoadingSlot] = useState<SlotId | 'AB' | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [notice, setNotice] = useState<{ kind: 'error' | 'info' | 'warn'; text: string } | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [hydrated, setHydrated] = useState(false);

  const composerDirtyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const liveSlotReceivedRef = useRef<{ A: boolean; B: boolean }>({ A: false, B: false });
  const historyClearGenRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setComposer = useCallback(
    (updater: ComposerState | ((prev: ComposerState) => ComposerState)) => {
      composerDirtyRef.current = true;
      setUrlError(null);
      setComposerRaw(updater);
    },
    [],
  );

  // Live elapsed timer during active Fetch replay
  useEffect(() => {
    if (!loadingSlot) {
      setElapsedMs(0);
      return;
    }
    const start = performance.now();
    const id = setInterval(() => {
      setElapsedMs(Math.round(performance.now() - start));
    }, 80);
    return () => clearInterval(id);
  }, [loadingSlot]);

  // Hydrate active pair, options, history, and any pending DevTools captures on mount
  useEffect(() => {
    let alive = true;
    Promise.all([loadActivePair(), loadHistory(), consumePendingDevToolsCaptures()]).then(
      ([saved, savedHistory, pending]) => {
        if (!alive) return;
        const nextA = liveSlotReceivedRef.current.A ? undefined : (pending.A ?? saved.slotA);
        const nextB = liveSlotReceivedRef.current.B ? undefined : (pending.B ?? saved.slotB);
        if (nextA !== undefined) setSlotA(nextA);
        if (nextB !== undefined) setSlotB(nextB);
        setOptions(saved.options);
        setHistory(savedHistory);

        if (
          !composerDirtyRef.current &&
          nextA?.request.url &&
          !nextA.request.url.startsWith('pasted://')
        ) {
          setComposerRaw((prev) => ({
            ...prev,
            url: nextA.request.url,
            method: nextA.request.method || 'GET',
            headersText: formatHeadersText(nextA.request.headers),
            body: nextA.request.body ?? '',
          }));
        }
        if ((pending.A && !liveSlotReceivedRef.current.A) || (pending.B && !liveSlotReceivedRef.current.B)) {
          setNotice({
            kind: 'info',
            text: `Loaded capture from DevTools (${pending.A && pending.B ? 'Slots A & B' : pending.A ? 'Slot A' : 'Slot B'}).`,
          });
        }
        setHydrated(true);
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  // Listen for live captures sent from the DevTools passive capture bridge
  useEffect(() => {
    if (!ext?.runtime?.onMessage) return;
    const listener = (message: RuntimeMessage) => {
      if (message?.type === 'RD_CAPTURE_FROM_DEVTOOLS' && message.payload) {
        const ex = message.payload;
        liveSlotReceivedRef.current[ex.slot] = true;
        void clearPendingDevToolsCapture(ex.slot);
        setOptions((prev) => (prev.forceFullLineDiff ? { ...prev, forceFullLineDiff: false } : prev));
        if (ex.slot === 'A') {
          setSlotA(ex);
          if (!ex.request.url.startsWith('pasted://')) {
            composerDirtyRef.current = true;
            setUrlError(null);
            setComposerRaw((prev) => ({
              ...prev,
              url: ex.request.url,
              method: ex.request.method || 'GET',
              headersText: formatHeadersText(ex.request.headers),
              body: ex.request.body ?? '',
            }));
          }
        } else {
          setSlotB(ex);
        }
        setNotice({
          kind: ex.contentMissing ? 'warn' : 'info',
          text: `Received ${ex.request.method} ${ex.status} from DevTools into Slot ${ex.slot}.`,
        });
      }
    };
    ext.runtime.onMessage.addListener(listener as (message: unknown) => void);
    return () => {
      ext?.runtime?.onMessage?.removeListener?.(listener as (message: unknown) => void);
    };
  }, []);

  // Debounced persistence for slots (never re-written on option toggles)
  useEffect(() => {
    if (!hydrated) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveActiveSlots(slotA, slotB).then((res) => {
        if (!res.ok && res.error) {
          setNotice({ kind: 'warn', text: `Session storage warning: ${res.error}` });
        }
      });
    }, 300);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [slotA, slotB, hydrated]);

  // Separate lightweight persistence for diff options
  useEffect(() => {
    if (!hydrated) return;
    void saveDiffOptions(options);
  }, [options, hydrated]);

  const diff = useMemo(() => {
    if (!slotA || !slotB) return null;
    return diffExchanges(slotA, slotB, options);
  }, [slotA, slotB, options]);

  // Automatically record compact summary snapshot in history when both slots are ready
  const lastHistorySigRef = useRef<string>('');
  useEffect(() => {
    if (!hydrated || !slotA || !slotB || !diff) return;
    if (slotA.error && slotB.error) return;
    const sig = `${slotA.timestamp}:${slotB.timestamp}:${slotA.bodyHash}:${slotB.bodyHash}`;
    if (sig === lastHistorySigRef.current) return;
    lastHistorySigRef.current = sig;

    const clearGen = historyClearGenRef.current;
    const entry: HistoryEntry = {
      id: `${slotA.request.method}-${slotA.request.url}-${slotA.timestamp}-${slotB.timestamp}-${slotB.bodyHash.slice(0, 8)}`,
      timestamp: Math.max(slotA.timestamp, slotB.timestamp),
      method: slotA.request.method,
      url: slotA.request.url,
      verdict: diff.verdict.code,
      confidence: diff.verdict.confidence,
      statusA: slotA.status,
      statusB: slotB.status,
      bytesA: slotA.bodyBytes,
      bytesB: slotB.bodyBytes,
      durationMsA: slotA.durationMs,
      durationMsB: slotB.durationMs,
      similarity: diff.body.similarity,
      hashA: slotA.bodyHash,
      hashB: slotB.bodyHash,
      sourceA: slotA.source,
      sourceB: slotB.source,
      previewA: truncatePreview(slotA.bodyText),
      previewB: truncatePreview(slotB.bodyText),
    };
    void pushHistoryEntry(entry).then((next) => {
      if (historyClearGenRef.current === clearGen && next.length > 0) {
        setHistory(next);
      }
    });
  }, [hydrated, slotA, slotB, diff]);

  const loadSlotIntoComposer = useCallback((exchange: CapturedExchange) => {
    composerDirtyRef.current = true;
    setUrlError(null);
    setComposerRaw((prev) => ({
      ...prev,
      url: exchange.request.url.startsWith('pasted://') ? prev.url : exchange.request.url,
      method: exchange.request.method || 'GET',
      headersText: formatHeadersText(exchange.request.headers),
      body: exchange.request.body ?? '',
    }));
    setNotice({ kind: 'info', text: `Loaded Slot ${exchange.slot} request into Composer.` });
  }, []);

  const assignExchange = useCallback((exchange: CapturedExchange) => {
    setNotice(null);
    // Reset forceFullLineDiff when loading a new capture
    setOptions((prev) => (prev.forceFullLineDiff ? { ...prev, forceFullLineDiff: false } : prev));
    if (exchange.slot === 'A') {
      setSlotA(exchange);
      // Sync composer cleanly (resetting stale headers/body from prior request!)
      if (!exchange.request.url.startsWith('pasted://')) {
        composerDirtyRef.current = true;
        setUrlError(null);
        setComposerRaw((prev) => ({
          ...prev,
          url: exchange.request.url,
          method: exchange.request.method || 'GET',
          headersText: formatHeadersText(exchange.request.headers),
          body: exchange.request.body ?? '',
        }));
      }
    } else {
      setSlotB(exchange);
    }
  }, []);

  const applyCurlRequest = useCallback((req: RequestSpec, warnings: string[]) => {
    composerDirtyRef.current = true;
    setUrlError(null);
    setComposerRaw((prev) => ({
      ...prev,
      url: req.url,
      method: req.method,
      headersText: formatHeadersText(req.headers),
      body: req.body ?? '',
    }));
    if (warnings.length > 0) {
      setNotice({ kind: 'warn', text: warnings.join(' ') });
    } else {
      setNotice({ kind: 'info', text: 'Loaded request spec from cURL.' });
    }
  }, []);

  const buildRequestSpecFromComposer = useCallback((): RequestSpec | null => {
    const check = validateReplayUrl(composer.url);
    if (!check.ok) {
      setUrlError({ message: check.error, suggestedUrl: check.suggestedUrl });
      setNotice({ kind: 'error', text: check.error });
      return null;
    }
    setUrlError(null);
    const headers = parseHeadersText(composer.headersText);
    return {
      url: check.url,
      method: composer.method.toUpperCase() || 'GET',
      headers,
      body: composer.body || undefined,
      hasExplicitAuthHeader: hasExplicitAuthHeader(headers),
      hasCookieHeader: hasCookieHeader(headers),
    };
  }, [composer]);

  const abortCapture = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /**
   * Captures Slot A, Slot B, or sequential A → B via Fetch.
   * Requests host permission FIRST synchronously inside the user-gesture handler
   * (critical for Firefox/Gecko).
   */
  const captureViaFetch = useCallback(
    async (target: SlotId | 'AB') => {
      if (inFlightRef.current) return;
      const req = buildRequestSpecFromComposer();
      if (!req) return;

      if (
        (target === 'B' || target === 'AB') &&
        composer.slotBMode === 'custom-header' &&
        (!composer.customAuthName.trim() || !composer.customAuthValue.trim())
      ) {
        setNotice({
          kind: 'error',
          text: 'Custom auth header swap requires both a header name and token value for User B.',
        });
        return;
      }

      inFlightRef.current = true;
      setNotice(null);
      setOptions((prev) => (prev.forceFullLineDiff ? { ...prev, forceFullLineDiff: false } : prev));

      // CRITICAL: Call permissions.request() directly inside the click handler (before any other await).
      const perm = await requestOriginPermissionDirect(req.url);
      if (!perm.granted) {
        inFlightRef.current = false;
        setNotice({ kind: 'error', text: perm.error ?? 'Host permission denied.' });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setLoadingSlot(target);

      try {
        if (target === 'A' || target === 'AB') {
          const exA = await executeFetchReplay({
            slot: 'A',
            label: 'Authed',
            request: req,
            credentials: 'include',
            signal: controller.signal,
          });
          if (abortRef.current !== controller || controller.signal.aborted) return;
          setSlotA(exA);
          if (exA.error && target === 'AB') {
            setNotice({ kind: 'error', text: `Slot A failed: ${exA.error}` });
            return;
          }
        }

        if (target === 'B' || target === 'AB') {
          const exB =
            composer.slotBMode === 'custom-header'
              ? await executeFetchReplay({
                  slot: 'B',
                  label: 'User B',
                  request: req,
                  credentials: 'omit',
                  customAuthHeader: {
                    name: composer.customAuthName,
                    value: composer.customAuthValue,
                  },
                  signal: controller.signal,
                })
              : await executeFetchReplay({
                  slot: 'B',
                  label: 'Unauth',
                  request: req,
                  credentials: 'omit',
                  stripAuthHeaders: true,
                  signal: controller.signal,
                });
          if (abortRef.current !== controller || controller.signal.aborted) return;
          setSlotB(exB);
          if (exB.error) {
            setNotice({ kind: 'error', text: `Slot B failed: ${exB.error}` });
          }
        }
      } catch (err) {
        if (abortRef.current !== controller || controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        logDiagnostic('error', 'capture', msg);
        setNotice({ kind: 'error', text: `Replay failed: ${msg}` });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setLoadingSlot(null);
        }
        inFlightRef.current = false;
      }
    },
    [
      buildRequestSpecFromComposer,
      composer.slotBMode,
      composer.customAuthName,
      composer.customAuthValue,
    ],
  );

  const prefillActiveTabUrl = useCallback(async () => {
    if (!ext?.tabs?.query) {
      setNotice({ kind: 'warn', text: 'Tabs API is unavailable in this context.' });
      return;
    }
    try {
      const [tab] = await ext.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab) {
        setNotice({ kind: 'warn', text: 'No active tab found in the focused window.' });
        return;
      }
      if (!tab.url) {
        setNotice({
          kind: 'warn',
          text: 'Cannot read tab URL after switching tabs (activeTab only covers the tab active when you clicked the toolbar icon). Re-click the extension icon on that tab.',
        });
        return;
      }
      if (!/^https?:\/\//i.test(tab.url)) {
        setNotice({ kind: 'warn', text: `Active tab URL is not http(s): ${tab.url.slice(0, 48)}` });
        return;
      }
      composerDirtyRef.current = true;
      setUrlError(null);
      setComposerRaw((prev) => ({ ...prev, url: tab.url! }));
      setNotice({ kind: 'info', text: 'Pre-filled URL from active tab.' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logDiagnostic('warn', 'tabs', `tabs.query failed: ${msg}`);
      setNotice({ kind: 'warn', text: `Could not read active tab URL: ${msg}` });
    }
  }, []);

  const swapSlots = useCallback(() => {
    // Always clear userConfirmedAuthed on swap so confirmation never leaks across slots!
    setSlotA(
      slotB
        ? {
            ...slotB,
            slot: 'A',
            label: 'Authed',
            userConfirmedAuthed: false,
            confirmedForUrl: undefined,
          }
        : null,
    );
    setSlotB(
      slotA
        ? {
            ...slotA,
            slot: 'B',
            label: 'Compare',
            userConfirmedAuthed: false,
            confirmedForUrl: undefined,
          }
        : null,
    );
  }, [slotA, slotB]);

  const toggleConfirmedAuthed = useCallback(() => {
    setSlotA((prev) => {
      if (!prev) return prev;
      const nextConfirmed = !prev.userConfirmedAuthed;
      return {
        ...prev,
        userConfirmedAuthed: nextConfirmed,
        confirmedForUrl: nextConfirmed ? prev.request.url : undefined,
      };
    });
  }, []);

  const clearAll = useCallback(async () => {
    const active = abortRef.current;
    abortRef.current = null;
    inFlightRef.current = false;
    active?.abort();
    setLoadingSlot(null);
    setSlotA(null);
    setSlotB(null);
    setUrlError(null);
    setNotice(null);
    setComposerRaw(DEFAULT_COMPOSER);
    composerDirtyRef.current = false;
    setOptions((prev) => ({ ...prev, forceFullLineDiff: false }));
    await Promise.all([clearActivePair(), clearPendingDevToolsCapture()]);
  }, []);

  const clearHistoryList = useCallback(async () => {
    historyClearGenRef.current++;
    setHistory([]);
    await clearHistory();
    setNotice({ kind: 'info', text: 'Cleared session history.' });
  }, []);

  const updateOptions = useCallback((patch: Partial<DiffOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
  }, []);

  const buildReportText = useCallback(
    (format: 'markdown' | 'json', redact: boolean): string | null => {
      if (!slotA || !slotB || !diff) return null;
      return format === 'markdown'
        ? buildMarkdownReport(slotA, slotB, diff, redact, options)
        : buildJsonReport(slotA, slotB, diff, redact, options);
    },
    [slotA, slotB, diff, options],
  );

  const exportReport = useCallback(
    async (format: 'markdown' | 'json', redact = true) => {
      const content = buildReportText(format, redact);
      if (!content || !slotA) return;
      const fileExt = format === 'markdown' ? 'md' : 'json';
      const mime = format === 'markdown' ? 'text/markdown' : 'application/json';
      const slug = slugifyUrlForFilename(slotA.request.url);
      try {
        const blob = new Blob([content], { type: mime });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = `rd-${slug}-${Date.now()}.${fileExt}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
        setNotice({
          kind: 'info',
          text: `Downloaded ${format.toUpperCase()} report (${redact ? 'redacted' : 'UNREDACTED'}).`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logDiagnostic('error', 'export', msg);
        setNotice({ kind: 'error', text: `Download failed (${msg}). Try Copy Report instead.` });
      }
    },
    [buildReportText, slotA],
  );

  const copyReport = useCallback(
    async (format: 'markdown' | 'json', redact = true) => {
      const content = buildReportText(format, redact);
      if (!content) return;
      try {
        await navigator.clipboard.writeText(content);
        setNotice({
          kind: 'info',
          text: `Copied ${format.toUpperCase()} report to clipboard (${redact ? 'redacted' : 'UNREDACTED'}).`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setNotice({ kind: 'error', text: `Clipboard write failed: ${msg}` });
      }
    },
    [buildReportText],
  );

  return {
    slotA,
    slotB,
    diff,
    options,
    composer,
    urlError,
    loadingSlot,
    elapsedMs,
    notice,
    history,
    setNotice,
    setComposer,
    updateOptions,
    assignExchange,
    loadSlotIntoComposer,
    applyCurlRequest,
    captureViaFetch,
    abortCapture,
    prefillActiveTabUrl,
    swapSlots,
    toggleConfirmedAuthed,
    clearAll,
    clearHistoryList,
    exportReport,
    copyReport,
  };
}
