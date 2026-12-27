# Response Differ

A cross-browser **Chromium + Gecko (Firefox 140+) MV3** extension that compares two HTTP responses (**Slot A: authenticated baseline** vs. **Slot B: unauthenticated / other-user**) across status, decoded length, headers, and body—with **no proxy, no blocking interception, and no debugger banners**.

## Project Manifests & Load Paths

Source manifests live directly at the project root:

- [manifest.chrome.json](./manifest.chrome.json) → builds to **`dist/chrome/`**
- [manifest.firefox.json](./manifest.firefox.json) → builds to **`dist/firefox/`**

### Build & Watch

```bash
npm install
npm test          # Vitest unit & regression suite
npm run build     # Typecheck + builds & validates BOTH dist/chrome/ and dist/firefox/
npm run dev       # Watches & rebuilds Chrome (auto-copies manifest.json)
npm run dev:firefox
```

### Load in Chromium (Chrome / Edge / Brave)

1. Run `npm run build`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select **`dist/chrome`**.
4. Click the **Response Differ** toolbar icon to open the Side Panel.

### Load in Firefox (Gecko 140+)

1. Run `npm run build`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...** and select **`dist/firefox/manifest.json`**.
4. Click the **Response Differ** toolbar icon to toggle the Sidebar.

## Three Capture Workflows

1. **DevTools Passive Capture Bridge (recommended for live cookie-auth apps)**
   - Open DevTools → **Response Differ** tab while interacting with your app.
   - Click **Set A** / **Set B** to send live requests (including `HttpOnly` / `SameSite` cookies) directly to the Side Panel / Sidebar with zero interception.
2. **HAR Import (zero permissions, works across Incognito/profiles)**
   - In DevTools → **Network**, right-click → *Save all as HAR with content*.
   - Drag & drop or select the `.har` file inside **Import → HAR Import**.
3. **Direct Fetch Replay (Bearer / API-key endpoints)**
   - Enter a URL (or paste bash / Chrome / Firefox / Windows `cmd.exe` cURL) and press **Enter** or click **Capture A → B**.
   - Requests host permission **per origin** (port-less match patterns for Firefox compatibility, invoked synchronously inside the click handler), sends `cache: 'no-store'`, enforces a `30s` cancelable timeout, and streams bodies up to `2 MB`.

## Security & Privacy

- 100% local execution; zero telemetry or external traffic.
- Ephemeral `storage.session` (clears when browser closes), separate option storage, compact history ring buffer (`8 KB` UTF-8-safe previews).
- Redacts sensitive headers (including multi-value `Set-Cookie`), `Location` and URL query parameters, JSON secret keys, and JWT strings by default in exports (with an explicit toggle).
- Strictly escaped text rendering (zero `innerHTML` / `eval`), CSP `script-src 'self'; object-src 'self';`.
- Non-GET confirmation guard + Origin/CSRF warning.
