import { useState } from 'preact/hooks';
import { getPanelLabel } from '../../shared/browserApi';
import type { VerdictResult } from '../../shared/types';

interface HeaderBarProps {
  verdict: VerdictResult | null;
  hasAnySlot: boolean;
  canExport: boolean;
  historyCount: number;
  diagErrorCount: number;
  onSwap: () => void;
  onClear: () => void;
  onToggleHistory: () => void;
  onToggleDiagnostics: () => void;
  onExport: (format: 'markdown' | 'json', redact: boolean) => void;
  onCopy: (format: 'markdown' | 'json', redact: boolean) => void;
}

const VERDICT_LABEL: Record<VerdictResult['code'], string> = {
  'identical-success': 'Identical 2xx',
  'partial-exposure': 'Different 2xx',
  redirected: 'Redirected',
  blocked: 'Blocked',
  'not-found': '404 Not Found',
  inconclusive: 'Inconclusive',
};

export function HeaderBar({
  verdict,
  hasAnySlot,
  canExport,
  historyCount,
  diagErrorCount,
  onSwap,
  onClear,
  onToggleHistory,
  onToggleDiagnostics,
  onExport,
  onCopy,
}: HeaderBarProps) {
  const [exportOpen, setExportOpen] = useState(false);
  const [redactExport, setRedactExport] = useState(true);
  const panelLabel = getPanelLabel();

  return (
    <header class="rd-header">
      <div class="rd-brand">
        <span class="rd-logo" aria-hidden="true">A|B</span>
        <div class="rd-brand-text">
          <h1>Response Differ</h1>
          {verdict ? (
            <div class="rd-verdict-row">
              <span class={`rd-badge verdict-${verdict.code}`}>
                {VERDICT_LABEL[verdict.code]}
              </span>
              <span class={`rd-conf conf-${verdict.confidence}`}>
                {verdict.confidence}
              </span>
            </div>
          ) : (
            <span class="rd-subtitle">No interception · {panelLabel}</span>
          )}
        </div>
      </div>

      <div class="rd-header-actions">
        <button
          type="button"
          class="rd-icon-btn"
          aria-label="Toggle session history"
          title="Session history"
          onClick={onToggleHistory}
        >
          Hist{historyCount > 0 ? ` (${historyCount})` : ''}
        </button>
        <button
          type="button"
          class={`rd-icon-btn ${diagErrorCount > 0 ? 'danger' : ''}`}
          aria-label="Toggle diagnostics log"
          title="Diagnostics & errors"
          onClick={onToggleDiagnostics}
        >
          Log{diagErrorCount > 0 ? ` (${diagErrorCount})` : ''}
        </button>
        <button
          type="button"
          class="rd-icon-btn"
          aria-label="Swap Slot A and Slot B"
          title="Swap Slot A and Slot B"
          disabled={!hasAnySlot}
          onClick={onSwap}
        >
          ⇄
        </button>
        {canExport && (
          <div class="rd-menu-wrap">
            <button
              type="button"
              class="rd-icon-btn"
              aria-label="Export or copy report"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((v) => !v)}
            >
              Export ▾
            </button>
            {exportOpen && (
              <div class="rd-popover" role="menu">
                <label class="rd-inline-check">
                  <input
                    type="checkbox"
                    checked={redactExport}
                    onChange={(e) => setRedactExport((e.currentTarget as HTMLInputElement).checked)}
                  />
                  Redact secrets
                </label>
                {!redactExport && (
                  <div class="rd-hint warn-text">Unredacted export includes tokens/cookies!</div>
                )}
                <button
                  type="button"
                  class="rd-menu-item"
                  onClick={() => { onExport('markdown', redactExport); setExportOpen(false); }}
                >
                  Download Markdown (.md)
                </button>
                <button
                  type="button"
                  class="rd-menu-item"
                  onClick={() => { onExport('json', redactExport); setExportOpen(false); }}
                >
                  Download JSON (.json)
                </button>
                <button
                  type="button"
                  class="rd-menu-item"
                  onClick={() => { onCopy('markdown', redactExport); setExportOpen(false); }}
                >
                  Copy Markdown
                </button>
                <button
                  type="button"
                  class="rd-menu-item"
                  onClick={() => { onCopy('json', redactExport); setExportOpen(false); }}
                >
                  Copy JSON
                </button>
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          class="rd-icon-btn danger"
          aria-label="Clear active session"
          title="Clear active session pair"
          disabled={!hasAnySlot}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
    </header>
  );
}
