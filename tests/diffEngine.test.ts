import { describe, expect, it } from 'vitest';
import { addWordHighlights, diffExchanges } from '../src/core/diffEngine';
import { buildMarkdownReport, buildJsonReport } from '../src/core/exportReport';
import { parseHarJson } from '../src/core/harParser';
import { parseRawResponse } from '../src/core/rawParser';
import { DEFAULT_DIFF_OPTIONS } from '../src/shared/constants';
import type { CapturedExchange } from '../src/shared/types';

function makeExchange(overrides: Partial<CapturedExchange>): CapturedExchange {
  const url = overrides.request?.url ?? 'https://api.example.com/orders/1';
  const method = overrides.request?.method ?? 'GET';
  return {
    slot: 'A',
    label: 'Authed',
    source: 'har',
    timestamp: Date.now(),
    request: {
      url,
      method,
      headers: { authorization: 'Bearer tok_user1' },
      hasExplicitAuthHeader: true,
      ...(overrides.request ?? {}),
    },
    status: 200,
    statusText: 'OK',
    redirected: false,
    finalUrl: url,
    durationMs: 25,
    headers: { 'content-type': 'application/json' },
    contentType: 'application/json',
    bodyText: '{"id":1,"email":"alice@example.com"}',
    bodyBytes: 36,
    bodyHash: 'abc123',
    isBinary: false,
    truncated: false,
    ...overrides,
  };
}

