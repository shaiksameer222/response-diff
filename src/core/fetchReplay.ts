import { getBrowserApi, logDiagnostic } from '../shared/browserApi';
import { DEFAULT_FETCH_TIMEOUT_MS, MAX_BODY_BYTES } from '../shared/constants';
import { sha256Hex } from '../shared/hash';
import {
  appendHeaderValue,
  hasCookieHeader,
  hasExplicitAuthHeader,
  isAuthHeader,
  normalizeHeaders,
} from '../shared/redact';
import type { CapturedExchange, FetchErrorKind, RequestSpec, SlotId } from '../shared/types';
import { decodeUtf8IfText, looksLikeJson, parsePositiveIntHeader } from './normalizer';

export interface ReplayOptions {
  slot: SlotId;
  label: string;
  request: RequestSpec;
  credentials: RequestCredentials;
  stripAuthHeaders?: boolean;
  customAuthHeader?: { name: string; value: string };
  maxBodyBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** Headers that the browser Fetch API forbids setting manually. */
const FORBIDDEN_FETCH_HEADERS = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);

export function filterFetchHeaders(headers: Record<string, string>): {
  sendHeaders: Record<string, string>;
  dropped: string[];
} {
  const sendHeaders: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(normalizeHeaders(headers))) {
    if (FORBIDDEN_FETCH_HEADERS.has(k) || k.startsWith('proxy-') || k.startsWith('sec-')) {
      dropped.push(k);
      continue;
    }
    sendHeaders[k] = v;
  }
  return { sendHeaders, dropped };
}

/** Builds a WebExtension match pattern without ports (required by Firefox/Gecko). */
export function buildOriginMatchPattern(urlString: string): {
  ok: true;
  pattern: string;
} | {
  ok: false;
  error: string;
} {
  let url: URL;
  try {
    url = new URL(urlString.trim());
  } catch {
    return { ok: false, error: 'Invalid URL — include http:// or https://.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported URL scheme "${url.protocol}". Only http:// and https:// URLs can be replayed.`,
    };
  }
  if (!url.hostname) {
    return { ok: false, error: 'URL is missing a hostname.' };
  }
  // WHATWG URL.hostname already brackets IPv6 literals (e.g. "[::1]"); avoid double-bracketing.
  const host = url.hostname.includes(':') && !url.hostname.startsWith('[') ? `[${url.hostname}]` : url.hostname;
  return { ok: true, pattern: `${url.protocol}//${host}/*` };
}

/**
 * Requests origin host permission directly inside the user-gesture handler.
 * IMPORTANT: Never await permissions.contains() before permissions.request() —
 * doing so expires the user-gesture token in Firefox/Gecko!
 */
