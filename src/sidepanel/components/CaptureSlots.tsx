import { formatBytes, formatDurationMs } from '../../shared/hash';
import { detectAuthScheme, redactUrl } from '../../shared/redact';
import type { CapturedExchange, SlotBMode, SlotId } from '../../shared/types';

interface CaptureSlotsProps {
  slotA: CapturedExchange | null;
  slotB: CapturedExchange | null;
  slotBMode: SlotBMode;
  loadingSlot: SlotId | 'AB' | null;
  elapsedMs: number;
  onOpenImport: (slot: SlotId, tab?: 'har' | 'raw' | 'curl') => void;
  onLoadIntoComposer: (exchange: CapturedExchange) => void;
  onConfirmAuthedA: () => void;
  onCopyText: (label: string, text: string) => void;
  onAbort: () => void;
}

function statusClass(ex: CapturedExchange | null): string {
  if (!ex) return 'status-empty';
  if (ex.error || ex.status === 0) return 'status-err';
  if (ex.status >= 200 && ex.status < 300) return 'status-2xx';
  if (ex.status >= 300 && ex.status < 400) return 'status-3xx';
  if (ex.status === 401 || ex.status === 403) return 'status-403';
  if (ex.status >= 400) return 'status-4xx';
  return 'status-empty';
}

function shortEndpoint(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.host}${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return rawUrl;
  }
}

export function CaptureSlots({
  slotA,
  slotB,
  slotBMode,
  loadingSlot,
  elapsedMs,
  onOpenImport,
  onLoadIntoComposer,
  onConfirmAuthedA,
  onCopyText,
  onAbort,
}: CaptureSlotsProps) {
  const showSameSiteWarning =
    slotA !== null &&
    slotA.source === 'fetch' &&
    !slotA.request.hasExplicitAuthHeader &&
    !slotA.error &&
    slotA.status > 0;

  const renderCard = (slot: SlotId, ex: CapturedExchange | null, title: string) => {
    const isLoading = loadingSlot === slot || loadingSlot === 'AB';
    const authLabel = ex ? detectAuthScheme(ex.request.sentHeaders ?? ex.request.headers) : null;

    return (
      <article class={`rd-slot-card slot-${slot.toLowerCase()}`}>
        <div class="rd-slot-head">
          <span class="rd-slot-tag">{slot} · {title}</span>
          {ex && <span class="rd-source-chip">{ex.source.toUpperCase()}</span>}
        </div>

        {isLoading ? (
          <div class="rd-slot-loading">
            <span class="rd-spinner" aria-hidden="true" />
            <span>{formatDurationMs(elapsedMs || 1)}</span>
            <button type="button" class="rd-link-btn danger-text" onClick={onAbort}>
              Cancel
            </button>
          </div>
        ) : ex ? (
          <div class="rd-slot-body">
            <div class={`rd-slot-status ${statusClass(ex)}`}>
              <span>
                {ex.error || ex.status === 0 ? 'ERR' : ex.status}
                {ex.statusText && !ex.error && (
                  <small class="rd-status-text"> {ex.statusText}</small>
                )}
              </span>
              <span class="rd-slot-bytes">
                {ex.error ? ex.errorKind ?? 'failed' : formatBytes(ex.bodyBytes)}
              </span>
            </div>

            <div class="rd-slot-url-row">
              <span class="rd-slot-meta mono" title={redactUrl(ex.request.url)}>
                <strong>{ex.request.method}</strong> {shortEndpoint(ex.request.url)}
              </span>
              {!ex.request.url.startsWith('pasted://') && (
                <button
                  type="button"
                  class="rd-micro-btn"
                  title="Copy URL"
                  aria-label={`Copy Slot ${slot} URL`}
                  onClick={() => onCopyText(`Slot ${slot} URL`, ex.request.url)}
                >
                  Copy
                </button>
              )}
            </div>

            <div class="rd-slot-chips">
              {ex.durationMs > 0 && <span class="rd-mini-chip">{formatDurationMs(ex.durationMs)}</span>}
              {authLabel && (
                <span class={`rd-mini-chip ${authLabel === 'Cookie-only' || authLabel === 'No auth header' ? 'warn' : 'ok'}`}>
                  {authLabel}
                </span>
              )}
              {ex.isBinary && <span class="rd-mini-chip">binary</span>}
              {ex.contentMissing && <span class="rd-mini-chip warn">no body</span>}
              {ex.truncated && <span class="rd-mini-chip warn">truncated</span>}
            </div>

            {ex.error && (
              <div class="rd-slot-error" role="alert">
                {ex.error}
              </div>
            )}
          </div>
        ) : (
          <div class="rd-slot-empty">
            {slot === 'A' ? 'Import HAR, DevTools, or Replay' : 'Import HAR, DevTools, or Replay'}
          </div>
        )}

        <div class="rd-slot-actions">
          <button
            type="button"
            class={`rd-btn ${slot === 'A' ? 'primary' : ''}`}
            onClick={() => onOpenImport(slot, 'har')}
          >
            Import
          </button>
          {ex && !ex.request.url.startsWith('pasted://') && (
            <button
              type="button"
              class="rd-btn"
              title="Load this request into the Composer"
              onClick={() => onLoadIntoComposer(ex)}
            >
              Use Req
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <section class="rd-slots-wrap">
      <div class="rd-slots">
        {renderCard('A', slotA, 'Baseline')}
        {renderCard('B', slotB, slotBMode === 'custom-header' ? 'User B' : 'Unauth')}
      </div>

      {showSameSiteWarning && (
        <div class="rd-banner warn">
          <div>
            <strong>Cookie auth via direct fetch is unreliable due to SameSite.</strong>{' '}
            Use <strong>HAR Import</strong> or the <strong>DevTools tab</strong> for cookie-authenticated baselines.
          </div>
          <label class="rd-inline-check">
            <input
              type="checkbox"
              checked={Boolean(slotA.userConfirmedAuthed)}
              onChange={onConfirmAuthedA}
            />
            I confirmed Slot A used valid SameSite=None auth
          </label>
        </div>
      )}
    </section>
  );
}
