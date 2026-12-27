import {
  BINARY_MIME_EXACT,
  BINARY_MIME_PREFIXES,
  MAX_JSON_DEPTH,
  TEXT_OVERRIDE_MIMES,
} from '../shared/constants';

export function stripFragment(url: string): string {
  const hashIdx = url.indexOf('#');
  return hashIdx === -1 ? url : url.slice(0, hashIdx);
}

/**
 * Normalizes a URL for redirect comparison by ignoring fragment and trivial
 * trailing-slash / default-port differences.
 */
export function normalizeUrlForRedirectCompare(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(stripFragment(rawUrl));
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return stripFragment(rawUrl).replace(/\/$/, '');
  }
}

export function isBinaryContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return false;
  if (TEXT_OVERRIDE_MIMES.has(mime)) return false;
  if (BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return true;
  if (BINARY_MIME_EXACT.has(mime)) return true;
  return false;
}

export function decodeUtf8IfText(
  bytes: Uint8Array,
  contentType: string,
): { isBinary: boolean; text: string } {
  if (isBinaryContentType(contentType)) {
    return { isBinary: true, text: '' };
  }
  if (bytes.byteLength === 0) {
    return { isBinary: false, text: '' };
  }
  const scanLimit = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < scanLimit; i++) {
    if (bytes[i] === 0) {
      return { isBinary: true, text: '' };
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { isBinary: false, text: decoder.decode(bytes) };
  } catch {
    return { isBinary: true, text: '' };
  }
}

/** Strips common anti-XSSI prefixes (Google/Angular style) before JSON parsing. */
export function stripXssiPrefix(text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith(")]}'\n") || trimmed.startsWith(")]}'\r\n")) {
    const nl = trimmed.indexOf('\n');
    return nl === -1 ? '' : trimmed.slice(nl + 1);
  }
  if (trimmed.startsWith(")]}',")) {
    return trimmed.slice(5);
  }
  if (trimmed.startsWith('while(1);')) {
    return trimmed.slice(9);
  }
  if (trimmed.startsWith('for(;;);')) {
    return trimmed.slice(8);
  }
  return text;
}

export function looksLikeJson(contentType: string, text: string): boolean {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'application/json' || mime.endsWith('+json')) return true;
  const trimmed = stripXssiPrefix(text).trim();
  return (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  );
}

export function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const cleaned = stripXssiPrefix(text).trim();
  if (!cleaned) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(cleaned) };
  } catch {
    return { ok: false };
  }
}

function parseIgnoredRules(ignoredKeys: string[]): {
  globalKeys: Set<string>;
  paths: Set<string>;
} {
  const globalKeys = new Set<string>();
  const paths = new Set<string>();
  for (const raw of ignoredKeys) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('$.') || trimmed.includes('.')) {
      paths.add(trimmed.startsWith('$') ? trimmed : `$.${trimmed}`);
    } else {
      globalKeys.add(trimmed);
    }
  }
  return { globalKeys, paths };
}

function normalizeJsonValue(
  value: unknown,
  globalKeys: Set<string>,
  paths: Set<string>,
  currentPath: string,
  depth: number,
): unknown {
  if (depth > MAX_JSON_DEPTH) return value;
  if (Array.isArray(value)) {
    return value.map((item, i) =>
      normalizeJsonValue(item, globalKeys, paths, `${currentPath}[${i}]`, depth + 1),
    );
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key]) => {
        if (globalKeys.has(key)) return false;
        const childPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
          ? `${currentPath}.${key}`
          : `${currentPath}[${JSON.stringify(key)}]`;
        if (paths.has(childPath)) return false;
        return true;
      })
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      const childPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
        ? `${currentPath}.${k}`
        : `${currentPath}[${JSON.stringify(k)}]`;
      const normalized = normalizeJsonValue(v, globalKeys, paths, childPath, depth + 1);
      // Use defineProperty so "__proto__" stays an own data property.
      Object.defineProperty(sorted, k, {
        value: normalized,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return sorted;
  }
  return value;
}

export function canonicalizeJsonValue(value: unknown, ignoredKeys: string[]): unknown {
  const { globalKeys, paths } = parseIgnoredRules(ignoredKeys);
  return normalizeJsonValue(value, globalKeys, paths, '$', 0);
}

export function formatCanonicalJson(value: unknown, ignoredKeys: string[]): string {
  return JSON.stringify(canonicalizeJsonValue(value, ignoredKeys), null, 2);
}

export function parsePositiveIntHeader(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const num = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(num) && num >= 0 ? num : undefined;
}
