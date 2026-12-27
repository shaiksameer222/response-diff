import { appendHeaderValue, hasCookieHeader, hasExplicitAuthHeader } from '../shared/redact';
import type { RequestSpec } from '../shared/types';
import { looksLikeJson } from './normalizer';

export interface CurlParseResult {
  request: RequestSpec;
  warnings: string[];
}

/** Value-taking cURL flags whose arguments must NOT be mistaken for the target URL. */
const VALUE_FLAGS = new Set([
  '-o', '--output',
  '-m', '--max-time',
  '-A', '--user-agent',
  '-e', '--referer',
  '-x', '--proxy',
  '-U', '--proxy-user',
  '-w', '--write-out',
  '-F', '--form',
  '-c', '--cookie-jar',
  '-D', '--dump-header',
  '-T', '--upload-file',
  '-E', '--cert',
  '--connect-timeout',
  '--resolve',
  '--connect-to',
  '--cacert',
  '--capath',
  '--interface',
  '--retry',
  '--retry-delay',
  '--max-redirs',
  '--output-dir',
  '--oauth2-bearer',
  '--proto',
  '--rate',
]);

function normalizeLineContinuations(input: string): string {
  // Bash/POSIX backslash continuations
  let out = input.replace(/\\\r?\n/g, ' ');
  // Windows cmd.exe caret continuations and escaped quotes/carets
  out = out.replace(/\^\r?\n/g, ' ');
  // PowerShell backtick continuations
  out = out.replace(/`\r?\n/g, ' ');
  return out.trim();
}

function unescapeCmdCaret(str: string): string {
  return str.replace(/\^(.)/g, '$1');
}

function decodeAnsiCEscape(source: string, start: number): { char: string; nextIdx: number } {
  const esc = source[start];
  if (esc === 'n') return { char: '\n', nextIdx: start + 1 };
  if (esc === 'r') return { char: '\r', nextIdx: start + 1 };
  if (esc === 't') return { char: '\t', nextIdx: start + 1 };
  if (esc === 'b') return { char: '\b', nextIdx: start + 1 };
  if (esc === 'f') return { char: '\f', nextIdx: start + 1 };
  if (esc === 'v') return { char: '\v', nextIdx: start + 1 };
  if (esc === 'x') {
    const hex = source.slice(start + 1, start + 3);
    if (/^[0-9a-fA-F]{1,2}$/.test(hex)) {
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), nextIdx: start + 1 + hex.length };
    }
  }
  if (esc === 'u') {
    const hex = source.slice(start + 1, start + 5);
    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
      return { char: String.fromCodePoint(Number.parseInt(hex, 16)), nextIdx: start + 5 };
    }
  }
  if (esc === 'U') {
    const hex = source.slice(start + 1, start + 9);
    if (/^[0-9a-fA-F]{8}$/.test(hex)) {
      return { char: String.fromCodePoint(Number.parseInt(hex, 16)), nextIdx: start + 9 };
    }
  }
  if (/^[0-7]$/.test(esc)) {
    const oct = source.slice(start, start + 3).match(/^[0-7]{1,3}/)?.[0] ?? esc;
    return { char: String.fromCharCode(Number.parseInt(oct, 8)), nextIdx: start + oct.length };
  }
  return { char: esc, nextIdx: start + 1 };
}

function tokenizeShell(input: string): string[] {
  const isCmd = /\^["&%!]/.test(input) || /\^\r?\n/.test(input) || /^curl\.exe\b/i.test(input.trim());
  const joined = normalizeLineContinuations(input);
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let i = 0;

  while (i < joined.length) {
    const ch = joined[i];

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      i++;
      continue;
    }

    inToken = true;

    // ANSI-C quoting: $'...'
    if (ch === '$' && joined[i + 1] === "'") {
      i += 2;
      while (i < joined.length && joined[i] !== "'") {
        if (joined[i] === '\\' && i + 1 < joined.length) {
          const decoded = decodeAnsiCEscape(joined, i + 1);
          current += decoded.char;
          i = decoded.nextIdx;
        } else {
          current += joined[i++];
        }
      }
      i++;
      continue;
    }

    // Single quotes (literal)
    if (ch === "'") {
      i++;
      while (i < joined.length && joined[i] !== "'") {
        current += joined[i++];
      }
      i++;
      continue;
    }

    // Double quotes
    if (ch === '"') {
      i++;
      while (i < joined.length && joined[i] !== '"') {
        if (isCmd && joined[i] === '^' && i + 1 < joined.length) {
          if (joined[i + 1] === '\\' && joined[i + 2] === '"') {
            current += '"';
            i += 3;
          } else {
            current += joined[i + 1];
            i += 2;
          }
          continue;
        }
        if (joined[i] === '\\' && i + 1 < joined.length) {
          const next = joined[i + 1];
          if (next === '"' || next === '\\' || next === '$' || next === '`') {
            current += next;
          } else {
            current += `\\${next}`;
          }
          i += 2;
        } else {
          current += joined[i++];
        }
      }
      i++;
      continue;
    }

    // Unquoted cmd caret escape
    if (isCmd && ch === '^' && i + 1 < joined.length) {
      current += joined[i + 1];
      i += 2;
      continue;
    }

    // Unquoted POSIX escape
    if (ch === '\\' && i + 1 < joined.length) {
      current += joined[i + 1];
      i += 2;
      continue;
    }

    current += ch;
    i++;
  }

  if (inToken) tokens.push(current);
  return isCmd ? tokens.map((t) => (t.startsWith('^') ? unescapeCmdCaret(t) : t)) : tokens;
}

