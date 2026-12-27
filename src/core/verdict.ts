import { normalizeUrlForRedirectCompare, tryParseJson } from './normalizer';
import type {
  BodyDiff,
  CapturedExchange,
  DiffOptions,
  LengthDiff,
  RequestDivergence,
  StatusDiff,
  VerdictResult,
} from '../shared/types';

const LOGIN_PATH_RE =
  /(^|\/)(log-?in|sign-?in|auth|sso|oauth|session\/new)(\.(html?|aspx?|php|jsp))?(\/|\?|$)/i;
const LOGIN_HOST_RE = /^(login|signin|sign-in|auth|sso|accounts)\./i;
const LOGIN_HTML_TITLE_RE =
  /<title[^>]*>[^<]*(log\s*in|sign\s*in|unauthorized|access\s*denied|session\s*expired)[^<]*<\/title>/i;
const PASSWORD_INPUT_RE = /<input[^>]+type\s*=\s*["']?password["']?/i;
const SPA_ROOT_RE = /<div[^>]+id\s*=\s*["']?(root|app|__next|nuxt)["']?[^>]*>\s*<\/div>/i;

const JSON_ERROR_KEYS = new Set([
  'error',
  'errors',
  'err',
  'ok',
  'success',
  'message',
  'msg',
  'detail',
  'details',
  'code',
  'status',
  'statusCode',
  'status_code',
  'timestamp',
  'path',
  'requestId',
  'traceId',
  'unauthenticated',
  'unauthorized',
  'loginRequired',
]);

const UNAUTH_TEXT_RE =
  /\b(unauthenticated|unauthorized|invalid\s+(token|credentials|session)|missing\s+token|not\s+logged\s+in|sign\s+in\s+required|login\s+required|please\s+log\s+in|authentication\s+required|session\s+expired|permission\s+denied|forbidden|access\s+denied|jwt\s+expired|auth_err)\b/i;

function isLoginUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl, 'https://placeholder.invalid');
    if (u.hostname !== 'placeholder.invalid' && LOGIN_HOST_RE.test(u.hostname)) {
      return true;
    }
    return LOGIN_PATH_RE.test(u.pathname);
  } catch {
    return LOGIN_PATH_RE.test(rawUrl);
  }
}

/**
 * Heuristic check for login pages, SPA fallback shells, trivial 200 acknowledgements,
 * or JSON auth errors. Prevents false "identical-success" verdicts.
 */
export function detectAuthShell(exchange: CapturedExchange): {
  isShell: boolean;
  reason?: string;
} {
  if (exchange.isBinary) return { isShell: false };
  const text = exchange.bodyText.trim();
  if (!text) return { isShell: true, reason: 'Response body is empty or whitespace-only.' };

  const mime = exchange.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime.includes('html') || text.slice(0, 256).toLowerCase().includes('<html') || text.slice(0, 64).toLowerCase().includes('<!doctype html')) {
    if (PASSWORD_INPUT_RE.test(text)) {
      return { isShell: true, reason: 'Response HTML contains a password input (likely a login page).' };
    }
    if (LOGIN_HTML_TITLE_RE.test(text)) {
      return { isShell: true, reason: 'Response HTML <title> indicates a login or unauthorized page.' };
    }
    if (text.length <= 8192 && SPA_ROOT_RE.test(text)) {
      return {
        isShell: true,
        reason: 'Response looks like an empty SPA shell (index.html fallback) rather than protected API data.',
      };
    }
  }

  // Trivial 200 payloads that carry no sensitive user data
  if (text === '{}' || text === '[]' || text === '""' || text === 'null' || /^ok$/i.test(text)) {
    return {
      isShell: true,
      reason: `Response body "${text}" is trivial and contains no protected object data.`,
    };
  }

  if (text.length <= 2048) {
    const parsed = tryParseJson(text);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      const obj = parsed.value as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (keys.length === 1 && (keys[0] === 'ok' || keys[0] === 'success' || keys[0] === 'status')) {
        return {
          isShell: true,
          reason: `Response JSON ${text} is a generic acknowledgement without resource data.`,
        };
      }
      if (keys.length > 0 && keys.length <= 8 && keys.every((k) => JSON_ERROR_KEYS.has(k))) {
        const serialized = JSON.stringify(obj);
        if (
          UNAUTH_TEXT_RE.test(serialized) ||
          obj.unauthenticated === true ||
          obj.unauthorized === true ||
          obj.loginRequired === true ||
          obj.ok === false ||
          obj.success === false
        ) {
          return {
            isShell: true,
            reason: 'Response JSON looks like an auth/error message rather than protected data.',
          };
        }
      }
    }
  }

  return { isShell: false };
}

function is2xx(status: number): boolean {
  return status >= 200 && status < 300;
}

function is3xx(status: number): boolean {
  return status >= 300 && status < 400;
}

