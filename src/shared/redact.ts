import {
  AUTH_HEADER_PATTERNS,
  JWT_VALUE_RE,
  MAX_JSON_DEPTH,
  SENSITIVE_HEADER_PATTERNS,
  SENSITIVE_JSON_KEY_RE,
  SENSITIVE_QUERY_PARAM_RE,
} from './constants';

export function isSensitiveHeader(key: string): boolean {
  const k = key.trim().toLowerCase();
  return SENSITIVE_HEADER_PATTERNS.some((re) => re.test(k));
}

export function isAuthHeader(key: string, extraHeaderName?: string): boolean {
  const k = key.trim().toLowerCase();
  if (extraHeaderName && k === extraHeaderName.trim().toLowerCase()) return true;
  return AUTH_HEADER_PATTERNS.some((re) => re.test(k));
}

function hasNonEmptyAuthValue(key: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (key.toLowerCase() === 'authorization') {
    const schemeOnly = /^(Bearer|Basic|Digest|Token)\s*$/i.test(trimmed);
    if (schemeOnly) return false;
  }
  return true;
}

/**
 * Returns true if headers include a non-empty auth header usable by browser Fetch.
 * Cookie and proxy-authorization do NOT count (browsers drop/restrict them in Fetch).
 */
export function hasExplicitAuthHeader(
  headers: Record<string, string>,
  extraHeaderName?: string,
): boolean {
  return Object.keys(headers).some((key) => {
    const k = key.trim().toLowerCase();
    if (k === 'cookie' || k === 'proxy-authorization') return false;
    return isAuthHeader(k, extraHeaderName) && hasNonEmptyAuthValue(k, headers[key] ?? '');
  });
}

export function hasCookieHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some(
    (key) => key.trim().toLowerCase() === 'cookie' && (headers[key] ?? '').trim().length > 0,
  );
}

/** Produces a concise, redacted auth-scheme chip for UI slot cards. */
export function detectAuthScheme(headers: Record<string, string>): string {
  const lower = normalizeHeaders(headers);
  const auth = lower['authorization'];
  if (auth && hasNonEmptyAuthValue('authorization', auth)) {
    const m = /^(Bearer|Basic|Digest|Token)\s+(.+)$/i.exec(auth.trim());
    if (m) {
      const secret = m[2].trim();
      const tail = secret.length > 6 ? ` ••••${secret.slice(-4)}` : '';
      return `${m[1]}${tail}`;
    }
    return 'Auth header';
  }
  for (const [k, v] of Object.entries(lower)) {
    if (k === 'cookie' || k === 'proxy-authorization') continue;
    if (isAuthHeader(k) && hasNonEmptyAuthValue(k, v)) {
      return k;
    }
  }
  if (hasCookieHeader(lower)) {
    return 'Cookie-only';
  }
  return 'No auth header';
}

/** Redacts sensitive query parameters inside a URL or relative Location target. */
export function redactUrl(rawUrl: string): string {
  if (!rawUrl || !rawUrl.includes('?')) return rawUrl;
  try {
    const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl);
    const base = isAbsolute ? undefined : 'https://placeholder.invalid';
    const parsed = new URL(rawUrl, base);
    let changed = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
        changed = true;
      } else {
        const val = parsed.searchParams.get(key) ?? '';
        if (JWT_VALUE_RE.test(val)) {
          parsed.searchParams.set(key, '[REDACTED_JWT]');
          changed = true;
        }
      }
    }
    if (!changed) return rawUrl;
    if (isAbsolute) return parsed.toString();
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return rawUrl;
  }
}

