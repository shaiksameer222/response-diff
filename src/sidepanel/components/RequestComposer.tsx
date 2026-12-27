import { useState } from 'preact/hooks';
import { getExtensionScheme } from '../../shared/browserApi';
import { NON_IDEMPOTENT_METHODS } from '../../shared/constants';
import { formatDurationMs } from '../../shared/hash';
import type { SlotBMode, SlotId } from '../../shared/types';
import type { ComposerState } from '../hooks/useDiffSession';

interface RequestComposerProps {
  composer: ComposerState;
  urlError: { message: string; suggestedUrl?: string } | null;
  loadingSlot: SlotId | 'AB' | null;
  elapsedMs: number;
  onChange: (updater: ComposerState | ((prev: ComposerState) => ComposerState)) => void;
  onPrefillUrl: () => void;
  onOpenCurl: () => void;
  onCaptureFetch: (target: SlotId | 'AB') => void;
  onAbort: () => void;
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];

export function RequestComposer({
  composer,
  urlError,
  loadingSlot,
  elapsedMs,
  onChange,
  onPrefillUrl,
  onOpenCurl,
  onCaptureFetch,
  onAbort,
}: RequestComposerProps) {
  const [open, setOpen] = useState(true);
  const [confirmNonGet, setConfirmNonGet] = useState<SlotId | 'AB' | null>(null);
  const isNonGet = NON_IDEMPOTENT_METHODS.has(composer.method.toUpperCase());
  const scheme = getExtensionScheme();

  const updateField = <K extends keyof ComposerState>(key: K, value: ComposerState[K]) => {
    setConfirmNonGet(null);
    onChange((prev) => ({ ...prev, [key]: value }));
  };

  const handleCapture = (target: SlotId | 'AB') => {
    if (isNonGet && confirmNonGet !== target) {
      setConfirmNonGet(target);
      return;
    }
    setConfirmNonGet(null);
    onCaptureFetch(target);
  };

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    if (loadingSlot) return;
    handleCapture(composer.slotBMode === 'manual' ? 'A' : 'AB');
  };

  return (
    <section class="rd-card rd-composer">
      <div class="rd-card-header">
        <button
          type="button"
          class="rd-collapse-btn"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? '▾' : '▸'} Request Composer (Fetch Replay)
        </button>
        <div class="rd-composer-links">
          <button type="button" class="rd-link-btn" onClick={onPrefillUrl}>
            Active tab
          </button>
          <button type="button" class="rd-link-btn" onClick={onOpenCurl}>
            Paste cURL
          </button>
        </div>
      </div>

      {open && (
        <form class="rd-composer-body" onSubmit={handleSubmit} noValidate>
          <div class="rd-url-row">
            <select
              id="rd-method"
              aria-label="HTTP method"
              class="rd-select method"
              value={composer.method}
              onChange={(e) => updateField('method', (e.currentTarget as HTMLSelectElement).value)}
            >
              {METHODS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <input
              id="rd-url"
              type="text"
              inputMode="url"
              spellcheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label="Target URL"
              aria-invalid={Boolean(urlError)}
              class={`rd-input ${urlError ? 'invalid' : ''}`}
              placeholder="https://api.example.com/v1/resource/123"
              value={composer.url}
              onInput={(e) => updateField('url', (e.currentTarget as HTMLInputElement).value)}
            />
          </div>

          {urlError && (
            <div class="rd-inline-error" role="alert">
              <span>{urlError.message}</span>
              {urlError.suggestedUrl && (
                <button
                  type="button"
                  class="rd-link-btn"
                  onClick={() => updateField('url', urlError.suggestedUrl!)}
                >
                  Use {urlError.suggestedUrl}
                </button>
              )}
            </div>
          )}

          <div class="rd-field">
            <label class="rd-label" for="rd-slotb-mode">Slot B replay mode</label>
            <select
              id="rd-slotb-mode"
              class="rd-select"
              value={composer.slotBMode}
              onChange={(e) =>
                updateField('slotBMode', (e.currentTarget as HTMLSelectElement).value as SlotBMode)
              }
            >
              <option value="unauth">Unauth (omit cookies + strip auth headers)</option>
              <option value="custom-header">Custom auth header swap (User B)</option>
              <option value="manual">Manual only (HAR / DevTools / Paste)</option>
            </select>
          </div>

          {composer.slotBMode === 'custom-header' && (
            <div class="rd-two-col responsive">
              <input
                type="text"
                aria-label="User B header name"
                class="rd-input"
                placeholder="Authorization"
                value={composer.customAuthName}
                onInput={(e) => updateField('customAuthName', (e.currentTarget as HTMLInputElement).value)}
              />
              <input
                type="password"
                aria-label="User B header value"
                class="rd-input"
                placeholder="Bearer user_b_token"
                value={composer.customAuthValue}
                onInput={(e) => updateField('customAuthValue', (e.currentTarget as HTMLInputElement).value)}
              />
            </div>
          )}

          <div class="rd-field">
            <label class="rd-label" for="rd-headers">Headers (one per line: Name: value)</label>
            <textarea
              id="rd-headers"
              class="rd-textarea mono"
              rows={2}
              spellcheck={false}
              placeholder="Authorization: Bearer user_a_token&#10;Accept: application/json"
              value={composer.headersText}
              onInput={(e) => updateField('headersText', (e.currentTarget as HTMLTextAreaElement).value)}
            />
          </div>

          {!['GET', 'HEAD'].includes(composer.method) && (
            <div class="rd-field">
              <label class="rd-label" for="rd-req-body">Request body</label>
              <textarea
                id="rd-req-body"
                class="rd-textarea mono"
                rows={2}
                spellcheck={false}
                placeholder='{"key":"value"}'
                value={composer.body}
                onInput={(e) => updateField('body', (e.currentTarget as HTMLTextAreaElement).value)}
              />
            </div>
          )}

          {isNonGet && (
            <div class="rd-banner warn compact">
              <strong>Non-GET warning:</strong> {composer.method} may modify server state.
              Extension origin is <code>{scheme}</code> — APIs enforcing Origin or CSRF tokens may reject Fetch replay; use HAR or DevTools for cookie+CSRF flows.
            </div>
          )}

          <div class="rd-replay-actions">
            {loadingSlot ? (
              <button type="button" class="rd-btn danger full" onClick={onAbort}>
                <span class="rd-spinner" aria-hidden="true" /> Cancel ({formatDurationMs(elapsedMs || 1)})
              </button>
            ) : (
              <>
                <button
                  type="submit"
                  class={`rd-btn ${confirmNonGet === 'AB' ? 'danger' : 'primary'} full`}
                  disabled={composer.slotBMode === 'manual'}
                  title={composer.slotBMode === 'manual' ? 'Switch Slot B mode to replay automatically' : 'Capture A then B sequentially'}
                >
                  {confirmNonGet === 'AB'
                    ? `Confirm ${composer.method} A → B`
                    : 'Capture A → B'}
                </button>
                <div class="rd-replay-row">
                  <button
                    type="button"
                    class={`rd-btn ${confirmNonGet === 'A' ? 'danger' : ''}`}
                    onClick={() => handleCapture('A')}
                  >
                    {confirmNonGet === 'A' ? `Confirm ${composer.method} A` : 'Replay A only'}
                  </button>
                  <button
                    type="button"
                    class={`rd-btn ${confirmNonGet === 'B' ? 'danger' : ''}`}
                    disabled={composer.slotBMode === 'manual'}
                    title={composer.slotBMode === 'manual' ? 'Slot B is set to Manual (HAR / DevTools / Paste)' : undefined}
                    onClick={() => handleCapture('B')}
                  >
                    {confirmNonGet === 'B'
                      ? `Confirm ${composer.method} B`
                      : composer.slotBMode === 'custom-header'
                        ? 'Replay B (Swap)'
                        : 'Replay B (Unauth)'}
                  </button>
                </div>
              </>
            )}
          </div>

          <div class="rd-hint">
            Press <kbd>Enter</kbd> in URL to run · Uses <code>cache: &apos;no-store&apos;</code> &amp; requests host permission per origin (30s timeout).
            {composer.slotBMode === 'manual' && ' Slot B Fetch is disabled in Manual mode.'}
          </div>
        </form>
      )}
    </section>
  );
}
