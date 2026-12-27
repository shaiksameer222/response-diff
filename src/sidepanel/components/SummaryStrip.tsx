import { formatBytes } from '../../shared/hash';
import { redactUrl } from '../../shared/redact';
import type { DiffOptions, DiffResult } from '../../shared/types';

interface SummaryStripProps {
  diff: DiffResult;
  options: DiffOptions;
  onUpdateOptions: (patch: Partial<DiffOptions>) => void;
}

export function SummaryStrip({ diff, options, onUpdateOptions }: SummaryStripProps) {
  const { status, length, headerCounts, body, verdict, requestDivergence } = diff;
  const deltaSign = length.deltaBytes > 0 ? '+' : '';
  const pctStr = length.deltaPercent === null ? '' : ` (${deltaSign}${length.deltaPercent}%)`;
  const isBlockedShift =
    status.statusA >= 200 &&
    status.statusA < 300 &&
    (status.statusB === 401 || status.statusB === 403 || status.statusB === 404);

  return (
    <section class="rd-summary-section">
      {(requestDivergence.urlDiffers || requestDivergence.methodDiffers) && (
        <div class="rd-banner warn compact">
          <strong>Request divergence:</strong>{' '}
          {requestDivergence.methodDiffers && (
            <span>Method {requestDivergence.methodA} → {requestDivergence.methodB}. </span>
          )}
          {requestDivergence.urlDiffers && (
            <span>URL differs between A and B.</span>
          )}
        </div>
      )}

      <div class={`rd-verdict-card verdict-${verdict.code}`}>
        <div class="rd-verdict-title">
          <strong>{verdict.headline}</strong>
          <span class={`rd-conf conf-${verdict.confidence}`}>
            {verdict.confidence} confidence
          </span>
        </div>
        {verdict.caveat && <p class="rd-verdict-caveat">{verdict.caveat}</p>}
        <ul class="rd-verdict-list">
          {verdict.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
        {verdict.warnings.length > 0 && (
          <ul class="rd-verdict-warnings">
            {verdict.warnings.map((w, i) => (
              <li key={i}>⚠ {w}</li>
            ))}
          </ul>
        )}
      </div>

      <div class="rd-kpi-grid">
        <div class="rd-kpi">
          <span class="rd-kpi-label">Status</span>
          <span class={`rd-kpi-value ${isBlockedShift ? 'good' : status.changed ? 'delta' : ''}`}>
            {status.statusA || 'ERR'} → {status.statusB || 'ERR'}
          </span>
          {status.redirectSource === 'http-3xx' && status.locationB && (
            <span class="rd-kpi-sub" title={redactUrl(status.locationB)}>
              ↳ {redactUrl(status.locationB)}
            </span>
          )}
          {status.redirectSource === 'fetch-heuristic' && (
            <span class="rd-kpi-sub" title={redactUrl(status.finalUrlB)}>
              Fetch redirected
            </span>
          )}
        </div>

        <div class="rd-kpi">
          <span class="rd-kpi-label">Decoded Bytes</span>
          <span class={`rd-kpi-value ${length.deltaBytes !== 0 ? 'delta' : ''}`}>
            {deltaSign}{length.deltaBytes} B{pctStr}
          </span>
          <span class="rd-kpi-sub">
            {formatBytes(length.bytesA)} → {formatBytes(length.bytesB)}
          </span>
        </div>

        <div class="rd-kpi">
          <span class="rd-kpi-label">Headers</span>
          <span class="rd-kpi-value">
            +{headerCounts.added} / −{headerCounts.removed} / ~{headerCounts.changed}
          </span>
          <span class="rd-kpi-sub">
            {headerCounts.ignored} noisy · {headerCounts.encodingRelated} enc
          </span>
        </div>

        <div class="rd-kpi">
          <span class="rd-kpi-label">Similarity</span>
          <span class="rd-kpi-value">{body.similarity}%</span>
          <span class="rd-kpi-sub">
            {body.mode === 'binary' ? 'SHA-256' : body.similarityMethod}
          </span>
        </div>
      </div>

      <div class="rd-toggles">
        <label class="rd-chip-toggle">
          <input
            type="checkbox"
            checked={options.ignoreNoisyHeaders}
            onChange={(e) =>
              onUpdateOptions({ ignoreNoisyHeaders: (e.currentTarget as HTMLInputElement).checked })
            }
          />
          Ignore noisy headers
        </label>
        <label class="rd-chip-toggle">
          <input
            type="checkbox"
            checked={options.hideEncodingDiffs}
            onChange={(e) =>
              onUpdateOptions({ hideEncodingDiffs: (e.currentTarget as HTMLInputElement).checked })
            }
          />
          Hide encoding diffs
        </label>
        <label class="rd-chip-toggle">
          <input
            type="checkbox"
            checked={options.canonicalJson}
            onChange={(e) =>
              onUpdateOptions({ canonicalJson: (e.currentTarget as HTMLInputElement).checked })
            }
          />
          Canonical JSON
        </label>
      </div>
    </section>
  );
}