export function computeVerdict(
  slotA: CapturedExchange,
  slotB: CapturedExchange,
  status: StatusDiff,
  length: LengthDiff,
  body: BodyDiff,
  divergence: RequestDivergence,
  options?: DiffOptions,
): VerdictResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (slotA.truncated || slotB.truncated) {
    warnings.push('One or both response bodies hit the capture cap and were truncated before diffing.');
  }
  if (slotA.contentMissing || slotB.contentMissing) {
    warnings.push('HAR entry reported bytes > 0 without response body content (re-export "with content").');
  }
  if (body.largeBodyGuarded) {
    warnings.push('Large-body guard is active; similarity uses multiset line-hash overlap.');
  }
  if (body.jsonChangesTruncated) {
    warnings.push('JSON structural diff was capped at 500 entries.');
  }
  if (options && options.ignoredJsonKeys.length > 0) {
    warnings.push(`Ignoring JSON keys: ${options.ignoredJsonKeys.join(', ')}.`);
  }
  if (divergence.urlDiffers) {
    warnings.push('Slot A and Slot B target different URLs.');
  }
  if (divergence.methodDiffers) {
    warnings.push(`Slot A (${divergence.methodA}) and Slot B (${divergence.methodB}) use different HTTP methods.`);
  }
  if (length.encodingDiffers) {
    warnings.push(
      `Content-Encoding differs (${length.encodingA ?? 'none'} vs. ${length.encodingB ?? 'none'}); byte deltas use decoded body size.`,
    );
  }

  // Errors and aborted status 0 captures
  if (slotA.error || slotA.status === 0) {
    return {
      code: 'inconclusive',
      confidence: 'low',
      headline: slotA.status === 0 && !slotA.error ? 'Baseline A aborted (status 0)' : 'Baseline A failed',
      reasons: [
        slotA.error ? `Slot A error: ${slotA.error}` : 'Slot A has HTTP status 0 (aborted, blocked, or network failure).',
        ...(slotB.error ? [`Slot B error: ${slotB.error}`] : []),
      ],
      warnings,
    };
  }
  if (slotB.error || slotB.status === 0) {
    return {
      code: 'inconclusive',
      confidence: 'low',
      headline: slotB.status === 0 && !slotB.error ? 'Comparison B aborted (status 0)' : 'Comparison B failed',
      reasons: [
        slotB.error ? `Slot B error: ${slotB.error}` : 'Slot B has HTTP status 0 (aborted, blocked, or network failure).',
      ],
      warnings,
    };
  }

  if (!is2xx(slotA.status)) {
    return {
      code: 'inconclusive',
      confidence: 'low',
      headline: `Baseline A returned ${slotA.status}`,
      reasons: [`Expected a 2xx authenticated baseline, but Slot A returned HTTP ${slotA.status}.`],
      warnings,
    };
  }

  const confirmedMatchesUrl =
    Boolean(slotA.userConfirmedAuthed) &&
    (!slotA.confirmedForUrl || slotA.confirmedForUrl === slotA.request.url);

  const fetchCookieBaseline =
    slotA.source === 'fetch' &&
    !slotA.request.hasExplicitAuthHeader &&
    !confirmedMatchesUrl;

  if (fetchCookieBaseline) {
    warnings.push(
      'Cookie auth via direct fetch is unreliable due to SameSite. Use HAR import or the DevTools bridge for an authenticated baseline.',
    );
  }

  // Detect if Slot A itself redirected (ignoring fragment/trailing slash)
  const aUrlChanged =
    slotA.redirected ||
    Boolean(
      slotA.finalUrl &&
        slotA.request.url &&
        normalizeUrlForRedirectCompare(slotA.finalUrl) !== normalizeUrlForRedirectCompare(slotA.request.url),
    );

  if (aUrlChanged) {
    const movedToLogin = isLoginUrl(slotA.finalUrl);
    return {
      code: 'inconclusive',
      confidence: 'low',
      headline: movedToLogin ? 'Baseline A redirected to login' : 'Baseline A redirected',
      reasons: [
        movedToLogin
          ? `Slot A redirected to ${slotA.finalUrl}, suggesting the baseline was unauthenticated.`
          : `Slot A redirected from ${slotA.request.url} to ${slotA.finalUrl}.`,
      ],
      warnings,
    };
  }

  // Source-aware redirect classification for Slot B
  if (slotB.source === 'fetch') {
    if (status.redirectedB) {
      const movedToLogin = isLoginUrl(slotB.finalUrl);
      reasons.push(
        movedToLogin
          ? `Fetch followed a redirect to ${slotB.finalUrl} (looks like a login route).`
          : `Fetch followed a redirect to ${slotB.finalUrl}.`,
      );
      reasons.push('Location header is not exposed by the browser Fetch API; use HAR import or DevTools to inspect exact 3xx hops.');
      return {
        code: 'redirected',
        confidence: movedToLogin ? 'high' : 'medium',
        headline: movedToLogin ? 'Redirected to login (Fetch)' : 'Redirected (Fetch)',
        reasons,
        warnings,
      };
    }
  } else if (is3xx(slotB.status)) {
    reasons.push(`Slot B returned HTTP ${slotB.status} ${slotB.statusText}`.trim() + '.');
    if (slotB.locationHeader) {
      reasons.push(`Location: ${slotB.locationHeader}`);
    }
    const movedToLogin = slotB.locationHeader ? isLoginUrl(slotB.locationHeader) : false;
    return {
      code: 'redirected',
      confidence: movedToLogin ? 'high' : 'medium',
      headline: movedToLogin ? `HTTP ${slotB.status} → Login` : `HTTP ${slotB.status} Redirect`,
      reasons,
      warnings,
    };
  }

  if (slotB.status === 401 || slotB.status === 403) {
    reasons.push(`Slot A returned ${slotA.status} and Slot B was denied with HTTP ${slotB.status}.`);
    const pasteUnverified = slotA.source === 'paste' && !slotA.request.hasExplicitAuthHeader;
    if (fetchCookieBaseline || pasteUnverified) {
      return {
        code: 'blocked',
        confidence: 'medium',
        headline: `Blocked (${slotB.status})`,
        caveat: 'Verify Slot A was actually authenticated.',
        reasons,
        warnings,
      };
    }
    return {
      code: 'blocked',
      confidence: 'high',
      headline: `Blocked (${slotB.status})`,
      reasons,
      warnings,
    };
  }

  if (slotB.status === 404) {
    reasons.push(`Slot A returned ${slotA.status} and Slot B returned HTTP 404.`);
    reasons.push('Check manually whether 404 reflects proper object scoping vs. a malformed URL.');
    return {
      code: 'not-found',
      confidence: 'medium',
      headline: 'Not Found (404)',
      reasons,
      warnings,
    };
  }

  if (is2xx(slotB.status)) {
    if (slotA.contentMissing || slotB.contentMissing) {
      return {
        code: 'inconclusive',
        confidence: 'low',
        headline: 'Missing HAR body content',
        caveat: 'Re-export HAR using "Save all as HAR with content".',
        reasons: ['Cannot compare 2xx responses reliably when body text is missing.'],
        warnings,
      };
    }

    const shellA = detectAuthShell(slotA);
    if (shellA.isShell) {
      return {
        code: 'inconclusive',
        confidence: 'low',
        headline: 'Baseline A looks like login/shell/empty',
        reasons: [shellA.reason ?? 'Slot A resembles an unauthenticated or trivial response.'],
        warnings,
      };
    }

    if (fetchCookieBaseline) {
      reasons.push(
        `Both returned 2xx with ${body.similarity}% similarity, but Slot A used direct fetch without an explicit Authorization/API-key header.`,
      );
      reasons.push('Downgraded to inconclusive to avoid false positives from two unauthenticated responses.');
      return {
        code: 'inconclusive',
        confidence: 'low',
        headline: 'Unverified baseline (cookie auth)',
        caveat: 'Import a HAR, use DevTools bridge, or confirm Slot A used valid SameSite=None auth.',
        reasons,
        warnings,
      };
    }

    const highSimilarity =
      (slotA.isBinary && slotB.isBinary && body.hashMatches) ||
      (!slotA.isBinary && !slotB.isBinary && body.similarity >= 90);

    if (highSimilarity) {
      reasons.push(
        slotA.isBinary
          ? 'Both returned 2xx binary payloads with identical SHA-256 hash.'
          : `Both returned 2xx with ${body.similarity}% normalized body similarity (${body.similarityMethod}).`,
      );
      const trustedSource =
        slotA.source === 'har' || slotA.source === 'devtools' || slotA.request.hasExplicitAuthHeader;
      return {
        code: 'identical-success',
        confidence: trustedSource ? 'high' : 'medium',
        headline: 'Identical Success (Review)',
        caveat: 'Verify Slot A was authenticated and this endpoint is not intentionally public.',
        reasons,
        warnings,
      };
    }

    reasons.push(
      `Both returned 2xx, but body similarity is ${body.similarity}% — inspect the diff for partial data exposure vs. public subset.`,
    );
    return {
      code: 'partial-exposure',
      confidence: 'medium',
      headline: 'Both 2xx (Different Body)',
      caveat: 'Manual review required: could be filtered public data or partial exposure.',
      reasons,
      warnings,
    };
  }

  return {
    code: 'inconclusive',
    confidence: 'low',
    headline: `Status ${slotA.status} → ${slotB.status}`,
    reasons: [`Slot B returned non-2xx/non-401/403/404 status HTTP ${slotB.status}.`],
    warnings,
  };
}
