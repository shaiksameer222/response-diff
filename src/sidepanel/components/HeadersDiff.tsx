import { useState } from 'preact/hooks';
import { redactHeaderValue } from '../../shared/redact';
import type { HeaderDiffEntry } from '../../shared/types';

interface HeadersDiffProps {
  headers: HeaderDiffEntry[];
  hideEncodingDiffs: boolean;
  onCopyText: (label: string, text: string) => void;
}

export function HeadersDiff({ headers, hideEncodingDiffs, onCopyText }: HeadersDiffProps) {
  const [revealSensitive, setRevealSensitive] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [filter, setFilter] = useState('');

  const q = filter.trim().toLowerCase();
  const visible = headers.filter((h) => {
    if (h.kind === 'encoding-related' && hideEncodingDiffs) return false;
    if (h.kind === 'ignored' && !showIgnored) return false;
    if (h.kind === 'unchanged' && !showUnchanged) return false;
    if (q) {
      return (
        h.key.toLowerCase().includes(q) ||
        (h.valueA ?? '').toLowerCase().includes(q) ||
        (h.valueB ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const ignoredCount = headers.filter((h) => h.kind === 'ignored').length;
  const unchangedCount = headers.filter((h) => h.kind === 'unchanged').length;

  const fmt = (entry: HeaderDiffEntry, val: string | undefined) => {
    if (val === undefined) return '—';
    return revealSensitive ? val : redactHeaderValue(entry.key, val);
  };

  return (
    <div class="rd-headers-diff">
      <div class="rd-subtoolbar">
        <label class="rd-inline-check">
          <input
            type="checkbox"
            checked={revealSensitive}
            onChange={(e) => setRevealSensitive((e.currentTarget as HTMLInputElement).checked)}
          />
          Reveal secrets
        </label>
        <div class="rd-subtoolbar-right">
          {ignoredCount > 0 && (
            <button
              type="button"
              class="rd-link-btn"
              onClick={() => setShowIgnored((v) => !v)}
            >
              {showIgnored ? 'Hide' : 'Show'} noisy ({ignoredCount})
            </button>
          )}
          <button
            type="button"
            class="rd-link-btn"
            onClick={() => setShowUnchanged((v) => !v)}
          >
            {showUnchanged ? 'Hide' : 'Show'} same ({unchangedCount})
          </button>
        </div>
      </div>

      <div class="rd-filter-row">
        <input
          type="search"
          aria-label="Filter headers"
          class="rd-input compact"
          placeholder="Filter header name or value…"
          value={filter}
          onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)}
        />
      </div>

      {visible.length === 0 ? (
        <div class="rd-empty-inline">
          {q ? 'No headers match your filter.' : 'No visible header differences.'}
        </div>
      ) : (
        <div class="rd-header-list">
          {visible.map((h) => (
            <div key={h.key} class={`rd-header-item kind-${h.kind}`}>
              <div class="rd-header-key-row">
                <span class="rd-header-key mono">{h.key}</span>
                <div class="rd-header-tags">
                  {h.isSecurityRelevant && <span class="rd-tag sec">sec</span>}
                  <span class={`rd-tag kind-${h.kind}`}>{h.kind}</span>
                  <button
                    type="button"
                    class="rd-micro-btn"
                    title="Copy header diff"
                    aria-label={`Copy ${h.key} header`}
                    onClick={() =>
                      onCopyText(
                        `Header ${h.key}`,
                        `${h.key}:\n  A: ${fmt(h, h.valueA)}\n  B: ${fmt(h, h.valueB)}`,
                      )
                    }
                  >
                    Copy
                  </button>
                </div>
              </div>
              <div class="rd-header-vals mono">
                {h.kind !== 'added' && (
                  <div class="rd-val-row val-a">
                    <span class="rd-val-label">A</span>
                    <span class="rd-pre-inline">{fmt(h, h.valueA)}</span>
                  </div>
                )}
                {h.kind !== 'removed' && (
                  <div class="rd-val-row val-b">
                    <span class="rd-val-label">B</span>
                    <span class="rd-pre-inline">{fmt(h, h.valueB)}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
