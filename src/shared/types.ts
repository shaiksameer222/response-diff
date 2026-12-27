export type CaptureSource = 'har' | 'fetch' | 'devtools' | 'paste';
export type SlotId = 'A' | 'B';
export type SlotBMode = 'unauth' | 'custom-header' | 'manual';

export type FetchErrorKind =
  | 'missing-permission'
  | 'cors-or-network'
  | 'timeout'
  | 'aborted'
  | 'invalid-url'
  | 'mixed-content'
  | 'unknown';

export interface RequestSpec {
  url: string;
  method: string;
  headers: Record<string, string>; // lowercased keys
  body?: string;
  hasExplicitAuthHeader: boolean;
  /** True when user pasted a Cookie header or cURL -b flag (unusable in Fetch). */
  hasCookieHeader?: boolean;
  /** Actual headers sent on the wire (for fetch replay transparency). */
  sentHeaders?: Record<string, string>;
  /** Forbidden/unsupported headers silently stripped before fetch(). */
  droppedForbiddenHeaders?: string[];
}

export interface CapturedExchange {
  slot: SlotId;
  label: string;
  source: CaptureSource;
  timestamp: number;
  request: RequestSpec;
  status: number;
  statusText: string;
  httpVersion?: string;
  redirected: boolean;
  finalUrl: string;
  /** Actual Location header from 3xx entry (populated for har/devtools/paste, NOT promised for fetch). */
  locationHeader?: string;
  durationMs: number;
  /** lowercased keys; multi-value set-cookie joined internally with "\n". */
  headers: Record<string, string>;
  contentType: string;
  contentEncoding?: string;
  wireContentLength?: number;
  bodyText: string;
  bodyBytes: number;
  bodyHash: string; // SHA-256 hex of bytes read (up to cap)
  isBinary: boolean;
  /** True when HAR entry reported >0 bytes but omitted response.content.text. */
  contentMissing?: boolean;
  truncated: boolean;
  /** True if user manually confirmed Slot A was authenticated (scoped to confirmedForUrl). */
  userConfirmedAuthed?: boolean;
  confirmedForUrl?: string;
  error?: string;
  errorKind?: FetchErrorKind;
}

export type HeaderChangeKind =
  | 'added'
  | 'removed'
  | 'changed'
  | 'encoding-related'
  | 'ignored'
  | 'unchanged';

export interface HeaderDiffEntry {
  key: string;
  kind: HeaderChangeKind;
  valueA?: string;
  valueB?: string;
  isSecurityRelevant: boolean;
  isSensitive: boolean;
}

export type JsonChangeKind = 'added' | 'removed' | 'changed';

export interface JsonDiffEntry {
  path: string;
  kind: JsonChangeKind;
  valueA?: unknown;
  valueB?: unknown;
}

export interface DiffLine {
  type: 'context' | 'added' | 'removed' | 'separator';
  text: string;
  lineA?: number;
  lineB?: number;
  segments?: Array<{ text: string; changed: boolean }>;
}

export type VerdictCode =
  | 'identical-success'
  | 'partial-exposure'
  | 'redirected'
  | 'blocked'
  | 'not-found'
  | 'inconclusive';

export type Confidence = 'high' | 'medium' | 'low';

export interface VerdictResult {
  code: VerdictCode;
  confidence: Confidence;
  headline: string;
  caveat?: string;
  reasons: string[];
  warnings: string[];
}

export interface DiffOptions {
  ignoreNoisyHeaders: boolean;
  hideEncodingDiffs: boolean;
  canonicalJson: boolean;
  ignoredJsonKeys: string[];
  forceFullLineDiff?: boolean;
}

export interface RequestDivergence {
  urlDiffers: boolean;
  methodDiffers: boolean;
  urlA?: string;
  urlB?: string;
  methodA?: string;
  methodB?: string;
}

export interface StatusDiff {
  statusA: number;
  statusB: number;
  statusTextA: string;
  statusTextB: string;
  changed: boolean;
  redirectedA: boolean;
  redirectedB: boolean;
  finalUrlA: string;
  finalUrlB: string;
  locationB?: string;
  redirectSource: 'http-3xx' | 'fetch-heuristic' | 'none';
}

export interface LengthDiff {
  bytesA: number;
  bytesB: number;
  deltaBytes: number;
  deltaPercent: number | null;
  wireBytesA?: number;
  wireBytesB?: number;
  encodingA?: string;
  encodingB?: string;
  encodingDiffers: boolean;
}

export interface BodyDiff {
  mode: 'json' | 'text' | 'binary' | 'empty' | 'mixed-binary';
  similarity: number; // 0..100
  similarityMethod: 'exact-hash' | 'canonical-json' | 'jsdiff-lines' | 'jaccard-lines' | 'empty';
  largeBodyGuarded: boolean;
  lineCountA: number;
  lineCountB: number;
  lines: DiffLine[];
  jsonChanges: JsonDiffEntry[];
  jsonChangesTruncated: boolean;
  canonicalValidJson: boolean;
  normalizedA: string;
  normalizedB: string;
  hashMatches: boolean;
}

export interface DiffResult {
  requestDivergence: RequestDivergence;
  status: StatusDiff;
  length: LengthDiff;
  headers: HeaderDiffEntry[];
  headerCounts: {
    added: number;
    removed: number;
    changed: number;
    encodingRelated: number;
    ignored: number;
    unchanged: number;
  };
  body: BodyDiff;
  verdict: VerdictResult;
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  method: string;
  url: string;
  verdict: VerdictCode;
  confidence: Confidence;
  statusA: number;
  statusB: number;
  bytesA: number;
  bytesB: number;
  durationMsA: number;
  durationMsB: number;
  similarity: number;
  hashA: string;
  hashB: string;
  sourceA: CaptureSource;
  sourceB: CaptureSource;
  previewA: string;
  previewB: string;
}

export interface ActivePairState {
  slotA: CapturedExchange | null;
  slotB: CapturedExchange | null;
  options: DiffOptions;
}

export interface ParsedHarEntry {
  id: string;
  startedDateTime: string;
  url: string;
  method: string;
  status: number;
  statusText: string;
  contentType: string;
  bodyBytes: number;
  hasBody: boolean;
  contentMissing: boolean;
  isBinary: boolean;
  exchange: Omit<CapturedExchange, 'slot' | 'label'>;
}

export interface DiagnosticEntry {
  id: string;
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
}
