import { useState } from 'preact/hooks';
import { formatBytes, formatDurationMs } from '../../shared/hash';
import { redactHeaderValue, redactJsonValue, redactUrl } from '../../shared/redact';
import { tryParseJson } from '../../core/normalizer';
import type { CapturedExchange } from '../../shared/types';

interface SingleSlotInspectorProps {
  exchange: CapturedExchange;
  onCopyText: (label: string, text: string) => void;
}

type InspectorTab = 'body' | 'headers' | 'request';

export function SingleSlotInspector({ exchange, onCopyText }: SingleSlotInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('body');
  const [reveal, setReveal] = useState(false);

  const resHeaders = Object.entries(exchange.headers);
  const reqHeaders = Object.entries(exchange.request.sentHeaders ?? exchange.request.headers);
  const dropped = exchange.request.droppedForbiddenHeaders ?? [];

  return (
    <section class="rd-card rd-diff-panel">
      <div class="rd-card-header">
        <strong>Slot {exchange.slot} Inspector</strong>
        <span class="rd-hint">
          {exchange.status || 'ERR'} · {formatBytes(exchange.bodyBytes)} · {formatDurationMs(exchange.durationMs)}
        </span>
      </div>

      <div class="rd-main-tabs three" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'body'} class={`rd-tab-btn ${tab === 'body' ? 'active' : ''}`} onClick={() => setTab('body')}>
          Response Body
        </button>
        <button type="button" role="tab" aria-selected={tab === 'headers'} class={`rd-tab-btn ${tab === 'headers' ? 'active' : ''}`} onClick={() => setTab('headers')}>
          Res Headers ({resHeaders.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'request'} class={`rd-tab-btn ${tab === 'request' ? 'active' : ''}`} onClick={() => setTab('request')}>
          Sent Request
        </button>
      </div>

      {tab === 'body' && (
        <div class="rd-drawer-body">
          {exchange.error && (
            <div class="rd-banner error compact" role="alert">{exchange.error}</div>
          )}
          {exchange.truncated && (
            <div class="rd-banner warn compact">Body truncated at 2 MB streaming cap.</div>
          )}
          <div class="rd-raw-box">
            <div class="rd-raw-head">
              <span>{exchange.contentType || 'unknown type'}</span>
              {!exchange.isBinary && exchange.bodyText && (
                <button type="button" class="rd-micro-btn" onClick={() => onCopyText('Response body', exchange.bodyText)}>
                  Copy
                </button>
              )}
            </div>
            <pre class="rd-pre mono">
              {exchange.isBinary
                ? `Binary content (${formatBytes(exchange.bodyBytes)})\nSHA-256: ${exchange.bodyHash}`
                : exchange.contentMissing
                  ? '(body content missing from capture — re-export HAR with content)'
                  : exchange.bodyText || '(empty body)'}
            </pre>
          </div>
        </div>
      )}

      {tab === 'headers' && (
        <div>
          <div class="rd-subtoolbar">
            <label class="rd-inline-check">
              <input type="checkbox" checked={reveal} onChange={(e) => setReveal((e.currentTarget as HTMLInputElement).checked)} />
              Reveal secrets
            </label>
          </div>
          {resHeaders.length === 0 ? (
            <div class="rd-empty-inline">No response headers recorded.</div>
          ) : (
            <div class="rd-header-list">
              {resHeaders.map(([k, v]) => (
                <div key={k} class="rd-header-item">
                  <span class="rd-header-key mono">{k}</span>
                  <div class="rd-header-vals mono rd-pre-inline">
                    {reveal ? v : redactHeaderValue(k, v)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'request' && (
        <div class="rd-drawer-body">
          <div class="rd-subtoolbar" style={{ padding: 0, border: 'none' }}>
            <span class="mono" style={{ fontSize: '11px', wordBreak: 'break-all' }}>
              <strong>{exchange.request.method}</strong> {reveal ? exchange.request.url : redactUrl(exchange.request.url)}
            </span>
            <label class="rd-inline-check">
              <input type="checkbox" checked={reveal} onChange={(e) => setReveal((e.currentTarget as HTMLInputElement).checked)} />
              Reveal
            </label>
          </div>

          {dropped.length > 0 && (
            <div class="rd-banner warn compact">
              <strong>Stripped forbidden headers (browser Fetch):</strong> {dropped.join(', ')}
            </div>
          )}

          <div class="rd-raw-box">
            <div class="rd-raw-head">
              {exchange.source === 'fetch' ? 'Actual sent headers' : 'Captured request headers'} ({reqHeaders.length})
            </div>
            <pre class="rd-pre mono">
              {reqHeaders.length === 0
                ? '(none)'
                : reqHeaders.map(([k, v]) => `${k}: ${reveal ? v : redactHeaderValue(k, v)}`).join('\n')}
            </pre>
          </div>

          {exchange.request.body && (
            <div class="rd-raw-box">
              <div class="rd-raw-head">Request body</div>
              <pre class="rd-pre mono">
                {(() => {
                  if (reveal) return exchange.request.body;
                  const parsed = tryParseJson(exchange.request.body);
                  if (parsed.ok) return JSON.stringify(redactJsonValue(parsed.value), null, 2);
                  return '[Hidden — toggle Reveal to view raw request body]';
                })()}
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
