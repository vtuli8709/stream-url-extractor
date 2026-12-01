# Privacy Policy

**Stream URL Extractor** stores data only on your device.

## What is stored

- Media stream URLs observed in your browser's network requests.
- A limited set of request headers: Referer, Origin, User-Agent, Accept, Accept-Language, Range, Sec-Fetch-Site, Sec-Fetch-Mode, X-Requested-With.
- Optionally, Cookie and Authorization headers. These are **redacted by default** and only stored in plain text if you disable redaction in Options.
- The origin, page title, type, and timestamp associated with each captured URL.

To identify media URLs without recognizable file extensions, the service worker temporarily holds selected request headers in a bounded memory cache (up to 500 requests). Only requests identified as media are persisted. Temporary records are removed on completion, failure, or Pause; records older than 60 seconds are discarded when the cache is next accessed. Credential redaction applies before headers enter this cache.

## Where it is stored

All data is kept in the browser's local extension storage (`chrome.storage.local`) on the device where the extension is installed. If you use the optional VLC launcher, a local `native-host/state.json` file records the process ID, a random local control password, and localhost control port of the most recently opened VLC window so “Same window” can target it.

The installer also saves the chosen VLC executable path in local `native-host/config.json`. Uninstall removes the generated configuration and playback state, but does not stop VLC or running playback proxies.

## Playback and external requests

- Capture does not transmit records to a developer server or analytics service. When you choose VLC playback, the local helper requests media from the source servers and sends the selected page Referer and a player User-Agent. Those servers receive normal network connection information, including your IP address.
- No remote code is loaded or executed.
- No advertising, tracking, or telemetry is included.
- The optional native helper fetches and proxies playback locally and rewrites HLS playlist URLs. It does not intentionally save media to disk. Playback URLs exist in helper memory until the session closes after ten idle minutes.

## Your control

- Use **Clear** in the popup or **Clear captured URLs** in Options to delete stored URLs.
- Pause blocks network capture, DOM capture, and Scan tab. Records already stored remain until cleared.
- Disable redaction only if you understand the risk. Re-enabling it affects new headers; clear captured URLs to remove previously stored credentials. URLs and page URLs can themselves contain access tokens. Copied/exported records may contain sensitive information.
- Removing the extension deletes its local storage in most browsers; clearing site/browser data also removes it.

## Permissions

`webRequest` and `<all_urls>` are used solely to observe requests and identify media URLs. `storage` is used for local persistence. `activeTab` and `scripting` are used only when you click **Scan tab**. The content script only reads media element URLs from pages.

`nativeMessaging` connects the extension to the optional local VLC helper. Removing the extension does not uninstall that helper or delete its local state file.

## Contact

Publisher: **vtuli8709** ([GitHub](https://github.com/vtuli8709))

For privacy questions, support, or copyright concerns, contact **vishaltuli09@gmail.com**.

