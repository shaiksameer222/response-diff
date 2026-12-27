import { JWT_VALUE_RE, MAX_EXPORT_DIFF_LINES, SENSITIVE_JSON_KEY_RE } from '../shared/constants';
import { formatBytes, formatDurationMs } from '../shared/hash';
import {
  redactHeaders,
  redactHeaderValue,
  redactJsonPathValue,
  redactUrl,
} from '../shared/redact';
import type { CapturedExchange, DiffOptions, DiffResult } from '../shared/types';

function redactDiffLineText(line: string, redact: boolean): string {
  if (!redact) return line;
  // Redact any quoted JSON "key": "value" pair matching sensitive keys (pretty-printed OR inline).
  let out = line.replace(
    /("([^"]+)"\s*:\s*)"(?:\\.|[^"\\])*"/g,
    (full, prefix: string, key: string) =>
      SENSITIVE_JSON_KEY_RE.test(key) ? `${prefix}"[REDACTED]"` : full,
  );
  // Redact Bearer/Basic/Digest/Token schemes in raw text/header lines.
  out = out.replace(
    /\b(Bearer|Basic|Digest|Token)\s+[A-Za-z0-9._~+/=-]{4,}/gi,
    '$1 [REDACTED]',
  );
  // Redact sensitive URL query parameters.
  out = out.replace(/https?:\/\/[^\s"'<>]+/g, (u) => redactUrl(u));
  // Redact standalone JWT strings.
  out = out.replace(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, (m) =>
    JWT_VALUE_RE.test(m) ? '[REDACTED_JWT]' : m,
  );
  return out;
}

function escapeMdInline(text: string): string {
  return text.replace(/[`\\|]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, ' ');
}

function escapeMdText(text: string): string {
  return text.replace(/\r?\n/g, ' ');
}

function safeUrl(url: string, redact: boolean): string {
  return redact ? redactUrl(url) : url;
}

export function buildMarkdownReport(
  slotA: CapturedExchange,
  slotB: CapturedExchange,
  diff: DiffResult,
  redact = true,
  options?: DiffOptions,
): string {
  const lines: string[] = [
    '# Response Differ Report',
    '',
    `- **Verdict:** \`${diff.verdict.code}\` (${diff.verdict.confidence} confidence) — ${escapeMdText(diff.verdict.headline)}`,
  ];

  if (diff.verdict.caveat) {
    lines.push(`- **Caveat:** ${escapeMdText(diff.verdict.caveat)}`);
  }

  lines.push(
    `- **Slot A (${escapeMdText(slotA.label)}):** \`${escapeMdInline(slotA.request.method)} ${escapeMdInline(safeUrl(slotA.request.url, redact))}\` → HTTP \`${slotA.status}\`, ${formatBytes(slotA.bodyBytes)}, ${formatDurationMs(slotA.durationMs)} (\`${slotA.source}\`)`,
    `- **Slot B (${escapeMdText(slotB.label)}):** \`${escapeMdInline(slotB.request.method)} ${escapeMdInline(safeUrl(slotB.request.url, redact))}\` → HTTP \`${slotB.status}\`, ${formatBytes(slotB.bodyBytes)}, ${formatDurationMs(slotB.durationMs)} (\`${slotB.source}\`)`,
    `- **Body Similarity:** ${diff.body.similarity}% (${diff.body.similarityMethod})`,
    `- **Redaction:** ${redact ? 'enabled (headers, URL query secrets, Location, JSON secret keys)' : 'DISABLED (unredacted)'}`,
    '',
  );

  if (diff.verdict.reasons.length > 0) {
    lines.push(
      '## Reasons',
      ...diff.verdict.reasons.map((r) => `- ${escapeMdText(redact ? r.replace(/https?:\/\/\S+/g, (u) => redactUrl(u)) : r)}`),
      '',
    );
  }
  if (diff.verdict.warnings.length > 0) {
    lines.push('## Warnings', ...diff.verdict.warnings.map((w) => `- ${escapeMdText(w)}`), '');
  }

  const headerChanges = diff.headers.filter((h) => {
    if (h.kind === 'unchanged' || h.kind === 'ignored') return false;
    if (h.kind === 'encoding-related' && options?.hideEncodingDiffs) return false;
    return true;
  });

  if (headerChanges.length > 0) {
    lines.push('## Header Changes', '', '| Header | Kind | Slot A | Slot B |', '| --- | --- | --- | --- |');
    for (const h of headerChanges) {
      const a = h.valueA !== undefined ? (redact ? redactHeaderValue(h.key, h.valueA) : h.valueA) : '—';
      const b = h.valueB !== undefined ? (redact ? redactHeaderValue(h.key, h.valueB) : h.valueB) : '—';
      lines.push(`| \`${escapeMdInline(h.key)}\` | ${h.kind} | \`${escapeMdInline(a)}\` | \`${escapeMdInline(b)}\` |`);
    }
    lines.push('');
  }

  if (diff.body.jsonChanges.length > 0) {
    const slice = diff.body.jsonChanges.slice(0, 100);
    lines.push(`## JSON Structural Changes (${slice.length} of ${diff.body.jsonChanges.length}${diff.body.jsonChangesTruncated ? '+' : ''})`, '');
    for (const c of slice) {
      const vA = redact ? redactJsonPathValue(c.path, c.valueA) : c.valueA;
      const vB = redact ? redactJsonPathValue(c.path, c.valueB) : c.valueB;
      lines.push(`- \`${escapeMdInline(c.path)}\` (**${c.kind}**): ${escapeMdText(JSON.stringify(vA))} → ${escapeMdText(JSON.stringify(vB))}`);
    }
    lines.push('');
  }

  if (diff.body.lines.length > 0) {
    const slice = diff.body.lines.slice(0, MAX_EXPORT_DIFF_LINES);
    const hasTripleBackticks = slice.some((l) => l.text.includes('```'));
    const fence = hasTripleBackticks ? '````' : '```';
    lines.push(`## Unified Body Diff (${slice.length} of ${diff.body.lines.length} lines)`, '', `${fence}diff`);
    for (const l of slice) {
      const prefix = l.type === 'added' ? '+' : l.type === 'removed' ? '-' : l.type === 'separator' ? '@@' : ' ';
      lines.push(`${prefix} ${redactDiffLineText(l.text, redact)}`);
    }
    lines.push(fence, '');
  }

  return lines.join('\n');
}

export function buildJsonReport(
  slotA: CapturedExchange,
  slotB: CapturedExchange,
  diff: DiffResult,
  redact = true,
  options?: DiffOptions,
): string {
  const sanitize = (ex: CapturedExchange) => ({
    slot: ex.slot,
    label: ex.label,
    source: ex.source,
    method: ex.request.method,
    url: safeUrl(ex.request.url, redact),
    status: ex.status,
    statusText: ex.statusText,
    durationMs: ex.durationMs,
    redirected: ex.redirected,
    finalUrl: safeUrl(ex.finalUrl, redact),
    locationHeader: ex.locationHeader ? safeUrl(ex.locationHeader, redact) : undefined,
    bodyBytes: ex.bodyBytes,
    wireContentLength: ex.wireContentLength,
    contentEncoding: ex.contentEncoding,
    bodyHash: ex.bodyHash,
    isBinary: ex.isBinary,
    contentMissing: Boolean(ex.contentMissing),
    truncated: ex.truncated,
    headers: redactHeaders(ex.headers, redact),
  });

  const headerChanges = diff.headers
    .filter((h) => {
      if (h.kind === 'unchanged' || h.kind === 'ignored') return false;
      if (h.kind === 'encoding-related' && options?.hideEncodingDiffs) return false;
      return true;
    })
    .map((h) => ({
      ...h,
      valueA: h.valueA !== undefined && redact ? redactHeaderValue(h.key, h.valueA) : h.valueA,
      valueB: h.valueB !== undefined && redact ? redactHeaderValue(h.key, h.valueB) : h.valueB,
    }));

  const diffLinesSlice = diff.body.lines.slice(0, MAX_EXPORT_DIFF_LINES).map((l) => ({
    ...l,
    text: redactDiffLineText(l.text, redact),
    segments: redact ? undefined : l.segments,
  }));

  return JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      redacted: redact,
      verdict: {
        ...diff.verdict,
        reasons: redact
          ? diff.verdict.reasons.map((r) => r.replace(/https?:\/\/\S+/g, (u) => redactUrl(u)))
          : diff.verdict.reasons,
      },
      requestDivergence: {
        ...diff.requestDivergence,
        urlA: diff.requestDivergence.urlA ? safeUrl(diff.requestDivergence.urlA, redact) : undefined,
        urlB: diff.requestDivergence.urlB ? safeUrl(diff.requestDivergence.urlB, redact) : undefined,
      },
      status: {
        ...diff.status,
        finalUrlA: safeUrl(diff.status.finalUrlA, redact),
        finalUrlB: safeUrl(diff.status.finalUrlB, redact),
        locationB: diff.status.locationB ? safeUrl(diff.status.locationB, redact) : undefined,
      },
      length: diff.length,
      headerCounts: diff.headerCounts,
      headerChanges,
      bodySummary: {
        mode: diff.body.mode,
        similarity: diff.body.similarity,
        similarityMethod: diff.body.similarityMethod,
        largeBodyGuarded: diff.body.largeBodyGuarded,
        hashMatches: diff.body.hashMatches,
        jsonChangesCount: diff.body.jsonChanges.length,
        jsonChangesTruncated: diff.body.jsonChangesTruncated,
        jsonChanges: diff.body.jsonChanges.slice(0, 100).map((c) => ({
          ...c,
          valueA: redact ? redactJsonPathValue(c.path, c.valueA) : c.valueA,
          valueB: redact ? redactJsonPathValue(c.path, c.valueB) : c.valueB,
        })),
        unifiedDiffLineCount: diff.body.lines.length,
        unifiedDiffTruncated: diff.body.lines.length > MAX_EXPORT_DIFF_LINES,
        unifiedDiffLines: diffLinesSlice,
      },
      slotA: sanitize(slotA),
      slotB: sanitize(slotB),
    },
    null,
    2,
  );
}
