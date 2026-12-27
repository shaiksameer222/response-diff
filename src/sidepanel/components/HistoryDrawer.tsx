import { useState } from 'preact/hooks';
import { formatBytes, formatDurationMs } from '../../shared/hash';
import { redactUrl } from '../../shared/redact';
import type { HistoryEntry } from '../../shared/types';

interface HistoryDrawerProps {
  entries: HistoryEntry[];
  onClose: () => void;
  onClear: () => void;
  onLoadUrl: (url: string, method: string) => void;
}

export function HistoryDrawer({ entries, onClose, onClear, onLoadUrl }: HistoryDrawerProps) {
  const [filter, setFilter] = useState('');
  const [verdictFilter, setVerdictFilter] = useState('all');

  const filtered = entries.filter((e) => {
    if (verdictFilter !== 'all' && e.verdict !== verdictFilter) return false;
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return e.url.toLowerCase().includes(q) || e.method.toLowerCase().includes(q) || e.verdict.includes(q);
  });

  return (
    <section class="rd-card rd-drawer">
      <div class="rd-card-header">
        <strong>Session History ({entries.length})</strong>
        <div class="rd-composer-links">
          {entries.length > 0 && (
            <button type="button" class="rd-link-btn danger-text" onClick={onClear}>
              Clear all
            </button>
          )}
          <button type="button" class="rd-icon-btn" aria-label="Close history" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div class="rd-drawer-body">
        <div class="rd-two-col responsive">
          <input
            type="search"
            aria-label="Search history"
            class="rd-input compact"
            placeholder="Search URL or method…"
            value={filter}
            onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)}
          />
          <select
            aria-label="Filter by verdict"
            class="rd-select"
            value={verdictFilter}
            onChange={(e) => setVerdictFilter((e.currentTarget as HTMLSelectElement).value)}
          >
            <option value="all">All verdicts</option>
            <option value="identical-success">Identical 2xx</option>
            <option value="partial-exposure">Different 2xx</option>
            <option value="redirected">Redirected</option>
            <option value="blocked">Blocked</option>
            <option value="not-found">404 Not Found</option>
            <option value="inconclusive">Inconclusive</option>
          </select>
        </div>

        {filtered.length === 0 ? (
          <div class="rd-empty-inline">
            {entries.length === 0 ? 'No diff pairs recorded yet in this session.' : 'No history entries match your filter.'}
          </div>
        ) : (
          <div class="rd-har-list">
            {filtered.map((item) => (
              <div key={item.id} class="rd-har-item">
                <div class="rd-har-meta">
                  <div class="rd-har-top">
                    <span class={`rd-badge verdict-${item.verdict}`}>{item.verdict}</span>
                    <span>{item.statusA}→{item.statusB}</span>
                    <span class="rd-har-size">{item.similarity}%</span>
                    <span class="rd-har-size">{formatBytes(item.bytesA)}/{formatBytes(item.bytesB)}</span>
                    {item.durationMsA > 0 && (
                      <span class="rd-har-size">{formatDurationMs(item.durationMsA)}</span>
                    )}
                  </div>
                  <div class="rd-har-url mono" title={redactUrl(item.url)}>
                    {item.method} {redactUrl(item.url)}
                  </div>
                </div>
                {!item.url.startsWith('pasted://') && (
                  <button
                    type="button"
                    class="rd-btn"
                    onClick={() => { onLoadUrl(item.url, item.method); onClose(); }}
                  >
                    Load
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
