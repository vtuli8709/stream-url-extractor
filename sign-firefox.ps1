<# Sign the Firefox build with Mozilla AMO.
   Requires AMO_JWT_ISSUER + AMO_JWT_SECRET in your environment.
   Do NOT paste secrets into chat.

   # In PowerShell (then open a new window if you use setx):
   setx AMO_JWT_ISSUER "YOUR_JWT_ISSUER"
   setx AMO_JWT_SECRET "YOUR_JWT_SECRET"

   .\sign-firefox.ps1                 # unlisted (signed, not publicly listed)
   .\sign-firefox.ps1 -Channel listed # public AMO listing
#>
param([ValidateSet('unlisted','listed')][string]$Channel = 'unlisted')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

$issuer = $env:AMO_JWT_ISSUER
if (-not $issuer) { $issuer = [Environment]::GetEnvironmentVariable('AMO_JWT_ISSUER', 'User') }
if (-not $issuer) { $issuer = [Environment]::GetEnvironmentVariable('AMO_JWT_ISSUER', 'Machine') }
$secret = $env:AMO_JWT_SECRET
if (-not $secret) { $secret = [Environment]::GetEnvironmentVariable('AMO_JWT_SECRET', 'User') }
if (-not $secret) { $secret = [Environment]::GetEnvironmentVariable('AMO_JWT_SECRET', 'Machine') }
if (-not $issuer -or -not $secret) {
    throw 'Set AMO_JWT_ISSUER and AMO_JWT_SECRET in your environment (not in chat).'
}

# Build + unpack Firefox source
python (Join-Path $root 'tools\build-cross-browser.py')
$src = Join-Path $root 'dist-cross\firefox-unpacked'
$xpi = Get-ChildItem (Join-Path $root 'dist-cross') -Filter 'stream-url-extractor-*-firefox.xpi' |
       Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $xpi) { throw 'Firefox package not found.' }
Remove-Item $src -Recurse -Force -ErrorAction SilentlyContinue
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($xpi.FullName, $src)

$artifacts = Join-Path $root 'dist-github\signed'
New-Item -ItemType Directory -Path $artifacts -Force | Out-Null

npx --yes web-ext lint --source-dir $src
npx --yes web-ext sign `
  --source-dir $src `
  --api-key $issuer `
  --api-secret $secret `
  --channel=$Channel `
  --artifacts-dir $artifacts
