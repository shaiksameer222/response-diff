import { MAX_BODY_BYTES } from '../shared/constants';
import { sha256Hex } from '../shared/hash';
import { appendHeaderValue, hasCookieHeader, hasExplicitAuthHeader } from '../shared/redact';
import type { ParsedHarEntry } from '../shared/types';
import { decodeUtf8IfText, isBinaryContentType, parsePositiveIntHeader } from './normalizer';

interface HarNameValue {
  name?: string;
  value?: string;
}

interface HarRawEntry {
  startedDateTime?: string;
  time?: number;
  request?: {
    method?: string;
    url?: string;
    httpVersion?: string;
    headers?: HarNameValue[];
    postData?: {
      text?: string;
      params?: Array<{ name?: string; value?: string }>;
    };
  };
  response?: {
    status?: number;
    statusText?: string;
    httpVersion?: string;
    redirectURL?: string;
    headers?: HarNameValue[];
    bodySize?: number;
    _transferSize?: number;
    content?: {
      size?: number;
      mimeType?: string;
      text?: string;
      encoding?: string;
    };
  };
}

function pairsToHeaders(pairs: HarNameValue[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(pairs)) return out;
  for (const item of pairs) {
    if (!item?.name) continue;
    appendHeaderValue(out, item.name, item.value ?? '');
  }
  return out;
}

function decodeBase64Strict(b64: string): Uint8Array | null {
  try {
    // Support standard and URL-safe base64
    const normalized = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const bin = atob(normalized + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function extractPostBody(
  postData: NonNullable<HarRawEntry['request']>['postData'],
): string | undefined {
  if (!postData) return undefined;
  if (typeof postData.text === 'string' && postData.text.length > 0) {
    return postData.text;
  }
  if (Array.isArray(postData.params) && postData.params.length > 0) {
    return postData.params
      .map((p) => `${encodeURIComponent(p.name ?? '')}=${encodeURIComponent(p.value ?? '')}`)
      .join('&');
  }
  return undefined;
}

export async function parseHarJson(rawJson: string): Promise<ParsedHarEntry[]> {
  let doc: unknown;
  try {
    doc = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON — could not parse HAR file.');
  }

  const entries = (doc as { log?: { entries?: HarRawEntry[] } })?.log?.entries;
  if (!Array.isArray(entries)) {
    throw new Error('Invalid HAR format: expected "log.entries" array.');
  }

  const results: ParsedHarEntry[] = [];
  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    const req = entry.request;
    const res = entry.response;
    if (!req?.url || !res) continue;

    // Validate URL softly (skip empty or javascript: entries)
    try {
      const u = new URL(req.url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'ws:' && u.protocol !== 'wss:') {
        continue;
      }
    } catch {
      continue;
    }

    const reqHeaders = pairsToHeaders(req.headers);
    const resHeaders = pairsToHeaders(res.headers);
    const contentType = resHeaders['content-type'] ?? res.content?.mimeType ?? '';
    const contentEncoding = resHeaders['content-encoding'];
    const wireContentLength = parsePositiveIntHeader(resHeaders['content-length']);
    const locationHeader = resHeaders['location'] || res.redirectURL || undefined;

    let rawBytes: Uint8Array = new Uint8Array(0);
    let hasBody = false;
    let isBinary = isBinaryContentType(contentType);
    let bodyText = '';
    const contentText = res.content?.text;
    const reportedSize = Math.max(
      res.content?.size ?? 0,
      res.bodySize ?? 0,
      0,
    );
    let contentMissing = false;

    if (typeof contentText === 'string' && contentText.length > 0) {
      hasBody = true;
      if (res.content?.encoding?.toLowerCase() === 'base64') {
        const decodedBytes = decodeBase64Strict(contentText);
        if (decodedBytes) {
          rawBytes = decodedBytes;
        } else {
          // Do not diff corrupt base64 as UTF-8 text.
          rawBytes = new TextEncoder().encode(contentText);
          isBinary = true;
        }
      } else {
        rawBytes = new TextEncoder().encode(contentText);
      }
    } else if (reportedSize > 0) {
      contentMissing = true;
    }

    let truncated = false;
    if (rawBytes.byteLength > MAX_BODY_BYTES) {
      rawBytes = rawBytes.slice(0, MAX_BODY_BYTES);
      truncated = true;
    }

    if (hasBody && !isBinary) {
      const decoded = decodeUtf8IfText(rawBytes, contentType);
      isBinary = decoded.isBinary;
      bodyText = decoded.text;
    }

    const bodyHash = await sha256Hex(rawBytes);
    const status = typeof res.status === 'number' ? res.status : 0;
    const method = (req.method ?? 'GET').toUpperCase();

    results.push({
      id: `har-${idx}-${method}-${req.url.slice(0, 60)}`,
      startedDateTime: entry.startedDateTime ?? '',
      url: req.url,
      method,
      status,
      statusText: res.statusText ?? '',
      contentType,
      bodyBytes: rawBytes.byteLength,
      hasBody,
      contentMissing,
      isBinary,
      exchange: {
        source: 'har',
        timestamp: entry.startedDateTime ? Date.parse(entry.startedDateTime) || Date.now() : Date.now(),
        request: {
          url: req.url,
          method,
          headers: reqHeaders,
          body: extractPostBody(req.postData),
          hasExplicitAuthHeader: hasExplicitAuthHeader(reqHeaders),
          hasCookieHeader: hasCookieHeader(reqHeaders),
        },
        status,
        statusText: res.statusText ?? '',
        httpVersion: res.httpVersion || req.httpVersion,
        redirected: status >= 300 && status < 400,
        finalUrl: req.url,
        locationHeader,
        durationMs: Math.max(0, Math.round(entry.time ?? 0)),
        headers: resHeaders,
        contentType,
        contentEncoding,
        wireContentLength,
        bodyText,
        bodyBytes: rawBytes.byteLength,
        bodyHash,
        isBinary,
        contentMissing,
        truncated,
      },
    });
  }

  return results;
}
