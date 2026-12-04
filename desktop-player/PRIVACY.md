# Privacy

**Nookstead Player (standalone app)** keeps everything on your device.

- **No analytics, no telemetry, no tracking, no remote code.**
- The page you enter is loaded in a **hidden capture window with a throwaway in-memory session**; its cookies/cache/storage are **not persisted** and are **cleared** after extraction.
- Optional **Visible capture** uses a separate on-device profile (`persist:stream-capture`) so **your own login** survives between runs. It stays on your device until you press **Clear capture login** (which wipes its cookies, cache and site data). The app writes only that profile and your **local saved-streams library** (below).
- Captured stream URLs and request headers are held in memory; **Cookie / Authorization are redacted** in the UI and **never sent to the renderer, never logged**; raw values are kept in the main process only.
- **Saved library (you asked for it):** every stream sent to the app (or extracted for playback) is **automatically saved** to saved-streams.json in Electron userData, keyed by URL + title name, deduped, capped. Stored locally on your device; **no raw Cookie/Authorization/secret headers** are stored (only Referer, which isn't a secret); **nothing is sent anywhere**. Signed URL tokens (md5/expires/s) in the URL are saved as-is but usually expire. Remove entries in-app or delete the file. Nothing is synced.
- **In-app playback** re-uses a dedicated in-memory session and contacts **only** the stream source servers (and segment hosts) to fetch media, injecting the captured headers for your already-authorized session. Nothing is sent to any third party.
- **Extension bridge:** a localhost-only server on `127.0.0.1:47615` accepts requests **only** from browser-extension origins (`chrome-extension://`, `moz-extension://`, `ms-browser-extension://`). It lets the extension send streams, read the saved URL/title list (no headers), and bring the app to front. Nothing leaves your device.
- Optional **Open external** hands a URL to your OS/browser; that's outside this app's control.

**Authorized use only.** This is a neutral inspection tool. No circumvention (no token generation, geo/paywall bypass, DRM handling). Only use it on content you own or are authorized to access. *Not legal advice.*
