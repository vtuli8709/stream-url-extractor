<# Register native host for Opera Stable. No admin rights.
   Usage: .\setup-native-host-opera.ps1 -ExtensionId <OPERA_EXTENSION_ID>
   Opera GX uses 'Opera GX Stable'; pass -OperaProfile 'Opera GX Stable'. */
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$ExtensionId = '', [string]$VlcPath = '', [string]$OperaProfile = 'Opera Stable')
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$hostDir = Join-Path $root 'native-host'
$manifest = Join-Path $hostDir 'opera-host-manifest.json'
$hostCmd = Join-Path $hostDir 'host.cmd'
$hostName = 'com.streamurl.player'

foreach ($file in @('native-host\host.js', 'native-host\vlc-path.js', 'native-host\host.cmd', 'tools\stream-proxy.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw "Missing helper file: $file" }
}

$nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCommand) { throw 'Node.js 18 or newer is required.' }

if ($VlcPath) {
    $VlcPath = (Resolve-Path -LiteralPath $VlcPath).Path
    if ([IO.Path]::GetFileName($VlcPath) -ine 'vlc.exe' -or -not (Test-Path -LiteralPath $VlcPath -PathType Leaf)) { throw 'VlcPath must point to vlc.exe.' }
} else {
    $VlcPath = & $nodeCommand.Source (Join-Path $hostDir 'vlc-path.js')
    if ($LASTEXITCODE -ne 0) { throw 'VLC detection failed. Pass -VlcPath.' }
}

if ($ExtensionId -cnotmatch '^[a-p]{32}$') { throw 'Pass -ExtensionId with the 32-letter ID shown at opera://extensions.' }
if (-not $PSCmdlet.ShouldProcess($hostDir, 'Register Opera native host')) { return }

[IO.File]::WriteAllText((Join-Path $hostDir 'config.json'), (@{ vlcPath = $VlcPath } | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
$object = [ordered]@{ name=$hostName; description='Stream URL Extractor - VLC playback'; path=$hostCmd; type='stdio'; allowed_origins=@("chrome-extension://$ExtensionId/") }
[IO.File]::WriteAllText($manifest, ($object | ConvertTo-Json), [Text.UTF8Encoding]::new($false))

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Opera Software\$OperaProfile\NativeMessagingHosts\$hostName")
try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Close() }

Write-Host 'Opera native helper installed. Restart Opera.'
