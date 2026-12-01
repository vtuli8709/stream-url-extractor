<# Run from a permanent, user-writable helper folder. No administrator rights required.
   Examples: .\setup-native-host.ps1 -ExtensionId <32-letter-id>
             .\setup-native-host.ps1 -ExtensionId <id> -VlcPath 'D:\Apps\VLC\vlc.exe'
             .\setup-native-host.ps1 -CheckOnly
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$ExtensionId = '', [string]$VlcPath = '', [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$hostDir = Join-Path $root 'native-host'
$manifest = Join-Path $hostDir 'host-manifest.json'
$hostCmd = Join-Path $hostDir 'host.cmd'
$hostName = 'com.streamurl.player'
foreach ($file in @('native-host\host.js', 'native-host\vlc-path.js', 'tools\stream-proxy.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw "Missing helper file: $file" }
}
$nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCommand) { throw 'Node.js 18 or newer is required. Install it, reopen PowerShell, and rerun setup.' }
$nodePath = $nodeCommand.Source
$nodeVersion = & $nodePath -p 'process.versions.node'
if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'18.0.0') { throw 'Node.js 18 or newer is required.' }
if ($VlcPath) {
    $VlcPath = (Resolve-Path -LiteralPath $VlcPath).Path
    if ([IO.Path]::GetFileName($VlcPath) -ine 'vlc.exe' -or -not (Test-Path -LiteralPath $VlcPath -PathType Leaf)) { throw 'VlcPath must point to vlc.exe.' }
} else {
    $VlcPath = & $nodePath (Join-Path $hostDir 'vlc-path.js')
    if ($LASTEXITCODE -ne 0) { throw 'VLC detection failed. Pass -VlcPath with the full path to vlc.exe.' }
}
Write-Host "Node.js: $nodeVersion"
Write-Host "VLC: $VlcPath"
if ($CheckOnly) { Write-Host 'Dependency checks passed; nothing was installed.'; return }
if (-not $ExtensionId) {
    $base = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
    if (Test-Path -LiteralPath $base) {
        $profiles = Get-ChildItem -LiteralPath $base -Directory | Where-Object { $_.Name -eq 'Default' -or $_.Name -like 'Profile *' }
        foreach ($profile in $profiles) {
            try {
                $prefs = Get-Content -LiteralPath (Join-Path $profile.FullName 'Preferences') -Raw | ConvertFrom-Json
                foreach ($entry in $prefs.extensions.settings.PSObject.Properties) {
                    if ($entry.Value.path -and ([string]$entry.Value.path).TrimEnd('\', '/') -ieq $root.TrimEnd('\', '/')) { $ExtensionId = $entry.Name; break }
                }
            } catch { # Skip unreadable profiles.
            }
            if ($ExtensionId) { break }
        }
    }
}
if ($ExtensionId -cnotmatch '^[a-p]{32}$') { throw 'Pass -ExtensionId with the 32-letter ID shown at chrome://extensions. Store installations must use their published ID.' }
if (-not $PSCmdlet.ShouldProcess($hostDir, 'Configure and register the current-user VLC native helper')) { return }
# Avoid expansion of percent signs in cmd.exe paths. The node path is fixed at setup.
$quotedNode = $nodePath.Replace('%', '%%')
[IO.File]::WriteAllText($hostCmd, "@echo off`r`n`"$quotedNode`" `"%~dp0host.js`"`r`n", [Text.UTF8Encoding]::new($false))
$config = @{ vlcPath = $VlcPath } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $hostDir 'config.json'), $config, [Text.UTF8Encoding]::new($false))
$object = [ordered]@{ name=$hostName; description='Stream URL Extractor - VLC playback'; path=$hostCmd; type='stdio'; allowed_origins=@("chrome-extension://$ExtensionId/") }
[IO.File]::WriteAllText($manifest, ($object | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
foreach ($registryPath in @("Software\Google\Chrome\NativeMessagingHosts\$hostName", "Software\Microsoft\Edge\NativeMessagingHosts\$hostName")) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($registryPath)
    try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Close() }
}
Write-Host 'Helper installed/updated. Restart Chrome. Keep this helper folder in place.'
Write-Host 'To remove it, close managed VLC windows and run uninstall-native-host.ps1.'
