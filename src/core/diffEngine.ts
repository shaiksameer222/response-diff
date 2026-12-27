import { diffLines, diffWordsWithSpace } from 'diff';
import {
  DEFAULT_IGNORED_HEADERS,
  ENCODING_HEADERS,
  LARGE_BODY_BYTE_THRESHOLD,
  LARGE_BODY_LINE_THRESHOLD,
  MAX_JSON_DIFF_ENTRIES,
  SECURITY_RELEVANT_HEADERS,
  UNIFIED_CONTEXT_LINES,
} from '../shared/constants';
import { fnv1a32, utf8ByteLength } from '../shared/hash';
import { isSensitiveHeader } from '../shared/redact';
import type {
  BodyDiff,
  CapturedExchange,
  DiffLine,
  DiffOptions,
  DiffResult,
  HeaderDiffEntry,
  JsonDiffEntry,
  LengthDiff,
  RequestDivergence,
  StatusDiff,
} from '../shared/types';
import {
  canonicalizeJsonValue,
  looksLikeJson,
  normalizeUrlForRedirectCompare,
  tryParseJson,
} from './normalizer';
import { computeVerdict } from './verdict';

const IGNORED_SET = new Set(DEFAULT_IGNORED_HEADERS);
const ENCODING_SET = new Set(ENCODING_HEADERS);
const SECURITY_SET = new Set(SECURITY_RELEVANT_HEADERS);

function is3xx(status: number): boolean {
  return status >= 300 && status < 400;
}

function computeRequestDivergence(
  a: CapturedExchange,
  b: CapturedExchange,
): RequestDivergence {
  const urlA = a.request.url;
  const urlB = b.request.url;
  const methodA = a.request.method.toUpperCase();
  const methodB = b.request.method.toUpperCase();
  const bothManualPlaceholder = urlA === 'pasted://manual' && urlB === 'pasted://manual';
  return {
    urlDiffers: !bothManualPlaceholder && Boolean(urlA && urlB && urlA !== urlB),
    methodDiffers: Boolean(methodA && methodB && methodA !== methodB),
    urlA,
    urlB,
    methodA,
    methodB,
  };
}

function computeStatusDiff(a: CapturedExchange, b: CapturedExchange): StatusDiff {
  const redirectedA =
    a.redirected ||
    Boolean(
      a.finalUrl &&
        a.request.url &&
        normalizeUrlForRedirectCompare(a.finalUrl) !== normalizeUrlForRedirectCompare(a.request.url),
    );
  const redirectedB =
    b.redirected ||
    Boolean(
      b.finalUrl &&
        b.request.url &&
        normalizeUrlForRedirectCompare(b.finalUrl) !== normalizeUrlForRedirectCompare(b.request.url),
    );

  let redirectSource: StatusDiff['redirectSource'] = 'none';
  if (b.source === 'fetch' && redirectedB) {
    redirectSource = 'fetch-heuristic';
  } else if (b.source !== 'fetch' && is3xx(b.status)) {
    redirectSource = 'http-3xx';
  }

  return {
    statusA: a.status,
    statusB: b.status,
    statusTextA: a.statusText,
    statusTextB: b.statusText,
    changed: a.status !== b.status,
    redirectedA,
    redirectedB,
    finalUrlA: a.finalUrl,
    finalUrlB: b.finalUrl,
    locationB: b.source === 'fetch' ? undefined : b.locationHeader,
    redirectSource,
  };
}

function computeLengthDiff(a: CapturedExchange, b: CapturedExchange): LengthDiff {
  const deltaBytes = b.bodyBytes - a.bodyBytes;
  const deltaPercent =
    a.bodyBytes > 0 ? Math.round((deltaBytes / a.bodyBytes) * 1000) / 10 : null;
  const encA = a.contentEncoding?.trim().toLowerCase() || undefined;
  const encB = b.contentEncoding?.trim().toLowerCase() || undefined;
  return {
    bytesA: a.bodyBytes,
    bytesB: b.bodyBytes,
    deltaBytes,
    deltaPercent,
    wireBytesA: a.wireContentLength,
    wireBytesB: b.wireContentLength,
    encodingA: encA,
    encodingB: encB,
    encodingDiffers: encA !== encB,
  };
}

