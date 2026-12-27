import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ext, type DevToolsNetworkRequest } from '../shared/browserApi';
import { MAX_BODY_BYTES } from '../shared/constants';
import { formatBytes, formatDurationMs, sha256Hex } from '../shared/hash';
import { appendHeaderValue, hasCookieHeader, hasExplicitAuthHeader } from '../shared/redact';
import { savePendingDevToolsCapture } from '../shared/storage';
import { decodeUtf8IfText, isBinaryContentType, parsePositiveIntHeader } from '../core/normalizer';
import type { CapturedExchange, SlotId } from '../shared/types';
import '../sidepanel/styles.css';

interface LiveEntry {
  id: string;
  request: DevToolsNetworkRequest;
  method: string;
  url: string;
  status: number;
  statusText: string;
  size: number;
  durationMs: number;
  mimeType: string;
  timestamp: number;
}

function pairsToHeaders(pairs: Array<{ name: string; value: string }> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(pairs)) return out;
  for (const p of pairs) {
    if (!p?.name) continue;
    appendHeaderValue(out, p.name, p.value ?? '');
  }
  return out;
}

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const normalized = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const bin = atob(normalized + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function DevToolsPanel() {
  const [entries, setEntries] = useState<LiveEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [onlyApi, setOnlyApi] = useState(true);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'warn' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const network = ext?.devtools?.network;
    if (!network?.onRequestFinished) {
      setFeedback({ kind: 'warn', text: 'DevTools network API is unavailable in this context.' });
      return;
    }

    const onFinish = (req: DevToolsNetworkRequest) => {
      const url = req.request?.url ?? '';
      if (!/^https?:\/\//i.test(url)) return;
      const item: LiveEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        request: req,
        method: (req.request.method ?? 'GET').toUpperCase(),
        url,
        status: req.response?.status ?? 0,
        statusText: req.response?.statusText ?? '',
        size: Math.max(req.response?.content?.size ?? 0, 0),
        durationMs: Math.max(0, Math.round(req.time ?? 0)),
        mimeType: req.response?.content?.mimeType ?? '',
        timestamp: Date.now(),
      };
      setEntries((prev) => [item, ...prev].slice(0, 200));
    };

    network.onRequestFinished.addListener(onFinish);
    return () => {
      network.onRequestFinished?.removeListener?.(onFinish);
    };
  }, []);

  const sendToSlot = (item: LiveEntry, slot: SlotId) => {
    setFeedback(null);
    const finish = async (content: string | undefined, encoding: string | undefined, contentMissing: boolean) => {
      try {
        const reqHeaders = pairsToHeaders(item.request.request.headers);
        const resHeaders = pairsToHeaders(item.request.response.headers);
        const contentType = resHeaders['content-type'] ?? item.mimeType ?? '';
        const contentEncoding = resHeaders['content-encoding'];
        const wireContentLength = parsePositiveIntHeader(resHeaders['content-length']);
        const locationHeader = resHeaders['location'] || item.request.response.redirectURL || undefined;

        let rawBytes: Uint8Array = new Uint8Array(0);
        let isBinary = isBinaryContentType(contentType);
        let bodyText = '';
        if (typeof content === 'string' && content.length > 0) {
          if (encoding?.toLowerCase() === 'base64') {
            const decoded = decodeBase64(content);
            if (decoded) rawBytes = decoded;
            else {
              rawBytes = new TextEncoder().encode(content);
              isBinary = true;
            }
          } else {
            rawBytes = new TextEncoder().encode(content);
          }
        }

        let truncated = false;
        if (rawBytes.byteLength > MAX_BODY_BYTES) {
          rawBytes = rawBytes.slice(0, MAX_BODY_BYTES);
          truncated = true;
        }

        if (rawBytes.byteLength > 0 && !isBinary) {
          const dec = decodeUtf8IfText(rawBytes, contentType);
          isBinary = dec.isBinary;
          bodyText = dec.text;
        }

        const bodyHash = await sha256Hex(rawBytes);
        const postData = item.request.request.postData;
        const bodyStr =
          postData?.text ||
          (postData?.params?.length
            ? postData.params.map((p) => `${encodeURIComponent(p.name)}=${encodeURIComponent(p.value ?? '')}`).join('&')
            : undefined);

        const exchange: CapturedExchange = {
          slot,
          label: slot === 'A' ? 'Authed' : 'Compare',
          source: 'devtools',
          timestamp: item.timestamp,
          request: {
            url: item.url,
            method: item.method,
            headers: reqHeaders,
            body: bodyStr,
            hasExplicitAuthHeader: hasExplicitAuthHeader(reqHeaders),
            hasCookieHeader: hasCookieHeader(reqHeaders),
          },
          status: item.status,
          statusText: item.statusText,
          httpVersion: item.request.response.httpVersion || item.request.request.httpVersion,
          redirected: item.status >= 300 && item.status < 400,
          finalUrl: item.url,
          locationHeader,
          durationMs: item.durationMs,
          headers: resHeaders,
          contentType,
          contentEncoding,
          wireContentLength,
          bodyText,
          bodyBytes: rawBytes.byteLength,
          bodyHash,
          isBinary,
          contentMissing,
          truncated,
        };

        await savePendingDevToolsCapture(exchange);
        ext?.runtime?.sendMessage?.({ type: 'RD_CAPTURE_FROM_DEVTOOLS', payload: exchange })?.catch?.(() => {
          // Side panel/sidebar may be closed; pending session storage already holds the capture.
        });

        setFeedback({
          kind: contentMissing ? 'warn' : 'info',
          text: contentMissing
            ? `Sent ${item.method} ${item.status} to Slot ${slot}, but body was unavailable (redirect/evicted). Use HAR export if needed.`
            : `Sent ${item.method} ${item.status} (${formatBytes(rawBytes.byteLength)}) to Slot ${slot}. Open Response Differ panel to inspect.`,
        });
      } catch (err) {
        setFeedback({
          kind: 'err',
          text: `Failed to capture Slot ${slot}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    };

    // Support both Chrome callback-based getContent(cb) and Firefox Promise-based getContent().
    let settled = false;
    const done = (content?: string, encoding?: string) => {
      if (settled) return;
      settled = true;
      const missing = (!content || content.length === 0) && item.size > 0;
      void finish(content, encoding, missing);
    };
    try {
      const maybePromise = item.request.getContent(done) as unknown as Promise<[string, string]> | undefined;
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then((res) => {
          if (Array.isArray(res)) done(res[0], res[1]);
          else done('', '');
        }).catch(() => done('', ''));
      }
    } catch {
      done('', '');
    }
  };

  const filtered = entries.filter((e) => {
    if (onlyApi && /\.(js|css|png|jpe?g|gif|webp|woff2?|ttf|ico)(\?|$)/i.test(e.url)) {
      return false;
    }
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      e.url.toLowerCase().includes(q) ||
      e.method.toLowerCase().includes(q) ||
      String(e.status).includes(q)
    );
  });

  return (
    <div class="rd-devtools-shell">
      <div class="rd-devtools-bar">
        <strong>Response Differ — Passive Capture</strong>
        <label class="rd-inline-check">
          <input
            type="checkbox"
            checked={onlyApi}
            onChange={(e) => setOnlyApi((e.currentTarget as HTMLInputElement).checked)}
          />
          Hide static assets
        </label>
        <input
          type="search"
          class="rd-input compact"
          style={{ maxWidth: '240px' }}
          placeholder="Filter URL, method, status…"
          value={filter}
          onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)}
        />
        <button type="button" class="rd-btn" onClick={() => setEntries([])}>
          Clear list
        </button>
      </div>

      {feedback && (
        <div class={`rd-banner ${feedback.kind} compact`} role="status">
          {feedback.text}
        </div>
      )}

      <p class="rd-hint">
        Trigger requests in the page while this DevTools tab is open (captures HttpOnly/SameSite cookies with zero interception). Click <strong>Set A</strong> or <strong>Set B</strong> to send straight to the Side Panel / Sidebar.
      </p>

      {filtered.length === 0 ? (
        <div class="rd-empty-inline">
          No requests captured yet. Reload or interact with the tab while DevTools is open.
        </div>
      ) : (
        <div class="rd-har-list" style={{ maxHeight: 'calc(100vh - 150px)' }}>
          {filtered.map((item) => (
            <div key={item.id} class="rd-har-item">
              <div class="rd-har-meta">
                <div class="rd-har-top">
                  <span class="rd-har-status">{item.status}</span>
                  <span class="rd-har-method">{item.method}</span>
                  <span class="rd-har-size">{formatBytes(item.size)}</span>
                  <span class="rd-har-size">{formatDurationMs(item.durationMs)}</span>
                </div>
                <div class="rd-har-url mono" title={item.url}>{item.url}</div>
              </div>
              <div class="rd-har-btns">
                <button type="button" class="rd-btn primary" onClick={() => sendToSlot(item, 'A')}>
                  Set A
                </button>
                <button type="button" class="rd-btn" onClick={() => sendToSlot(item, 'B')}>
                  Set B
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const root = document.getElementById('devtools-app');
if (root) render(<DevToolsPanel />, root);
