import type { DiagnosticEntry } from './types';

/**
 * Cross-browser WebExtension API wrapper (Chromium + Gecko/Firefox).
 * Prefers the standard `browser.*` namespace when present (Firefox/WebExtension APIs)
 * and falls back to `chrome.*` (Chromium MV3 Promise-returning APIs).
 */

type SidebarActionApi = {
  toggle?: () => Promise<void> | void;
  open?: () => Promise<void> | void;
};

type SidePanelApi = {
  setPanelBehavior?: (opts: { openPanelOnActionClick: boolean }) => Promise<void>;
};

export interface DevToolsNetworkRequest {
  startedDateTime?: string;
  time?: number;
  request: {
    method: string;
    url: string;
    httpVersion?: string;
    headers?: Array<{ name: string; value: string }>;
    postData?: { text?: string; params?: Array<{ name: string; value?: string }> };
  };
  response: {
    status: number;
    statusText: string;
    httpVersion?: string;
    redirectURL?: string;
    headers?: Array<{ name: string; value: string }>;
    content?: { size?: number; mimeType?: string };
  };
  getContent(callback: (content: string, encoding: string) => void): void;
}

type DevToolsApi = {
  network?: {
    onRequestFinished?: {
      addListener(cb: (request: DevToolsNetworkRequest) => void): void;
      removeListener?(cb: (request: DevToolsNetworkRequest) => void): void;
    };
    getHAR?(cb: (harLog: { entries?: unknown[] }) => void): void;
  };
  panels?: {
    create(
      title: string,
      iconPath: string,
      pagePath: string,
      cb?: (panel: unknown) => void,
    ): void;
  };
};

export interface CrossBrowserApi {
  runtime?: typeof chrome.runtime;
  storage?: typeof chrome.storage;
  permissions?: typeof chrome.permissions;
  tabs?: typeof chrome.tabs;
  action?: typeof chrome.action;
  sidePanel?: SidePanelApi;
  sidebarAction?: SidebarActionApi;
  devtools?: DevToolsApi;
}

export function getBrowserApi(): CrossBrowserApi | null {
  const g = globalThis as typeof globalThis & {
    browser?: CrossBrowserApi;
    chrome?: CrossBrowserApi;
  };
  return g.browser ?? g.chrome ?? null;
}

export const ext: CrossBrowserApi | null = getBrowserApi();

export function isFirefoxSidebarSupported(): boolean {
  return Boolean(ext?.sidebarAction?.toggle || ext?.sidebarAction?.open);
}

export function isChromeSidePanelSupported(): boolean {
  return Boolean(ext?.sidePanel?.setPanelBehavior);
}

export function getBrowserEngine(): 'firefox' | 'chromium' {
  if (isFirefoxSidebarSupported()) return 'firefox';
  if (typeof navigator !== 'undefined' && /Firefox/i.test(navigator.userAgent)) {
    return 'firefox';
  }
  return 'chromium';
}

export function getPanelLabel(): 'Sidebar' | 'Side Panel' {
  return getBrowserEngine() === 'firefox' ? 'Sidebar' : 'Side Panel';
}

export function getExtensionScheme(): 'moz-extension://' | 'chrome-extension://' {
  return getBrowserEngine() === 'firefox' ? 'moz-extension://' : 'chrome-extension://';
}

// Lightweight in-memory diagnostic ring buffer so errors never disappear silently.
const MAX_DIAGNOSTICS = 60;
const diagnostics: DiagnosticEntry[] = [];
const listeners = new Set<() => void>();

export function logDiagnostic(
  level: DiagnosticEntry['level'],
  scope: string,
  message: string,
): void {
  const entry: DiagnosticEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    level,
    scope,
    message,
  };
  diagnostics.unshift(entry);
  if (diagnostics.length > MAX_DIAGNOSTICS) {
    diagnostics.length = MAX_DIAGNOSTICS;
  }
  if (level === 'error') {
    console.error(`[ResponseDiffer:${scope}]`, message);
  } else if (level === 'warn') {
    console.warn(`[ResponseDiffer:${scope}]`, message);
  }
  for (const fn of listeners) fn();
}

export function getDiagnostics(): DiagnosticEntry[] {
  return [...diagnostics];
}

export function clearDiagnostics(): void {
  diagnostics.length = 0;
  for (const fn of listeners) fn();
}

export function subscribeDiagnostics(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
