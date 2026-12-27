import { MAX_BODY_BYTES } from '../shared/constants';
import { sha256Hex } from '../shared/hash';
import { appendHeaderValue } from '../shared/redact';
import type { CapturedExchange, SlotId } from '../shared/types';
import { isBinaryContentType, looksLikeJson, parsePositiveIntHeader } from './normalizer';

export interface RawPasteInput {
  slot: SlotId;
  label: string;
  rawText: string;
  url?: string;
  method?: string;
  fallbackStatus?: number;
}

const HTTP_STATUS_LINE_RE = /^HTTP\/([\d.]+)\s+(\d{3})(?:\s+(.*))?$/i;

/**
 * Parses either a raw HTTP response ("HTTP/1.1 200 OK\nHeader: val\n\nbody"),
 * skipping intermediate 1xx/CONNECT proxy headers, or a bare JSON/text body.
 */
export async function parseRawResponse(input: RawPasteInput): Promise<CapturedExchange> {
  // Normalize CRLF and lone CR; strip leading blank lines before checking status line.
  const normalized = input.rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let cursor = normalized.replace(/^\n+/, '');

  let status = input.fallbackStatus ?? 200;
  let statusText = status === 200 ? 'OK' : '';
  let httpVersion: string | undefined;
  let headers: Record<string, string> = {};
  let bodyStr = normalized;
  let parsedAsHttp = false;

  // Loop to skip intermediate responses like "HTTP/1.1 100 Continue" or "200 Connection established".
  while (cursor.length > 0) {
    const firstLineEnd = cursor.indexOf('\n');
    const firstLine = firstLineEnd === -1 ? cursor : cursor.slice(0, firstLineEnd);
    const statusMatch = HTTP_STATUS_LINE_RE.exec(firstLine.trim());
    if (!statusMatch) break;

    const code = Number.parseInt(statusMatch[2], 10);
    const reason = (statusMatch[3] ?? '').trim();
    const rest = firstLineEnd === -1 ? '' : cursor.slice(firstLineEnd + 1);
    const firstRestLine = rest.split('\n')[0]?.trim() ?? '';
    const isImmediateNextStatus =
      (code === 100 || code === 102 || code === 103 || (code === 200 && /connection established/i.test(reason))) &&
      HTTP_STATUS_LINE_RE.test(firstRestLine);
    if (isImmediateNextStatus) {
      cursor = rest;
      continue;
    }

    const sepIdx = rest.startsWith('\n') ? 0 : rest.indexOf('\n\n');
    const headerBlock = sepIdx === -1 ? rest : rest.slice(0, sepIdx);
    const afterHeaders =
      sepIdx === -1 ? '' : rest.startsWith('\n') ? rest.slice(1) : rest.slice(sepIdx + 2);

    const isIntermediate =
      code === 100 ||
      code === 102 ||
      code === 103 ||
      (code === 200 && /connection established/i.test(reason));

    if (isIntermediate && HTTP_STATUS_LINE_RE.test(afterHeaders.replace(/^\n+/, '').split('\n')[0]?.trim() ?? '')) {
      cursor = afterHeaders.replace(/^\n+/, '');
      continue;
    }

    parsedAsHttp = true;
    httpVersion = `HTTP/${statusMatch[1]}`;
    status = code;
    statusText = reason;
    headers = {};
    for (const line of headerBlock.split('\n')) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      appendHeaderValue(headers, line.slice(0, colon), line.slice(colon + 1).trim());
    }
    bodyStr = afterHeaders;
    break;
  }

  if (!parsedAsHttp && looksLikeJson('', bodyStr)) {
    headers = { 'content-type': 'application/json' };
  } else if (parsedAsHttp && !headers['content-type'] && looksLikeJson('', bodyStr)) {
    headers['content-type'] = 'application/json';
  }

  let bytes = new TextEncoder().encode(bodyStr);
  let truncated = false;
  if (bytes.byteLength > MAX_BODY_BYTES) {
    bytes = bytes.slice(0, MAX_BODY_BYTES);
    truncated = true;
  }

  const contentType = headers['content-type'] ?? (looksLikeJson('', bodyStr) ? 'application/json' : 'text/plain');
  // Preserve pasted text even if the user pasted a raw HTTP response declaring a binary Content-Type.
  const isBinary = !parsedAsHttp && isBinaryContentType(contentType);
  const bodyHash = await sha256Hex(bytes);
  const url = input.url?.trim() || 'pasted://manual';
  const method = (input.method ?? 'GET').toUpperCase();

  return {
    slot: input.slot,
    label: input.label,
    source: 'paste',
    timestamp: Date.now(),
    request: {
      url,
      method,
      headers: {},
      hasExplicitAuthHeader: false,
    },
    status,
    statusText,
    httpVersion,
    redirected: status >= 300 && status < 400,
    finalUrl: url,
    locationHeader: headers['location'],
    durationMs: 0,
    headers,
    contentType,
    contentEncoding: headers['content-encoding'],
    wireContentLength: parsePositiveIntHeader(headers['content-length']),
    bodyText: isBinary ? '' : new TextDecoder().decode(bytes),
    bodyBytes: bytes.byteLength,
    bodyHash,
    isBinary,
    truncated,
  };
}
