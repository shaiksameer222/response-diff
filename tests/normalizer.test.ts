import { describe, expect, it } from 'vitest';
import {
  appendHeaderValue,
  detectAuthScheme,
  hasCookieHeader,
  hasExplicitAuthHeader,
  isSensitiveHeader,
  redactHeaderValue,
  redactJsonValue,
  redactUrl,
} from '../src/shared/redact';
import {
  canonicalizeJsonValue,
  decodeUtf8IfText,
  formatCanonicalJson,
  isBinaryContentType,
  parsePositiveIntHeader,
  stripXssiPrefix,
  tryParseJson,
} from '../src/core/normalizer';

describe('redact & security regressions', () => {
  it('detects sensitive headers case-insensitively including apikey', () => {
    expect(isSensitiveHeader('Authorization')).toBe(true);
    expect(isSensitiveHeader('apikey')).toBe(true);
    expect(isSensitiveHeader('X-API-Key')).toBe(true);
    expect(isSensitiveHeader('content-type')).toBe(false);
  });

  it('redacts bearer token preserving scheme and short tail', () => {
    expect(redactHeaderValue('authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6.xyz9876')).toBe(
      'Bearer [REDACTED ••••9876]',
    );
  });

  it('redacts multi-value Set-Cookie lines without comma-folding leak', () => {
    const headers: Record<string, string> = {};
    appendHeaderValue(headers, 'Set-Cookie', 'sid=secret123; Path=/; HttpOnly; SameSite=Lax');
    appendHeaderValue(headers, 'Set-Cookie', 'token=supersecret; Secure');
    const redacted = redactHeaderValue('set-cookie', headers['set-cookie']);
    expect(redacted).not.toContain('secret123');
    expect(redacted).not.toContain('supersecret');
    expect(redacted).toContain('sid=[REDACTED]; Path=/; HttpOnly; SameSite=Lax');
    expect(redacted).toContain('token=[REDACTED]; Secure');
  });

  it('redacts query params in URLs and Location headers', () => {
    const url = 'https://api.example.com/callback?code=abc123&token=tok_xyz&page=2';
    expect(redactUrl(url)).toBe(
      'https://api.example.com/callback?code=%5BREDACTED%5D&token=%5BREDACTED%5D&page=2',
    );
    expect(redactHeaderValue('location', '/oauth?access_token=secret999&ok=1')).toBe(
      '/oauth?access_token=%5BREDACTED%5D&ok=1',
    );
  });

  it('redacts sensitive JSON keys, bracket-quoted hyphenated keys, and JWT strings', async () => {
    const { redactJsonPathValue } = await import('../src/shared/redact');
    expect(redactJsonPathValue('$["api-key"]', 'sk_live_secret123')).toBe('[REDACTED]');
    expect(redactJsonPathValue('$["access-token"]', 'tok_hyphen')).toBe('[REDACTED]');

    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV';
    const res = redactJsonValue({
      user: 'alice',
      access_token: 'abc',
      nested: { password: 'pw', rawJwt: jwt },
    });
    expect(res).toEqual({
      user: 'alice',
      access_token: '[REDACTED]',
      nested: { password: '[REDACTED]', rawJwt: '[REDACTED_JWT]' },
    });
  });

  it('rejects cookie, proxy-authorization, and whitespace-only Bearer as explicit auth', () => {
    expect(hasExplicitAuthHeader({ cookie: 'sid=abc' })).toBe(false);
    expect(hasCookieHeader({ cookie: 'sid=abc' })).toBe(true);
    expect(hasExplicitAuthHeader({ 'proxy-authorization': 'Basic abc' })).toBe(false);
    expect(hasExplicitAuthHeader({ authorization: 'Bearer   ' })).toBe(false);
    expect(hasExplicitAuthHeader({ apikey: 'k123' })).toBe(true);
    expect(detectAuthScheme({ authorization: 'Bearer 1234567890' })).toBe('Bearer ••••7890');
    expect(detectAuthScheme({ cookie: 'sid=1' })).toBe('Cookie-only');
  });
});

describe('normalizer regressions', () => {
  it('treats image/svg+xml as text while keeping image/png binary', () => {
    expect(isBinaryContentType('image/svg+xml')).toBe(false);
    expect(isBinaryContentType('image/png')).toBe(true);
    expect(isBinaryContentType('application/json; charset=utf-8')).toBe(false);
    expect(decodeUtf8IfText(new Uint8Array([0xff, 0xfe, 0xfd]), 'text/plain').isBinary).toBe(true);
  });

  it('preserves __proto__ own property and ignores dot-path keys', () => {
    const obj = JSON.parse('{"b":1,"meta":{"ts":1,"keep":true},"__proto__":{"polluted":false}}');
    const out = canonicalizeJsonValue(obj, ['$.meta.ts']) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true);
    expect(out.meta).toEqual({ keep: true });
    expect(formatCanonicalJson(obj, ['$.meta.ts'])).toContain('"keep": true');
  });

  it('strips XSSI prefixes and validates integer headers strictly', () => {
    expect(stripXssiPrefix(")]}'\n{\"ok\":true}")).toBe('{"ok":true}');
    expect(tryParseJson(")]}'\n{\"a\":1}")).toEqual({ ok: true, value: { a: 1 } });
    expect(parsePositiveIntHeader('123')).toBe(123);
    expect(parsePositiveIntHeader('123abc')).toBeUndefined();
  });
});
