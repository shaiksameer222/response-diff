import type { DiffOptions } from './types';

/** Max decoded bytes read per response before canceling the stream (2 MB). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Default request/idle-read timeout for direct Fetch replay (30s). */
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

/** Thresholds above which Myers line diff is guarded behind a Jaccard pre-pass. */
export const LARGE_BODY_LINE_THRESHOLD = 5000;
export const LARGE_BODY_BYTE_THRESHOLD = 256 * 1024;

/** Max JSON structural diff entries and recursion depth. */
export const MAX_JSON_DIFF_ENTRIES = 500;
export const MAX_JSON_DEPTH = 64;

/** Max unified diff lines included in Markdown/JSON exports. */
export const MAX_EXPORT_DIFF_LINES = 500;

/** Max preview size (UTF-8 bytes) stored per side inside history ring-buffer entries. */
export const HISTORY_PREVIEW_BYTES = 8 * 1024;
export const HISTORY_MAX_ENTRIES = 15;

export const DEFAULT_IGNORED_HEADERS: readonly string[] = [
  'date',
  'etag',
  'last-modified',
  'x-request-id',
  'x-correlation-id',
  'x-trace-id',
  'x-amzn-requestid',
  'x-amz-cf-id',
  'x-amz-cf-pop',
  'cf-ray',
  'cf-cache-status',
  'age',
  'server-timing',
  'x-cache',
  'x-served-by',
  'x-timer',
  'via',
  'alt-svc',
  'nel',
  'report-to',
];

export const ENCODING_HEADERS: readonly string[] = [
  'content-length',
  'content-encoding',
];

export const SECURITY_RELEVANT_HEADERS: readonly string[] = [
  'cache-control',
  'vary',
  'www-authenticate',
  'set-cookie',
  'location',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'x-frame-options',
  'content-security-policy',
  'strict-transport-security',
];

export const SENSITIVE_HEADER_PATTERNS: readonly RegExp[] = [
  /^authorization$/i,
  /^proxy-authorization$/i,
  /^cookie$/i,
  /^set-cookie$/i,
  /^x-api-key$/i,
  /^apikey$/i,
  /^x-auth-token$/i,
  /^x-access-token$/i,
  /^x-csrf-token$/i,
  /^x-xsrf-token$/i,
  /^x-jwt$/i,
  /^x-user-token$/i,
  /^auth-token$/i,
  /token/i,
  /secret/i,
  /api[-_]?key/i,
  /session/i,
];

/** Headers stripped when building an Unauth Slot B fetch request. */
export const AUTH_HEADER_PATTERNS: readonly RegExp[] = [
  /^authorization$/i,
  /^proxy-authorization$/i,
  /^cookie$/i,
  /^x-api-key$/i,
  /^apikey$/i,
  /^x-auth-token$/i,
  /^x-access-token$/i,
  /^x-session-token$/i,
  /^x-csrf-token$/i,
  /^x-xsrf-token$/i,
  /^x-jwt$/i,
  /^x-user-token$/i,
  /^auth-token$/i,
];

export const SENSITIVE_QUERY_PARAM_RE =
  /^(token|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|apikey|key|code|sig|signature|password|passwd|secret|auth|session|sessionid|sid|jwt|sas|x-amz-signature|x-amz-security-token|x-amz-credential|client[-_]?secret)$/i;

export const SENSITIVE_JSON_KEY_RE =
  /^(password|passwd|secret|client[-_]?secret|private[-_]?key|api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|authorization|cookie|set[-_]?cookie|session[-_]?token|session[-_]?id|credential|credentials|token|jwt)$/i;

export const JWT_VALUE_RE =
  /^eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;

export const NON_IDEMPOTENT_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const BINARY_MIME_PREFIXES: readonly string[] = [
  'image/',
  'audio/',
  'video/',
  'font/',
];

/** Image/media MIME types that are actually human-readable text/XML. */
export const TEXT_OVERRIDE_MIMES = new Set([
  'image/svg+xml',
]);

export const BINARY_MIME_EXACT = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/zip',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
  'application/x-rar-compressed',
  'application/x-7z-compressed',
  'application/wasm',
  'application/protobuf',
  'application/x-protobuf',
  'application/grpc',
  'application/msgpack',
  'application/cbor',
]);

export const DEFAULT_DIFF_OPTIONS: DiffOptions = {
  ignoreNoisyHeaders: true,
  hideEncodingDiffs: false,
  canonicalJson: true,
  ignoredJsonKeys: [],
};

export const UNIFIED_CONTEXT_LINES = 3;
