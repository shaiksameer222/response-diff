import { clearDiagnostics } from '../../shared/browserApi';
import type { DiagnosticEntry } from '../../shared/types';

interface DiagnosticsDrawerProps {
  entries: DiagnosticEntry[];
  onClose: () => void;
}

export function DiagnosticsDrawer({ entries, onClose }: DiagnosticsDrawerProps) {
  return (
    <section class="rd-card rd-drawer">
      <div class="rd-card-header">
        <strong>Diagnostics Log ({entries.length})</strong>
        <div class="rd-composer-links">
          {entries.length > 0 && (
            <button type="button" class="rd-link-btn" onClick={clearDiagnostics}>
              Clear log
            </button>
          )}
          <button type="button" class="rd-icon-btn" aria-label="Close diagnostics" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div class="rd-drawer-body">
        {entries.length === 0 ? (
          <div class="rd-empty-inline">No errors or warnings recorded.</div>
        ) : (
          <div class="rd-diag-list mono">
            {entries.map((entry) => (
              <div key={entry.id} class={`rd-diag-item level-${entry.level}`}>
                <span class="rd-diag-meta">
                  [{entry.level.toUpperCase()}] {entry.scope} · {new Date(entry.timestamp).toLocaleTimeString()}
                </span>
                <span>{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
