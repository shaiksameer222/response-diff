import { ext, isChromeSidePanelSupported, isFirefoxSidebarSupported, logDiagnostic } from '../shared/browserApi';

/**
 * Cross-browser MV3 background entry (Chromium service worker & Firefox background script).
 * Note: DevTools panel writes directly to per-slot session storage so there is a single writer.
 */
function configureChromiumSidePanel(): void {
  if (isChromeSidePanelSupported()) {
    ext?.sidePanel
      ?.setPanelBehavior?.({ openPanelOnActionClick: true })
      .catch((err: unknown) => {
        logDiagnostic('warn', 'background', `setPanelBehavior failed: ${err instanceof Error ? err.message : String(err)}`);
      });
  }
}

if (ext?.runtime?.onInstalled) {
  ext.runtime.onInstalled.addListener(() => {
    configureChromiumSidePanel();
  });
}

if (ext?.runtime?.onStartup) {
  ext.runtime.onStartup.addListener(() => {
    configureChromiumSidePanel();
  });
}

if (isFirefoxSidebarSupported() && ext?.action?.onClicked) {
  ext.action.onClicked.addListener(() => {
    // Must stay synchronous inside onClicked for Firefox's user-gesture check.
    if (ext?.sidebarAction?.toggle) {
      Promise.resolve(ext.sidebarAction.toggle()).catch((err: unknown) => {
        logDiagnostic('warn', 'background', `sidebarAction.toggle failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    } else if (ext?.sidebarAction?.open) {
      Promise.resolve(ext.sidebarAction.open()).catch((err: unknown) => {
        logDiagnostic('warn', 'background', `sidebarAction.open failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  });
}

configureChromiumSidePanel();
