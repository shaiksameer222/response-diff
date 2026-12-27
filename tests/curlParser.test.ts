import { describe, expect, it } from 'vitest';
import { parseCurlCommand } from '../src/core/curlParser';

describe('curlParser regressions', () => {
  it('parses bash Copy-as-cURL with line continuations, headers, and --data-raw', () => {
    const cmd = `curl 'https://api.example.com/v1/orders' \\
      -X POST \\
      -H 'Authorization: Bearer tok_12345' \\
      -H 'Content-Type: application/json' \\
      --compressed \\
      --data-raw '{"item":"book"}'`;

    const res = parseCurlCommand(cmd);
    expect(res.request.method).toBe('POST');
    expect(res.request.url).toBe('https://api.example.com/v1/orders');
    expect(res.request.headers['authorization']).toBe('Bearer tok_12345');
    expect(res.request.body).toBe('{"item":"book"}');
    expect(res.request.hasExplicitAuthHeader).toBe(true);
  });

  it('does NOT hijack unknown value-flag arguments as the URL', () => {
    const res = parseCurlCommand(
      `curl -o out.json -m 10 -A "Mozilla/5.0" https://api.example.com/v1/me`,
    );
    expect(res.request.url).toBe('https://api.example.com/v1/me');
  });

  it('parses attached short flags and --flag=value forms', () => {
    const res = parseCurlCommand(
      `curl -XPOST -H"Authorization: Bearer tok" --data-raw='{"a":1}' --url=https://api.example.com/x`,
    );
    expect(res.request.method).toBe('POST');
    expect(res.request.url).toBe('https://api.example.com/x');
    expect(res.request.headers['authorization']).toBe('Bearer tok');
    expect(res.request.body).toBe('{"a":1}');
  });

  it('parses Windows cmd.exe curl.exe with caret continuations', () => {
    const cmd = `curl.exe "https://api.example.com/v1/me" ^\r\n  -H "Authorization: Bearer win_tok"`;
    const res = parseCurlCommand(cmd);
    expect(res.request.url).toBe('https://api.example.com/v1/me');
    expect(res.request.headers['authorization']).toBe('Bearer win_tok');
  });

  it('parses -b cookie flag, merges with semicolon, and warns', () => {
    const res = parseCurlCommand(
      `curl "https://app.example.com/me" -b "sid=secret" -H "Cookie: theme=dark"`,
    );
    expect(res.request.headers['cookie']).toBe('sid=secret; theme=dark');
    expect(res.request.hasCookieHeader).toBe(true);
    expect(res.request.hasExplicitAuthHeader).toBe(false);
    expect(res.warnings.some((w) => /Cookie/i.test(w))).toBe(true);
  });

  it('parses -u basic auth, --data-binary, -G, and ANSI-C hex escape', () => {
    const basic = parseCurlCommand(`curl -u alice:s3cr3t https://api.example.com/me`);
    expect(basic.request.headers['authorization']).toBe(`Basic ${btoa('alice:s3cr3t')}`);

    const getWithData = parseCurlCommand(
      `curl -G https://api.example.com/search --data-binary "q=test" -d "page=2"`,
    );
    expect(getWithData.request.method).toBe('GET');
    expect(getWithData.request.url).toBe('https://api.example.com/search?q=test&page=2');

    const ansi = parseCurlCommand(`curl $'https://api.example.com/x' -H $'X-Hex: a\\x20b'`);
    expect(ansi.request.headers['x-hex']).toBe('a b');
  });
});
