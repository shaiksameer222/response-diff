import { ext, isChromeSidePanelSupported, isFirefoxSidebarSupported, logDiagnostic } from '../shared/browserApi';
import type { RuntimeMessage } from '../shared/messages';
import { savePendingDevToolsCapture } from '../shared/storage';

/**
 * Cross-browser MV3 background entry (Chromium service worker & Firefox background script).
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

if (ext?.runtime?.onMessage) {
  ext.runtime.onMessage.addListener((message: RuntimeMessage) => {
    if (message?.type === 'RD_CAPTURE_FROM_DEVTOOLS' && message.payload) {
      void savePendingDevToolsCapture(message.payload);
    }
  });
}

configureChromiumSidePanel();