function computeHeadersDiff(
  a: CapturedExchange,
  b: CapturedExchange,
  encodingDiffers: boolean,
  options: DiffOptions,
): { headers: HeaderDiffEntry[]; counts: DiffResult['headerCounts'] } {
  const allKeys = Array.from(
    new Set([...Object.keys(a.headers), ...Object.keys(b.headers)]),
  ).sort();

  const headers: HeaderDiffEntry[] = [];
  const counts: DiffResult['headerCounts'] = {
    added: 0,
    removed: 0,
    changed: 0,
    encodingRelated: 0,
    ignored: 0,
    unchanged: 0,
  };

  for (const key of allKeys) {
    const inA = Object.prototype.hasOwnProperty.call(a.headers, key);
    const inB = Object.prototype.hasOwnProperty.call(b.headers, key);
    const valueA = inA ? a.headers[key] : undefined;
    const valueB = inB ? b.headers[key] : undefined;
    const same = inA && inB && valueA === valueB;

    let kind: HeaderDiffEntry['kind'];
    if (same) {
      kind = 'unchanged';
      counts.unchanged++;
    } else if (encodingDiffers && ENCODING_SET.has(key)) {
      kind = 'encoding-related';
      counts.encodingRelated++;
    } else if (options.ignoreNoisyHeaders && IGNORED_SET.has(key)) {
      kind = 'ignored';
      counts.ignored++;
    } else if (!inA && inB) {
      kind = 'added';
      counts.added++;
    } else if (inA && !inB) {
      kind = 'removed';
      counts.removed++;
    } else {
      kind = 'changed';
      counts.changed++;
    }

    headers.push({
      key,
      kind,
      valueA,
      valueB,
      isSecurityRelevant: SECURITY_SET.has(key),
      isSensitive: isSensitiveHeader(key),
    });
  }

  const order: Record<HeaderDiffEntry['kind'], number> = {
    changed: 0,
    added: 1,
    removed: 2,
    'encoding-related': 3,
    ignored: 4,
    unchanged: 5,
  };
  headers.sort((x, y) => {
    const diffOrder = order[x.kind] - order[y.kind];
    if (diffOrder !== 0) return diffOrder;
    if (x.isSecurityRelevant !== y.isSecurityRelevant) {
      return x.isSecurityRelevant ? -1 : 1;
    }
    return x.key < y.key ? -1 : x.key > y.key ? 1 : 0;
  });

  return { headers, counts };
}

function collectJsonDiff(
  a: unknown,
  b: unknown,
  path: string,
  out: JsonDiffEntry[],
  limit = MAX_JSON_DIFF_ENTRIES,
): boolean {
  if (out.length >= limit) return true;
  if (Object.is(a, b)) return false;

  const aIsObj = a !== null && typeof a === 'object' && !Array.isArray(a);
  const bIsObj = b !== null && typeof b === 'object' && !Array.isArray(b);

  if (aIsObj && bIsObj) {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keys = Array.from(new Set([...Object.keys(objA), ...Object.keys(objB)])).sort();
    for (const k of keys) {
      if (out.length >= limit) return true;
      const nextPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
        ? `${path}.${k}`
        : `${path}[${JSON.stringify(k)}]`;
      const hasA = Object.prototype.hasOwnProperty.call(objA, k);
      const hasB = Object.prototype.hasOwnProperty.call(objB, k);
      if (!hasA && hasB) {
        out.push({ path: nextPath, kind: 'added', valueB: objB[k] });
      } else if (hasA && !hasB) {
        out.push({ path: nextPath, kind: 'removed', valueA: objA[k] });
      } else {
        if (collectJsonDiff(objA[k], objB[k], nextPath, out, limit)) return true;
      }
    }
    return out.length >= limit;
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      if (out.length >= limit) return true;
      const nextPath = `${path}[${i}]`;
      if (i >= a.length) {
        out.push({ path: nextPath, kind: 'added', valueB: b[i] });
      } else if (i >= b.length) {
        out.push({ path: nextPath, kind: 'removed', valueA: a[i] });
      } else {
        if (collectJsonDiff(a[i], b[i], nextPath, out, limit)) return true;
      }
    }
    return out.length >= limit;
  }

  out.push({ path, kind: 'changed', valueA: a, valueB: b });
  return out.length >= limit;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function normalizeTrailingNewline(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
}

