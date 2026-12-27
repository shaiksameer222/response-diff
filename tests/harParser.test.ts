import { describe, expect, it } from 'vitest';
import { parseHarJson } from '../src/core/harParser';

describe('harParser', () => {
  it('parses HAR 1.2 entries including 3xx Location, encoding, and base64 binary body', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const pngB64 = btoa(String.fromCharCode(...pngBytes));

    const har = JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            startedDateTime: '2026-01-01T00:00:00.000Z',
            time: 42,
            request: {
              method: 'GET',
              url: 'https://app.example.com/api/profile',
              headers: [
                { name: ':method', value: 'GET' },
                { name: 'Cookie', value: 'sid=user1' },
              ],
            },
            response: {
              status: 200,
              statusText: 'OK',
              headers: [
                { name: 'Content-Type', value: 'application/json' },
                { name: 'Content-Encoding', value: 'gzip' },
                { name: 'Content-Length', value: '18' },
              ],
              content: { mimeType: 'application/json', text: '{"id":1,"role":"admin"}' },
            },
          },
          {
            request: { method: 'GET', url: 'https://app.example.com/api/profile', headers: [] },
            response: {
              status: 302,
              statusText: 'Found',
              redirectURL: '/login',
              headers: [{ name: 'Location', value: '/login' }],
              content: { mimeType: 'text/plain', text: '' },
            },
          },
          {
            request: { method: 'GET', url: 'https://app.example.com/avatar.png', headers: [] },
            response: {
              status: 200,
              statusText: 'OK',
              headers: [{ name: 'Content-Type', value: 'image/png' }],
              content: { mimeType: 'image/png', encoding: 'base64', text: pngB64 },
            },
          },
        ],
      },
    });

    const entries = await parseHarJson(har);
    expect(entries).toHaveLength(3);

    expect(entries[0].exchange.request.headers[':method']).toBeUndefined();
    expect(entries[0].exchange.request.hasCookieHeader).toBe(true);
    expect(entries[0].exchange.contentEncoding).toBe('gzip');
    expect(entries[0].exchange.wireContentLength).toBe(18);
    expect(entries[0].exchange.bodyBytes).toBe(23);
    expect(entries[0].isBinary).toBe(false);

    expect(entries[1].status).toBe(302);
    expect(entries[1].exchange.locationHeader).toBe('/login');
    expect(entries[1].exchange.redirected).toBe(true);

    expect(entries[2].isBinary).toBe(true);
    expect(entries[2].bodyBytes).toBe(8);
    expect(entries[2].exchange.bodyHash).toHaveLength(64);
  });

  it('rejects malformed HAR JSON', async () => {
    await expect(parseHarJson('{}')).rejects.toThrow(/log\.entries/i);
  });
});
