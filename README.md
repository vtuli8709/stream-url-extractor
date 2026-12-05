# Stream URL Extractor

[![Firefox Add-on](https://img.shields.io/badge/Firefox%20Add--on-AMO-ff7139)](https://addons.mozilla.org/en-US/firefox/addon/stream-url-extractor/)
[![GitHub release](https://img.shields.io/github/v/release/vtuli8709/stream-url-extractor?label=latest%20release)](https://github.com/vtuli8709/stream-url-extractor/releases)

A neutral, general-purpose browser extension (Manifest V3) that shows media stream URLs already requested by the pages you visit. It is intended for debugging, inspection, and use with content you own or are authorized to access.

> Capture observes browser requests. Optional VLC playback fetches media from source servers through an authenticated local proxy and rewrites HLS playlists. Use only content you own or are authorized to access.

## Download

Everything below is prebuilt and attached to GitHub Releases. No build step is required.

### Browser extension — 1.4.1

| Browser | File | Install |
| --- | --- | --- |
| Chrome, Edge, Opera, Brave, Vivaldi | [stream-url-extractor-1.4.1-chrome.zip](https://github.com/vtuli8709/stream-url-extractor/releases/download/v1.4.1/stream-url-extractor-1.4.1-chrome.zip) | Unzip → `chrome://extensions` → Developer mode → **Load unpacked** → select the unzipped folder |
| Microsoft Edge | [stream-url-extractor-1.4.1-edge.zip](https://github.com/vtuli8709/stream-url-extractor/releases/download/v1.4.1/stream-url-extractor-1.4.1-edge.zip) | Unzip → `edge://extensions` → Developer mode → **Load unpacked** |
| Firefox (desktop) | [Stream URL Extractor on AMO](https://addons.mozilla.org/en-US/firefox/addon/stream-url-extractor/) · [stream-url-extractor-1.4.1-firefox.xpi](https://github.com/vtuli8709/stream-url-extractor/releases/download/v1.4.1/stream-url-extractor-1.4.1-firefox.xpi) | **Add to Firefox** from the AMO listing, or load the XPI through `about:debugging` → **This Firefox** → **Load Temporary Add-on** (temporary) |

Release page with all checksums: [v1.4.1](https://github.com/vtuli8709/stream-url-extractor/releases/tag/v1.4.1)

### Nookstead Player for Windows — 1.0.0

The original dark desktop player: URL extraction, visible capture, stream list, and in-app playback.

| File | Use |
| --- | --- |
| [Nookstead-Player-1.0.0-Windows-x64.zip](https://github.com/vtuli8709/stream-url-extractor/releases/download/nookstead-player-v1.0.0/Nookstead-Player-1.0.0-Windows-x64.zip) | Portable. Unzip the **whole** folder, then run `Nookstead Player.exe` |
| [Nookstead-Player-1.0.0-Setup-x64.exe](https://github.com/vtuli8709/stream-url-extractor/releases/download/nookstead-player-v1.0.0/Nookstead-Player-1.0.0-Setup-x64.exe) | Installs for all users. Unsigned, so Windows may show an "Unknown publisher" prompt |

Source: [`desktop-player/`](desktop-player/) · Electron 33.4.11 · `npm ci` then `npm start`.
Player release page: [nookstead-player-v1.0.0](https://github.com/vtuli8709/stream-url-extractor/releases/tag/nookstead-player-v1.0.0)

## Official browser store listings

Status reflects the current submission state. Listing URLs are added when each store approves the version.

| Browser | Store | Status | Listing |
| --- | --- | --- | --- |
| Firefox | [Firefox Add-ons (AMO)](https://addons.mozilla.org/en-US/firefox/addon/stream-url-extractor/) | Live ✅ (1.4.1) | https://addons.mozilla.org/en-US/firefox/addon/stream-url-extractor/ |
| Edge | [Microsoft Edge Add-ons](https://partner.microsoft.com/dashboard/microsoftedge/overview) | Submitted 1.4.1 — **In review** (Store ID `0RDCK98FZ5G2`) | _TBD — added after approval_ |
| Chrome | Chrome Web Store | Not submitted | _TBD_ |
| Opera | Opera Add-ons | Not submitted | _TBD_ |

## Features

- Captures HLS (` .m3u8`), DASH (` .mpd`), MP4/WebM/MKV, and HLS segment (`.ts`/`.m4s`) URLs from network requests.
- Detects content types from response headers, retaining selected request headers for extensionless media using a bounded temporary memory cache.
- Reads media element sources (`video`, `audio`, `source`, `embed`, `object`) from the DOM via a content script and a **Scan tab** button.
- Stores a small set of useful request headers (Referer, Origin, User-Agent, Accept, Range, etc.) alongside each URL.
- Cookies and Authorization headers are **redacted by default** (toggle in Options).
- One-click copy for the URL, headers, an `mpv` command, or an `ffmpeg` command.
- Copy all URLs, export JSON, filter/search, pause capture, and clear history.
- **Focus mode** (default on): hides `.ts` segments and duplicate signed URLs, showing only the newest playlist per stream.
- **Click a stream** to open it in VLC with no webpage, ads or chat. Two buttons: **▶ New window** opens a separate VLC window; **▶ Same window** replaces what is playing in the existing VLC instance.
- When VLC takes over, playback in the browser tab is **paused automatically** so only VLC streams (toggle in Options).
- Everything is stored locally in `chrome.storage.local`. No analytics or telemetry; optional playback uses a localhost server and contacts media source servers.

## Install (unpacked, for testing)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this `stream-url-extractor` folder.
4. Click the extension icon, then **Options & terms** to review settings.

Generate the icons first if they are missing:

```powershell
python tools/make_icons.py
```

## Usage

1. Visit a page and start playing media (or click **Scan tab** in the popup).
2. Open the extension popup — captured URLs appear as cards.
3. Use **Copy URL** for the raw URL, or **mpv / ffmpeg** to get a command that includes the captured headers. Many hosts require those headers; a bare URL often will not play elsewhere.

Notes:

- Signed URLs with expiry tokens may be invalid by the time you use them.
- DRM-protected streams cannot be extracted by this approach.
- URLs assembled in obfuscated JavaScript or exposed only as `blob:` URLs may not be detected.

## Play just the stream (no website, ads or chat)

Some hosts reject requests unless they include the player page's `Referer` header. VLC cannot set that header, so a tiny local proxy adds it and rewrites the playlist's segment URLs.

### One-click from the popup (recommended)

1. Run `setup-native-host.ps1` with PowerShell once, then restart Chrome.
2. In the popup, click **▶ New window** or **▶ Same window** (clicking the URL itself uses New window).

The launcher starts the proxy if needed, uses the page the stream came from as the Referer, and opens VLC with only the video. “Same window” targets the most recently opened VLC window through a local HTTP control port and replaces the current item; if no such window exists, a new one is opened. This works even if that window was opened by “New window”. Setup detects the extension ID automatically; you can also see it in Options or on `chrome://extensions`.

### Playback security and limitations

The helper requires Windows, Node.js 18+ and VLC (detected from configuration, Windows registration, common folders or PATH). It uses a random loopback port and unguessable session/resource URLs. It validates and pins public IPv4 destinations for each request and redirect. Private networks, IPv6-only hosts, and DASH playback are unsupported. Valid nonstandard HTTP/HTTPS ports are supported. HLS playlists are limited to 2 MiB. Sessions close after ten idle minutes.

The old `play-clean` launcher and unauthenticated `/fetch?src=` endpoint are retired. Stop any old proxy processes before testing this release. Reload the extension in Chrome after updating files.

Copied mpv and ffmpeg commands target **PowerShell 7.3+** with standard native argument passing; do not paste them into Command Prompt or Windows PowerShell 5.1. URLs may contain access tokens. Pause blocks automatic capture and Scan tab. Resume does not retroactively collect every DOM URL already seen by a page; reload the page or use Scan tab.

## Permissions explained

| Permission | Why |
| --- | --- |
| `webRequest` + `<all_urls>` | Observe network requests and identify media URLs/headers. Required for the core feature. |
| `storage` | Keep captured URLs and settings locally on your device. |
| `activeTab` + `scripting` | Power the manual **Scan tab** button on the current page. |
| `nativeMessaging` | Let the popup ask the locally installed launcher to open VLC. No remote code. |
| Content script on `<all_urls>` | Read media element sources in pages and frames. |

## Publishing notes

If you list this in the Chrome Web Store / Firefox Add-ons:

- Keep the listing neutral: describe it as a network/media URL inspection utility.
- Do **not** hardcode streaming-site domains, publish "supported site" lists, or use screenshots of pirate sites.
- Do **not** add circumvention features (token generation, geo/paywall bypass, DRM handling).
- Ship [PRIVACY.md](PRIVACY.md) and [TERMS.md](TERMS.md); link both in the store listing.
- Be aware that store review is a policy decision, not a legal safe harbor. A disclaimer helps show intent but does not immunize misuse.

This is general information, not legal advice. Laws vary by jurisdiction.

## File structure

```
stream-url-extractor/
  manifest.json      MV3 manifest
  background.js      service worker: request observation + storage
  content.js         DOM media element detection
  popup.html/css/js  popup UI
  options.html/css/js  settings, privacy, terms
  icons/             PNG icons (generated)
  tools/make_icons.py   icon generator
  tools/stream-proxy.js local proxy for clean VLC playback
  play-clean.bat / .ps1 manual clean playback
  native-host/       Chrome native messaging launcher (host.js + host.cmd)
  setup-native-host.ps1  one-time launcher registration
  PRIVACY.md         privacy policy for store submission
  TERMS.md           terms / disclaimer for store submission
  LICENSE            MIT
```

## Publisher and support

Publisher: [vtuli8709](https://github.com/vtuli8709). Privacy, support and copyright inquiries: vishaltuli09@gmail.com.

## Windows helper installation and removal

Extract the Windows helper ZIP to a permanent user-writable folder. Install Node.js 18+ and VLC separately from their official publishers. Run:

```powershell
.\setup-native-host.ps1 -CheckOnly
.\setup-native-host.ps1 -ExtensionId YOUR_32_LETTER_CHROME_EXTENSION_ID
# Portable/custom VLC location:
.\setup-native-host.ps1 -ExtensionId YOUR_32_LETTER_CHROME_EXTENSION_ID -VlcPath 'D:\Apps\VLC\vlc.exe'
# Preview removal, then remove:
.\uninstall-native-host.ps1 -WhatIf
.\uninstall-native-host.ps1
```

Use the ID of the actual installed extension; unpacked and Web Store IDs can differ. Setup is repeatable for updates. Restart Chrome after setup. Windows execution policy may require the user to unblock a trusted downloaded script; the installer does not change that policy. Uninstall removes only this folder's registration, generated configuration and state. It retains source files, does not uninstall Node/VLC, and does not terminate running programs. Close managed VLC windows; proxies expire after ten idle minutes. Removing the Chrome extension separately clears its extension storage, not the helper.

## Tests

Run each `tests/*.cjs` file with Node. `command-and-redirect.cjs` additionally requires PowerShell 7.3+. A passing automated suite is not a substitute for the clean-Windows manual checks in the release report.

## Privacy, terms and downloads

[Privacy policy](https://github.com/vtuli8709/stream-url-extractor/blob/main/PRIVACY.md) · [Terms](https://github.com/vtuli8709/stream-url-extractor/blob/main/TERMS.md) · All downloads: [v1.4.1](https://github.com/vtuli8709/stream-url-extractor/releases/tag/v1.4.1) · [Nookstead Player](https://github.com/vtuli8709/stream-url-extractor/releases/tag/nookstead-player-v1.0.0)

The Windows helper integration was validated on a hosted Windows VM during the 1.3.1 cycle: production helper installation, video decoding, Same window, update, uninstall and reinstall. A consumer Windows 10/11 standard-user test is separate.

Packaged helper integration passed on the existing Windows account using a separate test registration: native messaging, video decoding, Same window, expected errors, update, uninstall and reinstall. Fresh hosted Windows VM validation has also passed. See release/native-integration-test.txt.