/** Fast O(n) multiset line-hash similarity (handles duplicate lines better than plain sets). */
export function computeJaccardLineSimilarity(textA: string, textB: string): number {
  const linesA = splitLines(textA);
  const linesB = splitLines(textB);
  if (linesA.length === 0 && linesB.length === 0) return 100;
  if (linesA.length === 0 || linesB.length === 0) return 0;

  const countsA = new Map<number, number>();
  for (const line of linesA) {
    const h = fnv1a32(line);
    countsA.set(h, (countsA.get(h) ?? 0) + 1);
  }
  const countsB = new Map<number, number>();
  for (const line of linesB) {
    const h = fnv1a32(line);
    countsB.set(h, (countsB.get(h) ?? 0) + 1);
  }

  let intersection = 0;
  let union = 0;
  const allHashes = new Set([...countsA.keys(), ...countsB.keys()]);
  for (const h of allHashes) {
    const cA = countsA.get(h) ?? 0;
    const cB = countsB.get(h) ?? 0;
    intersection += Math.min(cA, cB);
    union += Math.max(cA, cB);
  }
  return union === 0 ? 100 : Math.round((intersection / union) * 100);
}

/**
 * Pairs each contiguous run of `removed` lines with the immediately following
 * contiguous run of `added` lines (fixing multi-line block mis-pairing).
 */
export function addWordHighlights(lines: DiffLine[]): DiffLine[] {
  const result: DiffLine[] = [...lines];
  let i = 0;
  while (i < result.length) {
    if (result[i].type === 'removed') {
      const rStart = i;
      while (i < result.length && result[i].type === 'removed') i++;
      const rEnd = i;
      const aStart = i;
      while (i < result.length && result[i].type === 'added') i++;
      const aEnd = i;

      const pairCount = Math.min(rEnd - rStart, aEnd - aStart);
      for (let k = 0; k < pairCount; k++) {
        const rem = result[rStart + k];
        const add = result[aStart + k];
        if (rem.text.length <= 2000 && add.text.length <= 2000) {
          const wordChanges = diffWordsWithSpace(rem.text, add.text);
          const segA: Array<{ text: string; changed: boolean }> = [];
          const segB: Array<{ text: string; changed: boolean }> = [];
          for (const part of wordChanges) {
            if (part.added) {
              segB.push({ text: part.value, changed: true });
            } else if (part.removed) {
              segA.push({ text: part.value, changed: true });
            } else {
              segA.push({ text: part.value, changed: false });
              segB.push({ text: part.value, changed: false });
            }
          }
          result[rStart + k] = { ...rem, segments: segA };
          result[aStart + k] = { ...add, segments: segB };
        }
      }
      continue;
    }
    i++;
  }
  return result;
}

function buildUnifiedDiff(textA: string, textB: string): {
  lines: DiffLine[];
  similarity: number;
} {
  // Strip trailing newlines identically so "a\nb" vs "a\nb\n" doesn't yield fake 50% diffs.
  const normA = normalizeTrailingNewline(textA);
  const normB = normalizeTrailingNewline(textB);
  const changes = diffLines(normA, normB);

  const raw: DiffLine[] = [];
  let lineA = 1;
  let lineB = 1;
  let unchangedLines = 0;
  let totalLinesA = 0;
  let totalLinesB = 0;

  for (const part of changes) {
    const partLines = splitLines(part.value);
    if (part.added) {
      totalLinesB += partLines.length;
      for (const text of partLines) {
        raw.push({ type: 'added', text, lineB: lineB++ });
      }
    } else if (part.removed) {
      totalLinesA += partLines.length;
      for (const text of partLines) {
        raw.push({ type: 'removed', text, lineA: lineA++ });
      }
    } else {
      totalLinesA += partLines.length;
      totalLinesB += partLines.length;
      unchangedLines += partLines.length;
      for (const text of partLines) {
        raw.push({ type: 'context', text, lineA: lineA++, lineB: lineB++ });
      }
    }
  }

  const maxTotal = Math.max(totalLinesA, totalLinesB);
  const similarity =
    maxTotal === 0 ? 100 : Math.round((unchangedLines / maxTotal) * 100);

  const keep = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].type !== 'context') {
      const start = Math.max(0, i - UNIFIED_CONTEXT_LINES);
      const end = Math.min(raw.length - 1, i + UNIFIED_CONTEXT_LINES);
      for (let j = start; j <= end; j++) keep[j] = 1;
    }
  }

  const hasChanges = raw.some((l) => l.type !== 'context');
  if (!hasChanges) {
    return { lines: [], similarity: 100 };
  }

  const collapsed: DiffLine[] = [];
  let skipped = 0;
  for (let i = 0; i < raw.length; i++) {
    if (keep[i]) {
      if (skipped > 0) {
        collapsed.push({
          type: 'separator',
          text: `⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'} ⋯`,
        });
        skipped = 0;
      }
      collapsed.push(raw[i]);
    } else {
      skipped++;
    }
  }
  if (skipped > 0) {
    collapsed.push({
      type: 'separator',
      text: `⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'} ⋯`,
    });
  }

  return { lines: addWordHighlights(collapsed), similarity };
}