describe('diffEngine, verdict, parsers & export regressions', () => {
  it('handles trailing-newline equality without fake 50% diffs', () => {
    const a = makeExchange({ contentType: 'text/plain', bodyText: 'line1\nline2', bodyBytes: 11, bodyHash: 'h1' });
    const b = makeExchange({ slot: 'B', contentType: 'text/plain', bodyText: 'line1\nline2\n', bodyBytes: 12, bodyHash: 'h2' });
    const res = diffExchanges(a, b, DEFAULT_DIFF_OPTIONS);
    expect(res.body.similarity).toBe(100);
    expect(res.body.lines).toHaveLength(0);
  });

  it('pairs multi-line remove/add runs accurately in addWordHighlights', () => {
    const lines = addWordHighlights([
      { type: 'removed', text: 'first old', lineA: 1 },
      { type: 'removed', text: 'second old', lineA: 2 },
      { type: 'added', text: 'first new', lineB: 1 },
      { type: 'added', text: 'second new', lineB: 2 },
    ]);
    expect(lines[0].segments?.some((s) => s.text === 'old' && s.changed)).toBe(true);
    expect(lines[1].segments?.some((s) => s.text === 'old' && s.changed)).toBe(true);
    expect(lines[2].segments?.some((s) => s.text === 'new' && s.changed)).toBe(true);
    expect(lines[3].segments?.some((s) => s.text === 'new' && s.changed)).toBe(true);
  });

  it('downgrades SPA shells, trivial 200 {}, and status 0 captures to inconclusive', () => {
    const spa = makeExchange({
      contentType: 'text/html',
      bodyText: '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>',
      bodyBytes: 90,
    });
    expect(diffExchanges(spa, { ...spa, slot: 'B' }, DEFAULT_DIFF_OPTIONS).verdict.code).toBe('inconclusive');

    const emptyObj = makeExchange({ bodyText: '{}', bodyBytes: 2 });
    expect(diffExchanges(emptyObj, { ...emptyObj, slot: 'B' }, DEFAULT_DIFF_OPTIONS).verdict.code).toBe('inconclusive');

    const aborted = makeExchange({ slot: 'B', status: 0, error: undefined });
    expect(diffExchanges(makeExchange({}), aborted, DEFAULT_DIFF_OPTIONS).verdict.code).toBe('inconclusive');
  });

  it('ignores userConfirmedAuthed when confirmedForUrl mismatches', () => {
    const a = makeExchange({
      source: 'fetch',
      userConfirmedAuthed: true,
      confirmedForUrl: 'https://api.example.com/other',
      request: { url: 'https://api.example.com/me', method: 'GET', headers: {}, hasExplicitAuthHeader: false },
    });
    const res = diffExchanges(a, { ...a, slot: 'B' }, DEFAULT_DIFF_OPTIONS);
    expect(res.verdict.code).toBe('inconclusive');
  });

  it('keeps text readable in mixed-binary responses', () => {
    const a = makeExchange({ isBinary: true, bodyText: '', bodyBytes: 200, bodyHash: 'binhash' });
    const b = makeExchange({ slot: 'B', isBinary: false, bodyText: '{"error":"denied"}', bodyBytes: 18, bodyHash: 'txthash' });
    const res = diffExchanges(a, b, DEFAULT_DIFF_OPTIONS);
    expect(res.body.mode).toBe('mixed-binary');
    expect(res.body.normalizedB).toContain('denied');
  });

  it('handles HAR postData.params and missing content.text', async () => {
    const har = JSON.stringify({
      log: {
        entries: [
          {
            request: {
              method: 'POST',
              url: 'https://api.example.com/login',
              postData: { params: [{ name: 'user', value: 'alice' }] },
            },
            response: {
              status: 200,
              bodySize: 512,
              content: { size: 512, mimeType: 'application/json' },
            },
          },
        ],
      },
    });
    const entries = await parseHarJson(har);
    expect(entries[0].exchange.request.body).toBe('user=alice');
    expect(entries[0].contentMissing).toBe(true);
  });

  it('parses raw HTTP skipping leading blank lines and 100 Continue (with or without blank line)', async () => {
    const raw = '\n\nHTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nSet-Cookie: a=1; Path=/\r\nSet-Cookie: b=2; Secure\r\n\r\n{"ok":true}';
    const parsed = await parseRawResponse({ slot: 'A', label: 'A', rawText: raw });
    expect(parsed.status).toBe(200);
    expect(parsed.bodyText).toBe('{"ok":true}');
    expect(parsed.headers['set-cookie']).toContain('\n');

    const rawNoBlank = 'HTTP/1.1 100 Continue\nHTTP/1.1 200 OK\nContent-Type: application/json\n\n{"ok":true}';
    const parsed2 = await parseRawResponse({ slot: 'A', label: 'A', rawText: rawNoBlank });
    expect(parsed2.status).toBe(200);
    expect(parsed2.bodyText).toBe('{"ok":true}');
  });

  it('redacts URL query params, Location, bracket-quoted JSON, and inline secrets in exported reports', () => {
    const a = makeExchange({
      request: {
        url: 'https://api.example.com/me?token=secret123',
        method: 'GET',
        headers: { authorization: 'Bearer abc' },
        hasExplicitAuthHeader: true,
      },
      locationHeader: '/cb?code=oauth_code_999',
      bodyText: '{"user":"alice","access_token":"tok_A","api-key":"sk_secret_A"}',
      bodyBytes: 61,
    });
    const b = makeExchange({
      slot: 'B',
      request: {
        url: 'https://api.example.com/me?token=secret456',
        method: 'GET',
        headers: {},
        hasExplicitAuthHeader: false,
      },
      bodyText: '{"user":"alice","access_token":"tok_B","api-key":"sk_secret_B"}',
      bodyBytes: 61,
    });
    const diff = diffExchanges(a, b, DEFAULT_DIFF_OPTIONS);
    const md = buildMarkdownReport(a, b, diff, true);
    const json = buildJsonReport(a, b, diff, true);

    expect(md).not.toContain('secret123');
    expect(md).not.toContain('tok_A');
    expect(md).not.toContain('tok_B');
    expect(md).not.toContain('sk_secret_A');
    expect(json).not.toContain('secret123');
    expect(json).not.toContain('oauth_code_999');
    expect(json).not.toContain('tok_A');
    expect(json).not.toContain('sk_secret_B');

    // Inline non-canonical JSON / Bearer token text redaction check
    const rawA = makeExchange({ contentType: 'text/plain', bodyText: 'Authorization: Bearer live_tok_9999 {"token":"inline_sec"}', bodyBytes: 58 });
    const rawB = makeExchange({ slot: 'B', contentType: 'text/plain', bodyText: 'Authorization: Bearer diff_tok_8888 {"token":"inline_sec2"}', bodyBytes: 59 });
    const rawDiff = diffExchanges(rawA, rawB, { ...DEFAULT_DIFF_OPTIONS, canonicalJson: false });
    const rawMd = buildMarkdownReport(rawA, rawB, rawDiff, true);
    expect(rawMd).not.toContain('live_tok_9999');
    expect(rawMd).not.toContain('inline_sec');
  });
});
