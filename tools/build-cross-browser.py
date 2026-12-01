#!/usr/bin/env python3
"""Build per-browser packages from one MV3 source.

Chromium browsers share one package (Chrome/Edge/Opera/Brave/Vivaldi).
Firefox gets a separate build with promise-style `browser.*` APIs and
`browser_specific_settings.gecko`. The .xpi is NOT signed; Firefox needs AMO
signing for permanent installs (unsigned works temporarily in about:debugging).
"""
from __future__ import annotations

import json
import re
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist-cross"

EXTENSION_FILES = [
    "manifest.json", "background.js", "content.js",
    "popup.html", "popup.js", "popup.css",
    "options.html", "options.js", "options.css",
    "LICENSE", "TERMS.md", "PRIVACY.md",
] + [f"icons/icon{n}.png" for n in (16, 32, 48, 128)]

CHROMIUM_NAME = "stream-url-extractor-{version}-chromium.zip"
FIREFOX_NAME = "stream-url-extractor-{version}-firefox.xpi"
GECKO_ID = "stream-url-extractor@vtuli8709"

CHROME_REF = re.compile(r"\bchrome\.")


def version() -> str:
    return json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]


def chromium_manifest(src: dict) -> dict:
    return src


def firefox_manifest(src: dict) -> dict:
    manifest = json.loads(json.dumps(src))
    manifest.pop("minimum_chrome_version", None)

    background = manifest.get("background", {})
    worker = background.get("service_worker", "background.js")
    manifest["background"] = {"scripts": [worker]}

    options_page = manifest.pop("options_page", None)
    if options_page:
        manifest["options_ui"] = {"page": options_page, "open_in_tab": True}

    manifest["browser_specific_settings"] = {
        "gecko": {
            "id": GECKO_ID,
            "strict_min_version": "140.0",
            "data_collection_permissions": {"required": ["none"]},
        }
    }
    return manifest


def build_archive(target: Path, manifest: dict, firefox: bool) -> None:
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for name in EXTENSION_FILES:
            source = ROOT / name
            if name == "manifest.json":
                z.writestr(name, json.dumps(manifest, indent=2) + "\n")
                continue
            if firefox and name.endswith(".js"):
                text = source.read_text(encoding="utf-8")
                text = CHROME_REF.sub("browser.", text)
                z.writestr(name, text)
            else:
                z.write(source, name)


def main() -> None:
    src_manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    ver = src_manifest["version"]
    OUT.mkdir(parents=True, exist_ok=True)

    chromium_target = OUT / CHROMIUM_NAME.format(version=ver)
    build_archive(chromium_target, chromium_manifest(src_manifest), firefox=False)
    print(f"Chromium: {chromium_target.name}")

    firefox_target = OUT / FIREFOX_NAME.format(version=ver)
    build_archive(firefox_target, firefox_manifest(src_manifest), firefox=True)
    print(f"Firefox:  {firefox_target.name} (UNSIGNED - needs AMO signing for permanent install)")

    # Firefox native messaging template (Windows). Chromium uses allowed_origins;
    # Firefox uses allowed_extensions with the gecko id.
    native_dir = OUT / "firefox-native-host"
    native_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "native-host" / "host.js", native_dir / "host.js")
    shutil.copy2(ROOT / "native-host" / "vlc-path.js", native_dir / "vlc-path.js")
    shutil.copy2(ROOT / "tools" / "stream-proxy.js", native_dir / "stream-proxy.js")
    (native_dir / "firefox-host-manifest.example.json").write_text(
        json.dumps({
            "name": "com.streamurl.player",
            "description": "Stream URL Extractor - VLC playback",
            "path": "REPLACE_WITH_ABSOLUTE_PATH_TO_HOST.cmd",
            "type": "stdio",
            "allowed_extensions": [GECKO_ID],
        }, indent=2) + "\n",
        encoding="utf-8",
    )
    (native_dir / "REGISTER-FIREFOX.ps1").write_text(
        r"""# Register the Firefox native messaging host (Windows, current user).
# 1) Put host.js, vlc-path.js, stream-proxy.js, host.cmd in this folder.
# 2) Set manifest 'path' to the full path to host.cmd.
# 3) host.cmd should contain: @echo off`r`nnode "%~dp0host.js"
# 4) Run this script.
$name = 'com.streamurl.player'
$manifest = Join-Path $PSScriptRoot 'firefox-host-manifest.json'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Mozilla\NativeMessagingHosts\$name")
try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Close() }
Write-Host "Registered Firefox native host. Restart Firefox."
""",
        encoding="utf-8",
    )
    print(f"Firefox native host template: {native_dir}")

    print("\nReminders:")
    print(" - Chromium: load unpacked, or sideload zip in Edge/Opera; native host registry differs per browser.")
    print(" - Opera native host registry root is 'Software\\Opera Software\\Opera Stable\\NativeMessagingHosts'.")
    print(" - Firefox: needs AMO signing for permanent install; native host needs 'allowed_extensions' + Mozilla registry.")


if __name__ == "__main__":
    main()