export async function requestOriginPermissionDirect(urlString: string): Promise<{
  granted: boolean;
  error?: string;
}> {
  const built = buildOriginMatchPattern(urlString);
  if (!built.ok) {
    return { granted: false, error: built.error };
  }
  const api = getBrowserApi();
  if (!api?.permissions?.request) {
    return { granted: true };
  }
  try {
    const granted = await api.permissions.request({ origins: [built.pattern] });
    if (!granted) {
      logDiagnostic('warn', 'permissions', `User denied host permission for ${built.pattern}`);
      return {
        granted: false,
        error: `Host permission denied for ${built.pattern}. Grant permission or use HAR import.`,
      };
    }
    return { granted: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logDiagnostic('error', 'permissions', `permissions.request failed for ${built.pattern}: ${msg}`);
    return {
      granted: false,
      error: `Could not request permission for ${built.pattern}: ${msg}`,
    };
  }
}

export function prepareReplayRequest(
  base: RequestSpec,
  stripAuthHeaders?: boolean,
  customAuthHeader?: { name: string; value: string },
): RequestSpec {
  const headers = normalizeHeaders(base.headers);
  const method = (base.method.trim() || 'GET').toUpperCase();
  const customName = customAuthHeader?.name.trim().toLowerCase();
  const customVal = customAuthHeader?.value.trim();

  if (stripAuthHeaders) {
    for (const k of Object.keys(headers)) {
      if (isAuthHeader(k)) delete headers[k];
    }
  }
  if (customName && customVal) {
    for (const k of Object.keys(headers)) {
      if (isAuthHeader(k, customName)) delete headers[k];
    }
    headers[customName] = customVal;
  }

  // Strip stale Content-Type on GET/HEAD; infer JSON Content-Type for bodyful JSON requests.
  const hasBody = !['GET', 'HEAD'].includes(method) && base.body !== undefined && base.body.length > 0;
  if (!hasBody && (method === 'GET' || method === 'HEAD')) {
    delete headers['content-type'];
  } else if (hasBody && !headers['content-type']) {
    if (looksLikeJson('', base.body ?? '')) {
      headers['content-type'] = 'application/json';
    }
  }

  const { sendHeaders, dropped } = filterFetchHeaders(headers);

  return {
    ...base,
    url: base.url.trim(),
    method,
    headers,
    body: hasBody ? base.body : undefined,
    hasExplicitAuthHeader: hasExplicitAuthHeader(sendHeaders, customName),
    hasCookieHeader: hasCookieHeader(headers),
    sentHeaders: sendHeaders,
    droppedForbiddenHeaders: dropped,
  };
}

function classifyFetchError(
  err: unknown,
  timedOut: boolean,
  userAborted: boolean,
): { kind: FetchErrorKind; message: string } {
  if (timedOut) {
    return {
      kind: 'timeout',
      message: 'Request timed out. The server did not respond in time.',
    };
  }
  if (userAborted) {
    return {
      kind: 'aborted',
      message: 'Request canceled.',
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return {
      kind: 'cors-or-network',
      message: `${msg} (Check host permission, CORS headers, DNS, TLS certificate, or server availability.)`,
    };
  }
  if (/mixed content/i.test(msg)) {
    return { kind: 'mixed-content', message: msg };
  }
  if (/invalid url/i.test(msg)) {
    return { kind: 'invalid-url', message: msg };
  }
  return { kind: 'unknown', message: msg || 'Network error during fetch replay.' };
}

/**
 * Reads a Fetch response stream incrementally up to maxBytes and cancels
 * immediately so huge endpoints don't waste memory or transfer.
 */
async function readResponseWithCap(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    const arr = new Uint8Array(ab);
    if (arr.byteLength > maxBytes) {
      return { bytes: arr.slice(0, maxBytes), truncated: true };
    }
    return { bytes: arr, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: combined, truncated };
}

export async function executeFetchReplay(opts: ReplayOptions): Promise<CapturedExchange> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBodyBytes ?? MAX_BODY_BYTES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const preparedReq = prepareReplayRequest(
    opts.request,
    opts.stripAuthHeaders,
    opts.customAuthHeader,
  );
  const start = performance.now();

  const controller = new AbortController();
  let timedOut = false;
  let userAborted = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => {
    userAborted = true;
    controller.abort();
  };
  opts.signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    // Reject non-http(s) URLs early before calling fetch.
    const parsedUrl = new URL(preparedReq.url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new TypeError(`Invalid URL scheme: ${parsedUrl.protocol}`);
    }

    const response = await fetchFn(preparedReq.url, {
      method: preparedReq.method,
      headers: preparedReq.sentHeaders ?? {},
      body: preparedReq.body,
      credentials: opts.credentials,
      // Prevent HTTP cache contamination between Slot A and Slot B.
      cache: 'no-store',
      redirect: 'follow',
      signal: controller.signal,
    });

    const resHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      appendHeaderValue(resHeaders, key, value);
    });

    const contentType = resHeaders['content-type'] ?? '';
    const contentEncoding = resHeaders['content-encoding'];
    const wireContentLength = parsePositiveIntHeader(resHeaders['content-length']);

    const { bytes, truncated } = await readResponseWithCap(response, maxBytes, controller.signal);
    const bodyHash = await sha256Hex(bytes);
    const { isBinary, text } = decodeUtf8IfText(bytes, contentType);
    const durationMs = Math.max(1, Math.round(performance.now() - start));

    return {
      slot: opts.slot,
      label: opts.label,
      source: 'fetch',
      timestamp: Date.now(),
      request: preparedReq,
      status: response.status,
      statusText: response.statusText,
      redirected: response.redirected,
      finalUrl: response.url || preparedReq.url,
      locationHeader: undefined,
      durationMs,
      headers: resHeaders,
      contentType,
      contentEncoding,
      wireContentLength,
      bodyText: text,
      bodyBytes: bytes.byteLength,
      bodyHash,
      isBinary,
      truncated,
    };
  } catch (err) {
    const durationMs = Math.max(1, Math.round(performance.now() - start));
    const classified = classifyFetchError(err, timedOut, userAborted);
    logDiagnostic('error', `fetch:${opts.slot}`, `${preparedReq.method} ${preparedReq.url} -> ${classified.message}`);
    return {
      slot: opts.slot,
      label: opts.label,
      source: 'fetch',
      timestamp: Date.now(),
      request: preparedReq,
      status: 0,
      statusText: '',
      redirected: false,
      finalUrl: preparedReq.url,
      durationMs,
      headers: {},
      contentType: '',
      bodyText: '',
      bodyBytes: 0,
      bodyHash: '',
      isBinary: false,
      truncated: false,
      error: classified.message,
      errorKind: classified.kind,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}
