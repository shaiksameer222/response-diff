import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildOriginMatchPattern,
  executeFetchReplay,
  prepareReplayRequest,
  requestOriginPermissionDirect,
} from '../src/core/fetchReplay';

describe('fetchReplay regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds port-less match patterns (Firefox rejects ports) and rejects non-http(s)', () => {
    expect(buildOriginMatchPattern('http://localhost:3000/api/me')).toEqual({
      ok: true,
      pattern: 'http://localhost/*',
    });
    expect(buildOriginMatchPattern('https://api.example.com:8443/v1')).toEqual({
      ok: true,
      pattern: 'https://api.example.com/*',
    });
    expect(buildOriginMatchPattern('http://[::1]:8080/api')).toEqual({
      ok: true,
      pattern: 'http://[::1]/*',
    });
    expect(buildOriginMatchPattern('file:///etc/passwd').ok).toBe(false);
    expect(buildOriginMatchPattern('pasted://manual').ok).toBe(false);
  });

  it('calls permissions.request directly without awaiting permissions.contains', async () => {
    const g = globalThis as { browser?: unknown; chrome?: unknown };
    const orig = g.browser;
    const contains = vi.fn(async () => false);
    const request = vi.fn(async () => true);
    g.browser = { permissions: { contains, request } };
    try {
      const res = await requestOriginPermissionDirect('http://localhost:3000/test');
      expect(res.granted).toBe(true);
      expect(contains).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledWith({ origins: ['http://localhost/*'] });
    } finally {
      g.browser = orig;
    }
  });

  it('passes cache: no-store, strips auth headers, and tracks dropped forbidden headers', async () => {
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      return new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      });
    });

    const res = await executeFetchReplay({
      slot: 'B',
      label: 'Unauth',
      credentials: 'omit',
      stripAuthHeaders: true,
      request: {
        url: 'https://api.example.com/data',
        method: 'GET',
        headers: {
          Authorization: 'Bearer secret',
          'X-API-Key': 'key123',
          Cookie: 'sid=1',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        hasExplicitAuthHeader: true,
      },
      fetchImpl: mockFetch,
    });

    const callInit = mockFetch.mock.calls[0]?.[1];
    expect(callInit?.cache).toBe('no-store');
    expect(callInit?.credentials).toBe('omit');
    const sentHeaders = callInit?.headers as Record<string, string>;
    expect(sentHeaders['authorization']).toBeUndefined();
    expect(sentHeaders['x-api-key']).toBeUndefined();
    expect(sentHeaders['content-type']).toBeUndefined(); // stripped on bodyless GET
    expect(sentHeaders['accept']).toBe('application/json');
    expect(res.request.droppedForbiddenHeaders).toEqual([]); // cookie already stripped as auth
    expect(res.durationMs).toBeGreaterThanOrEqual(1);
  });

  it('times out hung fetch requests cleanly via AbortController', async () => {
    const mockFetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    const res = await executeFetchReplay({
      slot: 'A',
      label: 'Authed',
      credentials: 'include',
      timeoutMs: 30,
      request: {
        url: 'https://api.example.com/slow',
        method: 'GET',
        headers: { Authorization: 'Bearer tok' },
        hasExplicitAuthHeader: true,
      },
      fetchImpl: mockFetch,
    });

    expect(res.errorKind).toBe('timeout');
    expect(res.error).toMatch(/timed out/i);
  });

  it('streams up to maxBodyBytes and cancels the reader immediately', async () => {
    let cancelCalled = false;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(64).fill(65));
        if (pulls >= 10) controller.close();
      },
      cancel() {
        cancelCalled = true;
      },
    });

    const mockFetch = vi.fn(
      async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/plain' } }),
    );

    const res = await executeFetchReplay({
      slot: 'A',
      label: 'Authed',
      credentials: 'include',
      maxBodyBytes: 100,
      request: {
        url: 'https://api.example.com/huge',
        method: 'GET',
        headers: { Authorization: 'Bearer tok' },
        hasExplicitAuthHeader: true,
      },
      fetchImpl: mockFetch,
    });

    expect(res.truncated).toBe(true);
    expect(res.bodyBytes).toBe(100);
    expect(cancelCalled).toBe(true);
    expect(pulls).toBeLessThan(10);
  });

  it('swaps custom auth header and drops cookie from sentHeaders', () => {
    const req = prepareReplayRequest(
      {
        url: 'https://api.example.com/me',
        method: 'post',
        body: '{"a":1}',
        headers: { Authorization: 'Bearer user1', Cookie: 'sid=1' },
        hasExplicitAuthHeader: true,
      },
      false,
      { name: 'X-Custom-Auth', value: 'user2_secret' },
    );
    expect(req.method).toBe('POST');
    expect(req.sentHeaders?.['x-custom-auth']).toBe('user2_secret');
    expect(req.sentHeaders?.['authorization']).toBeUndefined();
    expect(req.sentHeaders?.['content-type']).toBe('application/json');
    expect(req.hasExplicitAuthHeader).toBe(true);
  });
});
