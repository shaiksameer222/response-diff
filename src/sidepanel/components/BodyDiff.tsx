import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatBytes } from '../../shared/hash';
import type { BodyDiff as BodyDiffData, CapturedExchange } from '../../shared/types';

interface BodyDiffProps {
  body: BodyDiffData;
  slotA: CapturedExchange;
  slotB: CapturedExchange;
  onForceFullDiff: () => void;
  ignoredJsonKeys: string[];
  onChangeIgnoredKeys: (keys: string[]) => void;
  onCopyText: (label: string, text: string) => void;
}

type BodyView = 'unified' | 'json' | 'raw';

export function BodyDiff({
  body,
  slotA,
  slotB,
  onForceFullDiff,
  ignoredJsonKeys,
  onChangeIgnoredKeys,
  onCopyText,
}: BodyDiffProps) {
  const [view, setView] = useState<BodyView>(body.canonicalValidJson ? 'json' : 'unified');
  const [keysInput, setKeysInput] = useState(ignoredJsonKeys.join(', '));
  const [search, setSearch] = useState('');
  const [hunkIdx, setHunkIdx] = useState(0);
  const diffContainerRef = useRef<HTMLDivElement | null>(null);

  // Sync view whenever JSON validity changes (prevents stale "Canonical JSON identical" false positive!)
  useEffect(() => {
    if (!body.canonicalValidJson && view === 'json') {
      setView('unified');
    }
  }, [body.canonicalValidJson, view]);

  // Auto-prefer JSON view when switching to a brand new JSON pair
  const pairKey = `${slotA.timestamp}:${slotB.timestamp}:${slotA.bodyHash}:${slotB.bodyHash}`;
  const prevPairRef = useRef(pairKey);
  useEffect(() => {
    if (prevPairRef.current !== pairKey) {
      prevPairRef.current = pairKey;
      setView(body.canonicalValidJson ? 'json' : 'unified');
      setHunkIdx(0);
    }
  }, [pairKey, body.canonicalValidJson]);

  // Sync keys input when ignoredJsonKeys changes externally (e.g., hydration)
  useEffect(() => {
    setKeysInput(ignoredJsonKeys.join(', '));
  }, [ignoredJsonKeys]);

  const q = search.trim().toLowerCase();
  const filteredLines = useMemo(
    () =>
      q
        ? body.lines.filter((l) => l.type === 'separator' || l.text.toLowerCase().includes(q))
        : body.lines,
    [body.lines, q],
  );

  const changeLineIndices = useMemo(() => {
    const indices: number[] = [];
    let inChange = false;
    filteredLines.forEach((line, idx) => {
      const isChange = line.type === 'added' || line.type === 'removed';
      if (isChange && !inChange) {
        indices.push(idx);
        inChange = true;
      } else if (!isChange) {
        inChange = false;
      }
    });
    return indices;
  }, [filteredLines]);

  useEffect(() => {
    setHunkIdx((prev) => (changeLineIndices.length === 0 ? 0 : Math.min(prev, changeLineIndices.length - 1)));
  }, [changeLineIndices.length, q]);

  const jumpToHunk = (nextIdx: number) => {
    if (changeLineIndices.length === 0) return;
    const wrapped = (nextIdx + changeLineIndices.length) % changeLineIndices.length;
    setHunkIdx(wrapped);
    const lineIdx = changeLineIndices[wrapped];
    const el = diffContainerRef.current?.querySelector(`[data-line-idx="${lineIdx}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const applyIgnoredKeys = () => {
    const keys = Array.from(
      new Set(
        keysInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
    onChangeIgnoredKeys(keys);
  };

  const removeIgnoredKey = (key: string) => {
    onChangeIgnoredKeys(ignoredJsonKeys.filter((k) => k !== key));
  };

  if (body.mode === 'binary') {
    return (
      <div class="rd-binary-card">
        <h3>Binary content — compared by size &amp; SHA-256 hash</h3>
        <div class="rd-binary-row mono">
          <div class="rd-binary-head">
            <span>A ({formatBytes(slotA.bodyBytes)})</span>
            <button
              type="button"
              class="rd-micro-btn"
              onClick={() => onCopyText('Slot A SHA-256', slotA.bodyHash)}
            >
              Copy Hash
            </button>
          </div>
          <span class="rd-hash">{slotA.bodyHash || '—'}</span>
        </div>
        <div class="rd-binary-row mono">
          <div class="rd-binary-head">
            <span>B ({formatBytes(slotB.bodyBytes)})</span>
            <button
              type="button"
              class="rd-micro-btn"
              onClick={() => onCopyText('Slot B SHA-256', slotB.bodyHash)}
            >
              Copy Hash
            </button>
          </div>
          <span class="rd-hash">{slotB.bodyHash || '—'}</span>
        </div>
        <div class={`rd-badge ${body.hashMatches ? 'verdict-identical-success' : 'verdict-blocked'}`}>
          {body.hashMatches ? 'SHA-256 identical' : 'SHA-256 differs'}
        </div>
      </div>
    );
  }

  if (body.mode === 'mixed-binary') {
    return (
      <div class="rd-binary-card">
        <h3>One side is binary, the other is text</h3>
        <p class="rd-hint">
          Showing the readable text payload alongside the binary hash so you can still inspect error/auth responses.
        </p>
        <div class="rd-raw-grid">
          <div class="rd-raw-box">
            <div class="rd-raw-head">
              Slot A ({slotA.isBinary ? 'binary' : 'text'} · {formatBytes(slotA.bodyBytes)})
            </div>
            <pre class="rd-pre mono">
              {slotA.isBinary ? `SHA-256: ${slotA.bodyHash}` : slotA.bodyText || '(empty)'}
            </pre>
          </div>
          <div class="rd-raw-box">
            <div class="rd-raw-head">
              Slot B ({slotB.isBinary ? 'binary' : 'text'} · {formatBytes(slotB.bodyBytes)})
            </div>
            <pre class="rd-pre mono">
              {slotB.isBinary ? `SHA-256: ${slotB.bodyHash}` : slotB.bodyText || '(empty)'}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  const filteredJsonChanges = q
    ? body.jsonChanges.filter(
        (c) =>
          c.path.toLowerCase().includes(q) ||
          JSON.stringify(c.valueA ?? '').toLowerCase().includes(q) ||
          JSON.stringify(c.valueB ?? '').toLowerCase().includes(q),
      )
    : body.jsonChanges;

  return (
    <div class="rd-body-diff">
      {(slotA.truncated || slotB.truncated) && (
        <div class="rd-banner warn compact">
          <strong>Truncated body:</strong>{' '}
          {slotA.truncated && slotB.truncated
            ? 'Both Slot A and Slot B'
            : slotA.truncated
              ? 'Slot A'
              : 'Slot B'}{' '}
          hit the 2 MB streaming cap. Diff covers the captured prefix only.
        </div>
      )}

      {(slotA.contentMissing || slotB.contentMissing) && (
        <div class="rd-banner warn compact">
          <strong>Missing body content:</strong> Re-export HAR using <em>Save all as HAR with content</em>.
        </div>
      )}

      <div class="rd-subtoolbar">
        <div class="rd-seg-tabs" role="tablist" aria-label="Body diff view">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'unified'}
            class={`rd-seg-btn ${view === 'unified' ? 'active' : ''}`}
            onClick={() => setView('unified')}
          >
            Unified
          </button>
          {body.canonicalValidJson && (
            <button
              type="button"
              role="tab"
              aria-selected={view === 'json'}
              class={`rd-seg-btn ${view === 'json' ? 'active' : ''}`}
              onClick={() => setView('json')}
            >
              JSON ({body.jsonChanges.length}{body.jsonChangesTruncated ? '+' : ''})
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={view === 'raw'}
            class={`rd-seg-btn ${view === 'raw' ? 'active' : ''}`}
            onClick={() => setView('raw')}
          >
            Raw A/B
          </button>
        </div>

        {view === 'unified' && changeLineIndices.length > 0 && (
          <div class="rd-hunk-nav">
            <span class="rd-hint">{hunkIdx + 1}/{changeLineIndices.length}</span>
            <button type="button" class="rd-micro-btn" aria-label="Previous change" onClick={() => jumpToHunk(hunkIdx - 1)}>
              ↑
            </button>
            <button type="button" class="rd-micro-btn" aria-label="Next change" onClick={() => jumpToHunk(hunkIdx + 1)}>
              ↓
            </button>
          </div>
        )}
      </div>

      {view !== 'raw' && (
        <div class="rd-filter-row">
          <input
            type="search"
            aria-label="Search diff"
            class="rd-input compact"
            placeholder={view === 'json' ? 'Filter JSON path or value…' : 'Filter diff lines…'}
            value={search}
            onInput={(e) => setSearch((e.currentTarget as HTMLInputElement).value)}
          />
        </div>
      )}

      {body.canonicalValidJson && (
        <div class="rd-ignore-keys-wrap">
          <div class="rd-ignore-keys-row">
            <input
              type="text"
              aria-label="Ignore JSON keys or dot paths"
              class="rd-input compact"
              placeholder="Ignore keys/paths: requestId, $.meta.ts"
              value={keysInput}
              onInput={(e) => setKeysInput((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyIgnoredKeys();
                }
              }}
            />
            <button type="button" class="rd-btn" onClick={applyIgnoredKeys}>
              Apply
            </button>
          </div>
          {ignoredJsonKeys.length > 0 && (
            <div class="rd-chip-list">
              {ignoredJsonKeys.map((k) => (
                <span key={k} class="rd-mini-chip">
                  {k}
                  <button
                    type="button"
                    class="rd-chip-x"
                    aria-label={`Remove ignored key ${k}`}
                    onClick={() => removeIgnoredKey(k)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {view === 'unified' && (
        <>
          {body.largeBodyGuarded ? (
            <div class="rd-banner warn">
              <div>
                <strong>Large body guard active</strong> ({body.lineCountA} / {body.lineCountB} lines).
                Similarity ({body.similarity}%) computed via fast multiset line-hash overlap.
              </div>
              <button type="button" class="rd-btn" onClick={onForceFullDiff}>
                Run full line diff anyway
              </button>
            </div>
          ) : filteredLines.length === 0 ? (
            <div class="rd-empty-inline">
              {q
                ? 'No diff lines match your search.'
                : body.mode === 'empty'
                  ? 'Both response bodies are empty.'
                  : 'Response bodies are identical (after active normalization).'}
            </div>
          ) : (
            <div class="rd-diff-lines mono" ref={diffContainerRef}>
              {filteredLines.map((line, i) => (
                <div key={i} data-line-idx={i} class={`rd-line line-${line.type}`}>
                  <span class="rd-ln">{line.lineA ?? ''}</span>
                  <span class="rd-ln">{line.lineB ?? ''}</span>
                  <span class="rd-prefix">
                    {line.type === 'added'
                      ? '+'
                      : line.type === 'removed'
                        ? '−'
                        : line.type === 'separator'
                          ? ''
                          : ' '}
                  </span>
                  <span class="rd-line-text">
                    {line.segments
                      ? line.segments.map((seg, si) =>
                          seg.changed ? (
                            <mark key={si} class={`rd-mark mark-${line.type}`}>
                              {seg.text}
                            </mark>
                          ) : (
                            <span key={si}>{seg.text}</span>
                          ),
                        )
                      : line.text}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {view === 'json' && body.canonicalValidJson && (
        <div class="rd-json-diff">
          {body.jsonChangesTruncated && (
            <div class="rd-banner warn compact">
              Showing first {body.jsonChanges.length} JSON structural differences (cap reached).
            </div>
          )}
          {filteredJsonChanges.length === 0 ? (
            <div class="rd-empty-inline">
              {q ? 'No JSON changes match your filter.' : 'Canonical JSON structures are identical.'}
            </div>
          ) : (
            filteredJsonChanges.map((entry, idx) => (
              <div key={idx} class={`rd-json-item kind-${entry.kind}`}>
                <div class="rd-json-path-row">
                  <span class="mono rd-json-path">{entry.path}</span>
                  <div class="rd-header-tags">
                    <span class={`rd-tag kind-${entry.kind}`}>{entry.kind}</span>
                    <button
                      type="button"
                      class="rd-micro-btn"
                      aria-label={`Copy path ${entry.path}`}
                      onClick={() => onCopyText('JSON path', entry.path)}
                    >
                      Copy
                    </button>
                  </div>
                </div>
                <div class="rd-json-vals mono">
                  {entry.kind !== 'added' && (
                    <div class="rd-val-row val-a">
                      <span class="rd-val-label">A</span>
                      <span class="rd-pre-inline">{JSON.stringify(entry.valueA)}</span>
                    </div>
                  )}
                  {entry.kind !== 'removed' && (
                    <div class="rd-val-row val-b">
                      <span class="rd-val-label">B</span>
                      <span class="rd-pre-inline">{JSON.stringify(entry.valueB)}</span>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {view === 'raw' && (
        <div class="rd-raw-grid">
          <div class="rd-raw-box">
            <div class="rd-raw-head">
              <span>Slot A ({formatBytes(slotA.bodyBytes)})</span>
              <button
                type="button"
                class="rd-micro-btn"
                onClick={() => onCopyText('Slot A body', slotA.bodyText)}
              >
                Copy
              </button>
            </div>
            <pre class="rd-pre mono">{slotA.bodyText || '(empty)'}</pre>
          </div>
          <div class="rd-raw-box">
            <div class="rd-raw-head">
              <span>Slot B ({formatBytes(slotB.bodyBytes)})</span>
              <button
                type="button"
                class="rd-micro-btn"
                onClick={() => onCopyText('Slot B body', slotB.bodyText)}
              >
                Copy
              </button>
            </div>
            <pre class="rd-pre mono">{slotB.bodyText || '(empty)'}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