function encodeBasicAuth(userPass: string): string {
  const bytes = new TextEncoder().encode(userPass);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `Basic ${btoa(bin)}`;
}

/** Splits "--flag=value" or attached short flags like "-XPOST", "-Hfoo", "-dbody". */
function expandAttachedFlag(token: string): { flag: string; inlineValue?: string } {
  if (token.startsWith('--')) {
    const eq = token.indexOf('=');
    if (eq > 2) {
      return { flag: token.slice(0, eq), inlineValue: token.slice(eq + 1) };
    }
    return { flag: token };
  }
  const shortWithValue = /^(-[XHdbu])(.+)$/s.exec(token);
  if (shortWithValue) {
    return { flag: shortWithValue[1], inlineValue: shortWithValue[2] };
  }
  return { flag: token };
}

/**
 * Parses a pasted cURL command (bash, Chrome/Firefox Copy as cURL, Windows cmd.exe)
 * into a RequestSpec suitable for Bearer/API-key fetch replay.
 */
export function parseCurlCommand(input: string): CurlParseResult {
  const tokens = tokenizeShell(input);
  if (tokens.length === 0) {
    throw new Error('Empty cURL command.');
  }

  let idx = 0;
  const cmdName = tokens[0].toLowerCase();
  if (cmdName === 'curl' || cmdName === 'curl.exe') idx = 1;

  let url = '';
  let method = '';
  let forceGet = false;
  let usedJsonFlag = false;
  const headers: Record<string, string> = {};
  const dataParts: string[] = [];
  const warnings: string[] = [];

  for (; idx < tokens.length; idx++) {
    const raw = tokens[idx];
    const { flag, inlineValue } = expandAttachedFlag(raw);
    const takeValue = () => inlineValue ?? tokens[++idx] ?? '';

    if (flag === '-X' || flag === '--request') {
      method = takeValue().toUpperCase();
    } else if (flag === '-I' || flag === '--head') {
      method = 'HEAD';
    } else if (flag === '-H' || flag === '--header') {
      const line = takeValue();
      const colon = line.indexOf(':');
      if (colon > 0) {
        appendHeaderValue(headers, line.slice(0, colon), line.slice(colon + 1).trim());
      }
    } else if (flag === '-b' || flag === '--cookie') {
      const val = takeValue();
      if (val) {
        if (!val.includes('=') && /\.(txt|cookies?)$/i.test(val)) {
          warnings.push(`Cookie jar file "${val}" cannot be read by the browser extension.`);
        } else {
          appendHeaderValue(headers, 'cookie', val);
        }
      }
    } else if (flag === '-u' || flag === '--user') {
      const val = takeValue();
      if (val) {
        headers['authorization'] = encodeBasicAuth(val);
      }
    } else if (flag === '--json') {
      usedJsonFlag = true;
      const val = takeValue();
      if (val.startsWith('@')) {
        warnings.push(`Data file "${val}" cannot be read by the browser extension.`);
      }
      dataParts.push(val);
      if (!headers['content-type']) headers['content-type'] = 'application/json';
      if (!headers['accept']) headers['accept'] = 'application/json';
    } else if (
      flag === '-d' ||
      flag === '--data' ||
      flag === '--data-raw' ||
      flag === '--data-binary' ||
      flag === '--data-urlencode'
    ) {
      const val = takeValue();
      if (flag !== '--data-raw' && val.startsWith('@')) {
        warnings.push(`Data file "${val}" cannot be read by the browser extension.`);
      }
      dataParts.push(val);
    } else if (flag === '-G' || flag === '--get') {
      forceGet = true;
    } else if (flag === '--url') {
      url = takeValue();
    } else if (flag === '-F' || flag === '--form') {
      takeValue();
      warnings.push('Multipart form (-F) flags are not automatically reconstructed for fetch replay.');
    } else if (VALUE_FLAGS.has(flag)) {
      // Consume value so it is never mistaken for the target URL!
      if (inlineValue === undefined) idx++;
    } else if (
      flag === '--compressed' ||
      flag === '-s' ||
      flag === '--silent' ||
      flag === '-i' ||
      flag === '--include' ||
      flag === '-L' ||
      flag === '--location' ||
      flag === '-k' ||
      flag === '--insecure' ||
      flag === '-v' ||
      flag === '--verbose' ||
      flag === '--http1.1' ||
      flag === '--http2'
    ) {
      // Accepted no-op flags
    } else if (/^https?:\/\//i.test(raw)) {
      if (!url) url = raw;
    } else if (!raw.startsWith('-') && !url) {
      // Only treat bare host/path as URL if it looks like a hostname (avoid random words)
      if (raw.includes('.') || raw.startsWith('localhost')) {
        url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      }
    }
  }

  if (!url) {
    throw new Error('Could not find a valid http(s) URL in the cURL command.');
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
    }
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : 'Invalid URL in cURL command.');
  }

  let body: string | undefined;
  if (dataParts.length > 0) {
    const isSingleJson = dataParts.length === 1 && (usedJsonFlag || looksLikeJson('', dataParts[0]));
    const combined = isSingleJson ? dataParts[0] : dataParts.join('&');
    if (forceGet) {
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}${combined}`;
    } else {
      body = combined;
      if (!method) method = 'POST';
      if (!headers['content-type'] && !isSingleJson) {
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
    }
  }

  if (!method) method = 'GET';

  const explicitAuth = hasExplicitAuthHeader(headers);
  const hasCookie = hasCookieHeader(headers);

  if (hasCookie && !explicitAuth) {
    warnings.push(
      'cURL contains a Cookie header. Browser Fetch cannot inject Cookie headers — use HAR import or the DevTools bridge for cookie-authenticated sessions.',
    );
  }
  warnings.push(
    'cURL provides only the request spec (no response). Use Fetch replay for Bearer/API-key endpoints.',
  );

  return {
    request: {
      url,
      method,
      headers,
      body,
      hasExplicitAuthHeader: explicitAuth,
      hasCookieHeader: hasCookie,
    },
    warnings,
  };
}