function redactSingleCookieLine(headerKey: string, line: string): string {
  const isSetCookie = headerKey === 'set-cookie';
  if (isSetCookie) {
    // Each Set-Cookie line is: name=value; attr1; attr2=val
    // Only the FIRST segment before ';' is the cookie pair (prevents leaking after Path=/).
    const parts = line.split(';');
    const first = parts[0] ?? '';
    const eq = first.indexOf('=');
    const redactedFirst = eq === -1 ? first.trim() : `${first.slice(0, eq).trim()}=[REDACTED]`;
    const rest = parts.slice(1).map((p) => p.trim()).filter(Boolean);
    return [redactedFirst, ...rest].join('; ');
  }

  // Request Cookie header: name1=val1; name2=val2
  return line
    .split(';')
    .map((part) => {
      const eq = part.indexOf('=');
      if (eq === -1) return part.trim();
      return `${part.slice(0, eq).trim()}=[REDACTED]`;
    })
    .join('; ');
}

/**
 * Redacts a sensitive header value while preserving scheme/shape for triage.
 * Handles multi-value Set-Cookie headers separated internally by "\n".
 */
export function redactHeaderValue(key: string, value: string): string {
  const lower = key.trim().toLowerCase();
  if (!value) return value;

  if (lower === 'location') {
    return redactUrl(value);
  }

  if (!isSensitiveHeader(lower)) return value;

  const trimmed = value.trim();
  if (lower === 'cookie' || lower === 'set-cookie') {
    return trimmed
      .split('\n')
      .map((line) => redactSingleCookieLine(lower, line.trim()))
      .join('\n');
  }

  const schemeMatch = /^(Bearer|Basic|Digest|Token)\s+(.+)$/i.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1];
    const secret = schemeMatch[2].trim();
    const tail = secret.length > 8 ? `••••${secret.slice(-4)}` : '••••';
    return `${scheme} [REDACTED ${tail}]`;
  }

  const tail = trimmed.length > 8 ? `••••${trimmed.slice(-4)}` : '••••';
  return `[REDACTED ${tail}]`;
}

export function redactHeaders(
  headers: Record<string, string>,
  enabled: boolean,
): Record<string, string> {
  if (!enabled) return { ...headers };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = redactHeaderValue(k, v);
  }
  return out;
}

/** Recursively redacts sensitive keys and JWT-like strings in exported JSON values. */
export function redactJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_JSON_DEPTH) return '[MAX_DEPTH]';
  if (typeof value === 'string') {
    if (JWT_VALUE_RE.test(value.trim())) return '[REDACTED_JWT]';
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const safeVal =
        SENSITIVE_JSON_KEY_RE.test(k) && v !== null && v !== undefined && v !== ''
          ? '[REDACTED]'
          : redactJsonValue(v, depth + 1);
      Object.defineProperty(out, k, {
        value: safeVal,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

export function redactJsonPathValue(path: string, value: unknown): unknown {
  const stripped = path.replace(/\[\d+\]$/, '');
  const bracketMatch = /\["([^"]+)"\]$/.exec(stripped);
  const dotMatch = /\.?([A-Za-z0-9_-]+)$/.exec(stripped);
  const leafKey = bracketMatch?.[1] ?? dotMatch?.[1] ?? '';
  if (leafKey && SENSITIVE_JSON_KEY_RE.test(leafKey) && value !== null && value !== undefined && value !== '') {
    return '[REDACTED]';
  }
  return redactJsonValue(value);
}

/**
 * Joins duplicate HTTP headers safely.
 * Preserves multiple Set-Cookie headers separated by "\n" (RFC 9110 forbids comma-folding).
 */
export function appendHeaderValue(
  target: Record<string, string>,
  rawKey: string,
  value: string,
): void {
  const key = rawKey.trim().toLowerCase();
  if (!key || key.startsWith(':')) return;
  if (!(key in target)) {
    target[key] = value;
  } else if (key === 'set-cookie') {
    target[key] = `${target[key]}\n${value}`;
  } else if (key === 'cookie') {
    target[key] = `${target[key]}; ${value}`;
  } else {
    target[key] = `${target[key]}, ${value}`;
  }
}

export function normalizeHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    appendHeaderValue(out, k, v);
  }
  return out;
}
