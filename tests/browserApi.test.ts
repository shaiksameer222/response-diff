import { afterEach, describe, expect, it } from 'vitest';
import { getBrowserApi } from '../src/shared/browserApi';

describe('browserApi', () => {
  const g = globalThis as { browser?: unknown; chrome?: unknown };
  const origBrowser = g.browser;
  const origChrome = g.chrome;

  afterEach(() => {
    g.browser = origBrowser;
    g.chrome = origChrome;
  });

  it('prefers globalThis.browser (Gecko/Firefox) over globalThis.chrome', () => {
    const fakeBrowser = { sidebarAction: { toggle: () => {} } };
    const fakeChrome = { sidePanel: { setPanelBehavior: async () => {} } };
    g.browser = fakeBrowser;
    g.chrome = fakeChrome;
    expect(getBrowserApi()).toBe(fakeBrowser);
  });

  it('falls back to globalThis.chrome when globalThis.browser is absent', () => {
    const fakeChrome = { sidePanel: { setPanelBehavior: async () => {} } };
    g.browser = undefined;
    g.chrome = fakeChrome;
    expect(getBrowserApi()).toBe(fakeChrome);
  });
});
