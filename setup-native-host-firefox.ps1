<# One-time Firefox setup. No admin rights.
   Firefox runs native messaging hosts in a Windows Job Object that kills child
   processes on exit. So this registers a SHORT-LIVED host (host-forward.cmd)
   that only forwards to a SEPARATE PERSISTENT launcher started here. VLC is
   spawned by the persistent launcher, not by Firefox. */
   Usage: .\setup-native-host-firefox.ps1 [-VlcPath 'D:\Apps\VLC\vlc.exe']
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$VlcPath = '')
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$hostDir = Join-Path $root 'native-host'
$manifest = Join-Path $hostDir 'firefox-host-manifest.json'
$hostCmd = Join-Path $hostDir 'host-forward.cmd'
$launcherCmd = Join-Path $hostDir 'launcher.cmd'
$hostName = 'com.streamurl.player'
$geckoId = 'stream-url-extractor@vtuli8709'
$launcherPort = 17876

foreach ($file in @('native-host\host-forward.js', 'native-host\host-forward.cmd', 'native-host\launcher.js', 'native-host\launcher.cmd', 'native-host\vlc-path.js', 'tools\stream-proxy.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw "Missing helper file: $file" }
}

$nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCommand) { throw 'Node.js 18 or newer is required.' }
if ([version](& $nodeCommand.Source -p 'process.versions.node') -lt [version]'18.0.0') { throw 'Node.js 18 or newer is required.' }

if ($VlcPath) {
    $VlcPath = (Resolve-Path -LiteralPath $VlcPath).Path
    if ([IO.Path]::GetFileName($VlcPath) -ine 'vlc.exe' -or -not (Test-Path -LiteralPath $VlcPath -PathType Leaf)) { throw 'VlcPath must point to vlc.exe.' }
} else {
    $VlcPath = & $nodeCommand.Source (Join-Path $hostDir 'vlc-path.js')
    if ($LASTEXITCODE -ne 0) { throw 'VLC detection failed. Pass -VlcPath with the full path to vlc.exe.' }
}

if (-not $PSCmdlet.ShouldProcess($hostDir, 'Register Firefox native host + start persistent launcher')) { return }

[IO.File]::WriteAllText((Join-Path $hostDir 'config.json'), (@{ vlcPath = $VlcPath } | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
$object = [ordered]@{ name=$hostName; description='Stream URL Extractor - VLC playback'; path=$hostCmd; type='stdio'; allowed_extensions=@($geckoId) }
[IO.File]::WriteAllText($manifest, ($object | ConvertTo-Json), [Text.UTF8Encoding]::new($false))

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Mozilla\NativeMessagingHosts\$hostName")
try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Close() }

# Start the persistent launcher (not a child of Firefox) if not already listening.
$listening = $false
try { $listening = (Get-NetTCPConnection -LocalPort $launcherPort -State Listen -ErrorAction SilentlyContinue).Count -gt 0 } catch { $listening = $false }
if (-not $listening) { Start-Process -FilePath $launcherCmd -WindowStyle Hidden }

Write-Host 'Firefox native forwarder installed + persistent launcher started. Restart Firefox.'
Write-Host "VLC: $VlcPath"
Write-Host "Launcher: http://127.0.0.1:$launcherPort"
