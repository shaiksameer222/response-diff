import { useEffect, useState } from 'preact/hooks';
import { parseCurlCommand } from '../../core/curlParser';
import { parseHarJson } from '../../core/harParser';
import { parseRawResponse } from '../../core/rawParser';
import { formatBytes } from '../../shared/hash';
import type { CapturedExchange, ParsedHarEntry, RequestSpec, SlotId } from '../../shared/types';

export type ImportTab = 'har' | 'raw' | 'curl';

interface ImportModalProps {
  initialTab: ImportTab;
  defaultSlot: SlotId;
  onClose: () => void;
  onAssignExchange: (exchange: CapturedExchange) => void;
  onApplyCurl: (req: RequestSpec, warnings: string[]) => void;
}

const HAR_DISPLAY_LIMIT = 120;

export function ImportModal({
  initialTab,
  defaultSlot,
  onClose,
  onAssignExchange,
  onApplyCurl,
}: ImportModalProps) {
  const [tab, setTab] = useState<ImportTab>(initialTab);
  const [targetSlot, setTargetSlot] = useState<SlotId>(defaultSlot);
  const [error, setError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // HAR state
  const [harEntries, setHarEntries] = useState<ParsedHarEntry[]>([]);
  const [harFilter, setHarFilter] = useState('');
  const [harPaste, setHarPaste] = useState('');

  // Raw response state
  const [rawText, setRawText] = useState('');
  const [rawUrl, setRawUrl] = useState('');
  const [rawStatus, setRawStatus] = useState('200');

  // cURL state
  const [curlText, setCurlText] = useState('');

  // Escape key closes modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const loadHarString = async (text: string) => {
    setError(null);
    setParsing(true);
    try {
      const parsed = await parseHarJson(text);
      if (parsed.length === 0) {
        setError('HAR parsed, but no valid http(s) entries were found.');
        return;
      }
      setHarEntries(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse HAR.');
    } finally {
      setParsing(false);
    }
  };

  const readHarFile = async (file: File) => {
    try {
      const text = await file.text();
      await loadHarString(text);
    } catch (err) {
      setError(`Could not read file "${file.name}": ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleHarFile = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    // Reset input value so re-selecting the same .har file still triggers onChange.
    input.value = '';
    if (!file) return;
    await readHarFile(file);
  };

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) await readHarFile(file);
  };

  const pickHarEntry = (entry: ParsedHarEntry, slot: SlotId) => {
    onAssignExchange({
      ...entry.exchange,
      slot,
      label: slot === 'A' ? 'Authed' : 'Compare',
    });
    onClose();
  };

  const handleRawImport = async () => {
    setError(null);
    if (!rawText.trim()) {
      setError('Paste a raw HTTP response or JSON/text body.');
      return;
    }
    const trimmedUrl = rawUrl.trim();
    if (trimmedUrl) {
      try {
        const u = new URL(trimmedUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          setError('Optional URL must use http:// or https://.');
          return;
        }
      } catch {
        setError('Optional URL is invalid — include http:// or https:// or leave blank.');
        return;
      }
    }
    const parsedStatus = Number.parseInt(rawStatus, 10);
    const status = Number.isFinite(parsedStatus) && parsedStatus >= 100 && parsedStatus <= 599 ? parsedStatus : 200;
    const exchange = await parseRawResponse({
      slot: targetSlot,
      label: targetSlot === 'A' ? 'Authed' : 'Compare',
      rawText,
      url: trimmedUrl || undefined,
      fallbackStatus: status,
    });
    onAssignExchange(exchange);
    onClose();
  };

  const handleCurlImport = () => {
    setError(null);
    try {
      const res = parseCurlCommand(curlText);
      onApplyCurl(res.request, res.warnings);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse cURL command.');
    }
  };

  const filteredHar = harEntries.filter((entry) => {
    const q = harFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.url.toLowerCase().includes(q) ||
      entry.method.toLowerCase().includes(q) ||
      String(entry.status).includes(q)
    );
  });

  const shownHar = filteredHar.slice(0, HAR_DISPLAY_LIMIT);

  return (
    <div
      class="rd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Import capture"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="rd-modal">
        <div class="rd-modal-head">
          <h2>Import into Slot {defaultSlot}</h2>
          <button type="button" class="rd-icon-btn" aria-label="Close import modal" onClick={onClose}>
            ✕
          </button>
        </div>

        <div class="rd-seg-tabs full" role="tablist" aria-label="Import source">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'har'}
            class={`rd-seg-btn ${tab === 'har' ? 'active' : ''}`}
            onClick={() => { setTab('har'); setError(null); }}
          >
            HAR Import
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'raw'}
            class={`rd-seg-btn ${tab === 'raw' ? 'active' : ''}`}
            onClick={() => { setTab('raw'); setError(null); }}
          >
            Raw / JSON
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'curl'}
            class={`rd-seg-btn ${tab === 'curl' ? 'active' : ''}`}
            onClick={() => { setTab('curl'); setError(null); }}
          >
            cURL (Req)
          </button>
        </div>

        {error && <div class="rd-banner error compact" role="alert">{error}</div>}

        {tab === 'har' && (
          <div class="rd-modal-body">
            <p class="rd-hint">
              Recommended for <strong>cookie-authenticated sessions</strong> (HttpOnly &amp; SameSite cookies).
              In DevTools Network: right-click → <em>Save all as HAR with content</em>. Zero permissions needed.
            </p>

            <div
              class={`rd-dropzone ${dragOver ? 'over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
            >
              <input
                type="file"
                accept=".har,.json,application/json"
                aria-label="Choose HAR file"
                class="rd-file"
                onChange={handleHarFile}
              />
              <span class="rd-hint">or drag &amp; drop a <code>.har</code> file here</span>
            </div>

            {parsing && (
              <div class="rd-slot-loading">
                <span class="rd-spinner" aria-hidden="true" /> Parsing HAR file…
              </div>
            )}

            {harEntries.length === 0 && !parsing && (
              <>
                <textarea
                  class="rd-textarea mono"
                  rows={5}
                  aria-label="Paste HAR JSON"
                  placeholder="…or paste HAR JSON here"
                  value={harPaste}
                  onInput={(e) => setHarPaste((e.currentTarget as HTMLTextAreaElement).value)}
                />
                <button
                  type="button"
                  class="rd-btn primary"
                  disabled={!harPaste.trim()}
                  onClick={() => loadHarString(harPaste)}
                >
                  Parse pasted HAR
                </button>
              </>
            )}

            {harEntries.length > 0 && (
              <>
                <div class="rd-ignore-keys-row" style={{ padding: 0, border: 'none' }}>
                  <input
                    type="search"
                    aria-label="Filter HAR entries"
                    class="rd-input compact"
                    placeholder={`Filter ${harEntries.length} entries (URL, method, status)…`}
                    value={harFilter}
                    onInput={(e) => setHarFilter((e.currentTarget as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="rd-btn"
                    onClick={() => { setHarEntries([]); setHarFilter(''); setHarPaste(''); }}
                  >
                    Reset
                  </button>
                </div>

                {filteredHar.length === 0 ? (
                  <div class="rd-empty-inline">No HAR entries match &ldquo;{harFilter}&rdquo;.</div>
                ) : (
                  <>
                    <div class="rd-har-list">
                      {shownHar.map((entry) => (
                        <div key={entry.id} class="rd-har-item">
                          <div class="rd-har-meta">
                            <div class="rd-har-top">
                              <span class="rd-har-status">{entry.status}</span>
                              <span class="rd-har-method">{entry.method}</span>
                              <span class="rd-har-size">{formatBytes(entry.bodyBytes)}</span>
                              {entry.isBinary && <span class="rd-tag">bin</span>}
                              {entry.contentMissing && <span class="rd-tag kind-changed">no body</span>}
                            </div>
                            <div class="rd-har-url mono" title={entry.url}>{entry.url}</div>
                          </div>
                          <div class="rd-har-btns">
                            <button
                              type="button"
                              class={`rd-btn ${defaultSlot === 'A' ? 'primary' : ''}`}
                              onClick={() => pickHarEntry(entry, 'A')}
                            >
                              Set A
                            </button>
                            <button
                              type="button"
                              class={`rd-btn ${defaultSlot === 'B' ? 'primary' : ''}`}
                              onClick={() => pickHarEntry(entry, 'B')}
                            >
                              Set B
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {filteredHar.length > HAR_DISPLAY_LIMIT && (
                      <div class="rd-hint">
                        Showing {HAR_DISPLAY_LIMIT} of {filteredHar.length} entries — narrow the filter to see more.
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'raw' && (
          <div class="rd-modal-body">
            <p class="rd-hint">
              Paste a raw HTTP response (<code>HTTP/1.1 200 OK</code> + headers + body) or a plain JSON/text response body.
            </p>
            <div class="rd-two-col responsive">
              <select
                aria-label="Target slot"
                class="rd-select"
                value={targetSlot}
                onChange={(e) => setTargetSlot((e.currentTarget as HTMLSelectElement).value as SlotId)}
              >
                <option value="A">Assign to Slot A</option>
                <option value="B">Assign to Slot B</option>
              </select>
              <input
                type="number"
                min="100"
                max="599"
                aria-label="Fallback HTTP status"
                class="rd-input"
                placeholder="Fallback status (200)"
                value={rawStatus}
                onInput={(e) => setRawStatus((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
            <input
              type="text"
              inputMode="url"
              spellcheck={false}
              aria-label="Optional reference URL"
              class="rd-input"
              placeholder="Optional URL (https://api.example.com/me)"
              value={rawUrl}
              onInput={(e) => setRawUrl((e.currentTarget as HTMLInputElement).value)}
            />
            <textarea
              class="rd-textarea mono"
              rows={8}
              aria-label="Raw HTTP response or body"
              placeholder={'HTTP/1.1 200 OK\nContent-Type: application/json\n\n{"id": 1, "name": "Alice"}'}
              value={rawText}
              onInput={(e) => setRawText((e.currentTarget as HTMLTextAreaElement).value)}
            />
            <button type="button" class="rd-btn primary" onClick={handleRawImport}>
              Load into Slot {targetSlot}
            </button>
          </div>
        )}

        {tab === 'curl' && (
          <div class="rd-modal-body">
            <div class="rd-banner warn compact">
              <strong>Request spec only (no response).</strong> Supports bash, Chrome/Firefox, and Windows cmd.exe cURL.
              Use for <strong>Bearer / API-key</strong> replay. Pasted <code>Cookie</code> headers cannot be sent via Fetch — use <strong>HAR Import</strong> or the <strong>DevTools tab</strong> for cookie sessions.
            </div>
            <textarea
              class="rd-textarea mono"
              rows={7}
              aria-label="cURL command"
              placeholder="curl 'https://api.example.com/v1/me' -H 'Authorization: Bearer ...'"
              value={curlText}
              onInput={(e) => setCurlText((e.currentTarget as HTMLTextAreaElement).value)}
            />
            <button type="button" class="rd-btn primary" onClick={handleCurlImport}>
              Load into Request Composer
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