function computeBodyDiff(
  a: CapturedExchange,
  b: CapturedExchange,
  options: DiffOptions,
): BodyDiff {
  const hashMatches = Boolean(a.bodyHash && b.bodyHash && a.bodyHash === b.bodyHash);

  if (a.isBinary && b.isBinary) {
    const similarity = hashMatches ? 100 : 0;
    return {
      mode: 'binary',
      similarity,
      similarityMethod: hashMatches ? 'exact-hash' : 'empty',
      largeBodyGuarded: false,
      lineCountA: 0,
      lineCountB: 0,
      lines: [],
      jsonChanges: [],
      jsonChangesTruncated: false,
      canonicalValidJson: false,
      normalizedA: '',
      normalizedB: '',
      hashMatches,
    };
  }

  // One-sided binary: keep text side accessible instead of hiding both!
  if (a.isBinary !== b.isBinary) {
    return {
      mode: 'mixed-binary',
      similarity: 0,
      similarityMethod: 'empty',
      largeBodyGuarded: false,
      lineCountA: a.isBinary ? 0 : splitLines(a.bodyText).length,
      lineCountB: b.isBinary ? 0 : splitLines(b.bodyText).length,
      lines: [],
      jsonChanges: [],
      jsonChangesTruncated: false,
      canonicalValidJson: false,
      normalizedA: a.isBinary ? `[binary ${a.bodyBytes} B]` : a.bodyText,
      normalizedB: b.isBinary ? `[binary ${b.bodyBytes} B]` : b.bodyText,
      hashMatches: false,
    };
  }

  if (!a.bodyText && !b.bodyText) {
    return {
      mode: 'empty',
      similarity: 100,
      similarityMethod: 'empty',
      largeBodyGuarded: false,
      lineCountA: 0,
      lineCountB: 0,
      lines: [],
      jsonChanges: [],
      jsonChangesTruncated: false,
      canonicalValidJson: false,
      normalizedA: '',
      normalizedB: '',
      hashMatches: true,
    };
  }

  const rawBytesA = utf8ByteLength(a.bodyText);
  const rawBytesB = utf8ByteLength(b.bodyText);
  const rawLineCountA = splitLines(a.bodyText).length;
  const rawLineCountB = splitLines(b.bodyText).length;
  const rawTooLarge =
    !options.forceFullLineDiff &&
    (rawLineCountA > LARGE_BODY_LINE_THRESHOLD ||
      rawLineCountB > LARGE_BODY_LINE_THRESHOLD ||
      rawBytesA > LARGE_BODY_BYTE_THRESHOLD ||
      rawBytesB > LARGE_BODY_BYTE_THRESHOLD);

  // Guard BEFORE canonical JSON sorting/stringifying so giant JSON never stalls the panel.
  if (rawTooLarge) {
    return {
      mode: 'text',
      similarity: computeJaccardLineSimilarity(a.bodyText, b.bodyText),
      similarityMethod: 'jaccard-lines',
      largeBodyGuarded: true,
      lineCountA: rawLineCountA,
      lineCountB: rawLineCountB,
      lines: [],
      jsonChanges: [],
      jsonChangesTruncated: false,
      canonicalValidJson: false,
      normalizedA: a.bodyText,
      normalizedB: b.bodyText,
      hashMatches,
    };
  }

  let normalizedA = a.bodyText;
  let normalizedB = b.bodyText;
  let jsonChanges: JsonDiffEntry[] = [];
  let jsonChangesTruncated = false;
  let canonicalValidJson = false;
  let mode: BodyDiff['mode'] = 'text';

  const shouldTryJson =
    options.canonicalJson &&
    (looksLikeJson(a.contentType, a.bodyText) || looksLikeJson(b.contentType, b.bodyText));

  if (shouldTryJson) {
    const parsedA = tryParseJson(a.bodyText);
    const parsedB = tryParseJson(b.bodyText);
    if (parsedA.ok && parsedB.ok) {
      canonicalValidJson = true;
      mode = 'json';
      // Canonicalize ONCE per side instead of 4x.
      const canonA = canonicalizeJsonValue(parsedA.value, options.ignoredJsonKeys);
      const canonB = canonicalizeJsonValue(parsedB.value, options.ignoredJsonKeys);
      jsonChangesTruncated = collectJsonDiff(canonA, canonB, '$', jsonChanges);
      normalizedA = JSON.stringify(canonA, null, 2);
      normalizedB = JSON.stringify(canonB, null, 2);
    }
  }

  // Exact normalized match fast path (also handles trailing newline equality)
  if (normalizeTrailingNewline(normalizedA) === normalizeTrailingNewline(normalizedB)) {
    const lineCount = splitLines(normalizedA).length;
    return {
      mode,
      similarity: 100,
      similarityMethod: hashMatches ? 'exact-hash' : canonicalValidJson ? 'canonical-json' : 'jsdiff-lines',
      largeBodyGuarded: false,
      lineCountA: lineCount,
      lineCountB: lineCount,
      lines: [],
      jsonChanges,
      jsonChangesTruncated,
      canonicalValidJson,
      normalizedA,
      normalizedB,
      hashMatches,
    };
  }

  const lineCountA = splitLines(normalizedA).length;
  const lineCountB = splitLines(normalizedB).length;
  const normTooLarge =
    !options.forceFullLineDiff &&
    (lineCountA > LARGE_BODY_LINE_THRESHOLD ||
      lineCountB > LARGE_BODY_LINE_THRESHOLD ||
      utf8ByteLength(normalizedA) > LARGE_BODY_BYTE_THRESHOLD ||
      utf8ByteLength(normalizedB) > LARGE_BODY_BYTE_THRESHOLD);

  if (normTooLarge) {
    return {
      mode,
      similarity: computeJaccardLineSimilarity(normalizedA, normalizedB),
      similarityMethod: 'jaccard-lines',
      largeBodyGuarded: true,
      lineCountA,
      lineCountB,
      lines: [],
      jsonChanges,
      jsonChangesTruncated,
      canonicalValidJson,
      normalizedA,
      normalizedB,
      hashMatches,
    };
  }

  const unified = buildUnifiedDiff(normalizedA, normalizedB);
  return {
    mode,
    similarity: unified.similarity,
    similarityMethod: 'jsdiff-lines',
    largeBodyGuarded: false,
    lineCountA,
    lineCountB,
    lines: unified.lines,
    jsonChanges,
    jsonChangesTruncated,
    canonicalValidJson,
    normalizedA,
    normalizedB,
    hashMatches,
  };
}

export function diffExchanges(
  slotA: CapturedExchange,
  slotB: CapturedExchange,
  options: DiffOptions,
): DiffResult {
  const requestDivergence = computeRequestDivergence(slotA, slotB);
  const status = computeStatusDiff(slotA, slotB);
  const length = computeLengthDiff(slotA, slotB);
  const { headers, counts } = computeHeadersDiff(
    slotA,
    slotB,
    length.encodingDiffers,
    options,
  );
  const body = computeBodyDiff(slotA, slotB, options);
  const verdict = computeVerdict(slotA, slotB, status, length, body, requestDivergence, options);

  return {
    requestDivergence,
    status,
    length,
    headers,
    headerCounts: counts,
    body,
    verdict,
  };
}
