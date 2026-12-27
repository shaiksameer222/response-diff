import { useEffect, useState } from 'preact/hooks';
import { getDiagnostics, subscribeDiagnostics } from '../shared/browserApi';
import type { DiagnosticEntry, SlotId } from '../shared/types';
import { BodyDiff } from './components/BodyDiff';
import { CaptureSlots } from './components/CaptureSlots';
import { DiagnosticsDrawer } from './components/DiagnosticsDrawer';
import { HeaderBar } from './components/HeaderBar';
import { HeadersDiff } from './components/HeadersDiff';
import { HistoryDrawer } from './components/HistoryDrawer';
import { ImportModal, type ImportTab } from './components/ImportModal';
import { RequestComposer } from './components/RequestComposer';
import { SingleSlotInspector } from './components/SingleSlotInspector';
import { SummaryStrip } from './components/SummaryStrip';
import { useDiffSession } from './hooks/useDiffSession';

type DiffTab = 'body' | 'headers' | 'inspectA' | 'inspectB';

export function App() {
  const session = useDiffSession();
  const [diffTab, setDiffTab] = useState<DiffTab>('body');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DiagnosticEntry[]>(() => getDiagnostics());
  const [importState, setImportState] = useState<{ open: boolean; slot: SlotId; tab: ImportTab }>({
    open: false,
    slot: 'A',
    tab: 'har',
  });

  useEffect(() => {
    return subscribeDiagnostics(() => setDiagnostics(getDiagnostics()));
  }, []);

  const openImport = (slot: SlotId, tab: ImportTab = 'har') => {
    setImportState({ open: true, slot, tab });
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      session.setNotice({ kind: 'info', text: `Copied ${label}.` });
    } catch (err) {
      session.setNotice({
        kind: 'error',
        text: `Failed to copy ${label}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const diagErrorCount = diagnostics.filter((d) => d.level === 'error').length;
  const headerDiffBadgeCount = session.diff
    ? session.diff.headerCounts.added +
      session.diff.headerCounts.removed +
      session.diff.headerCounts.changed +
      (session.options.hideEncodingDiffs ? 0 : session.diff.headerCounts.encodingRelated)
    : 0;

  return (
    <div class="rd-app">
      <HeaderBar
        verdict={session.diff?.verdict ?? null}
        hasAnySlot={Boolean(session.slotA || session.slotB)}
        canExport={Boolean(session.slotA && session.slotB && session.diff)}
        historyCount={session.history.length}
        diagErrorCount={diagErrorCount}
        onSwap={session.swapSlots}
        onClear={session.clearAll}
        onToggleHistory={() => { setHistoryOpen((v) => !v); setDiagOpen(false); }}
        onToggleDiagnostics={() => { setDiagOpen((v) => !v); setHistoryOpen(false); }}
        onExport={session.exportReport}
        onCopy={session.copyReport}
      />

      <main class="rd-main">
        {session.notice && (
          <div class={`rd-banner ${session.notice.kind} compact dismissible`} role="alert" aria-live="polite">
            <span>{session.notice.text}</span>
            <button
              type="button"
              class="rd-close-inline"
              aria-label="Dismiss notification"
              onClick={() => session.setNotice(null)}
            >
              ✕
            </button>
          </div>
        )}

        {historyOpen && (
          <HistoryDrawer
            entries={session.history}
            onClose={() => setHistoryOpen(false)}
            onClear={session.clearHistoryList}
            onLoadUrl={(url, method) =>
              session.setComposer((prev) => ({ ...prev, url, method, headersText: '', body: '' }))
            }
          />
        )}

        {diagOpen && (
          <DiagnosticsDrawer
            entries={diagnostics}
            onClose={() => setDiagOpen(false)}
          />
        )}

        <CaptureSlots
          slotA={session.slotA}
          slotB={session.slotB}
          slotBMode={session.composer.slotBMode}
          loadingSlot={session.loadingSlot}
          elapsedMs={session.elapsedMs}
          onOpenImport={openImport}
          onLoadIntoComposer={session.loadSlotIntoComposer}
          onConfirmAuthedA={session.toggleConfirmedAuthed}
          onCopyText={copyText}
          onAbort={session.abortCapture}
        />

        <RequestComposer
          composer={session.composer}
          urlError={session.urlError}
          loadingSlot={session.loadingSlot}
          elapsedMs={session.elapsedMs}
          onChange={session.setComposer}
          onPrefillUrl={session.prefillActiveTabUrl}
          onOpenCurl={() => openImport('A', 'curl')}
          onCaptureFetch={session.captureViaFetch}
          onAbort={session.abortCapture}
        />

        {session.diff && session.slotA && session.slotB ? (
          <>
            <SummaryStrip
              diff={session.diff}
              options={session.options}
              onUpdateOptions={session.updateOptions}
            />

            <section class="rd-card rd-diff-panel">
              <div class="rd-main-tabs four" role="tablist" aria-label="Diff views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={diffTab === 'body'}
                  class={`rd-tab-btn ${diffTab === 'body' ? 'active' : ''}`}
                  onClick={() => setDiffTab('body')}
                >
                  Body ({session.diff.body.similarity}%)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={diffTab === 'headers'}
                  class={`rd-tab-btn ${diffTab === 'headers' ? 'active' : ''}`}
                  onClick={() => setDiffTab('headers')}
                >
                  Headers ({headerDiffBadgeCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={diffTab === 'inspectA'}
                  class={`rd-tab-btn ${diffTab === 'inspectA' ? 'active' : ''}`}
                  onClick={() => setDiffTab('inspectA')}
                >
                  Req A
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={diffTab === 'inspectB'}
                  class={`rd-tab-btn ${diffTab === 'inspectB' ? 'active' : ''}`}
                  onClick={() => setDiffTab('inspectB')}
                >
                  Req B
                </button>
              </div>

              {diffTab === 'body' && (
                <BodyDiff
                  body={session.diff.body}
                  slotA={session.slotA}
                  slotB={session.slotB}
                  ignoredJsonKeys={session.options.ignoredJsonKeys}
                  onChangeIgnoredKeys={(keys) => session.updateOptions({ ignoredJsonKeys: keys })}
                  onForceFullDiff={() => session.updateOptions({ forceFullLineDiff: true })}
                  onCopyText={copyText}
                />
              )}
              {diffTab === 'headers' && (
                <HeadersDiff
                  headers={session.diff.headers}
                  hideEncodingDiffs={session.options.hideEncodingDiffs}
                  onCopyText={copyText}
                />
              )}
              {diffTab === 'inspectA' && (
                <SingleSlotInspector exchange={session.slotA} onCopyText={copyText} />
              )}
              {diffTab === 'inspectB' && (
                <SingleSlotInspector exchange={session.slotB} onCopyText={copyText} />
              )}
            </section>
          </>
        ) : session.slotA || session.slotB ? (
          <>
            <SingleSlotInspector
              exchange={(session.slotA ?? session.slotB)!}
              onCopyText={copyText}
            />
            <section class="rd-banner info compact">
              <span>
                <strong>Slot {session.slotA ? 'B' : 'A'} is empty.</strong>{' '}
                Capture or import the second response to run the diff.
              </span>
              <button
                type="button"
                class="rd-btn primary"
                onClick={() => openImport(session.slotA ? 'B' : 'A', 'har')}
              >
                Import Slot {session.slotA ? 'B' : 'A'}
              </button>
            </section>
          </>
        ) : (
          <section class="rd-empty-state">
            <p class="rd-empty-title">Capture two responses to diff</p>
            <p class="rd-empty-desc">
              For <strong>cookie-authenticated apps</strong>, use the <strong>Response Differ DevTools tab</strong> or import a <strong>HAR</strong> file (preserves HttpOnly &amp; SameSite cookies).
              For <strong>Bearer / API-key APIs</strong>, enter a URL above and click <strong>Capture A → B</strong>.
            </p>
            <button
              type="button"
              class="rd-btn primary"
              onClick={() => openImport('A', 'har')}
            >
              Import HAR to Start
            </button>
          </section>
        )}
      </main>

      {importState.open && (
        <ImportModal
          initialTab={importState.tab}
          defaultSlot={importState.slot}
          onClose={() => setImportState((prev) => ({ ...prev, open: false }))}
          onAssignExchange={session.assignExchange}
          onApplyCurl={session.applyCurlRequest}
        />
      )}
    </div>
  );
}
