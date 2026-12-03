<# Permanent current-user setup for Chrome + Edge (+ optional extra IDs).
   Survives reboots via HKCU registry + files in native-host/. No admin.
   Usage: .\setup-native-host-all.ps1 [-ExtraExtensionId <id>...] [-VlcPath ...] */#>
[CmdletBinding(SupportsShouldProcess)]
param([string[]]$ExtraExtensionId = @(), [string]$VlcPath = '')
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$hostDir = Join-Path $root 'native-host'
$hostCmd = Join-Path $hostDir 'host.cmd'
$manifest = Join-Path $hostDir 'host-manifest.json'
$hostName = 'com.streamurl.player'

foreach ($file in @('native-host\host.js', 'native-host\vlc-path.js', 'tools\stream-proxy.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw "Missing helper file: $file" }
}

$nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCommand) { throw 'Node.js 18 or newer is required.' }
$nodePath = $nodeCommand.Source
if ([version](& $nodePath -p 'process.versions.node') -lt [version]'18.0.0') { throw 'Node.js 18 or newer is required.' }

if ($VlcPath) {
    $VlcPath = (Resolve-Path -LiteralPath $VlcPath).Path
    if ([IO.Path]::GetFileName($VlcPath) -ine 'vlc.exe' -or -not (Test-Path -LiteralPath $VlcPath -PathType Leaf)) { throw 'VlcPath must point to vlc.exe.' }
} else {
    $VlcPath = & $nodePath (Join-Path $hostDir 'vlc-path.js')
    if ($LASTEXITCODE -ne 0) { throw 'VLC detection failed. Pass -VlcPath.' }
}

$ids = @(
    'lkehcoipmkcgnmjppebofboijeffklek',   # Chrome, this project folder
    'fhijkofbjgajppdalnlanbolgdanokpk',   # Edge
    'noincojbjklnhmhpobnkjddidcmejkik'    # Opera (also needs its own registry key)
) + @($ExtraExtensionId)
$ids = $ids | Where-Object { $_ -cmatch '^[a-p]{32}$' } | Select-Object -Unique
$allowed = $ids | ForEach-Object { "chrome-extension://$_/" }

if (-not $PSCmdlet.ShouldProcess($hostDir, 'Register persistent native host')) { return }

# Persistent launcher
$quotedNode = $nodePath.Replace('%', '%%')
[IO.File]::WriteAllText($hostCmd, "@echo off`r`n`"$quotedNode`" `"%~dp0host.js`"`r`n", [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText((Join-Path $hostDir 'config.json'), (@{ vlcPath = $VlcPath } | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
$object = [ordered]@{ name=$hostName; description='Stream URL Extractor - VLC playback'; path=$hostCmd; type='stdio'; allowed_origins=@($allowed) }
[IO.File]::WriteAllText($manifest, ($object | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))

foreach ($registryPath in @(
    "Software\Google\Chrome\NativeMessagingHosts\$hostName",
    "Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
)) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($registryPath)
    try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Close() }
}

Write-Host 'Persistent native host installed for Chrome + Edge. Restart browsers.'
Write-Host "Manifest: $manifest"
Write-Host "Node: $nodePath"
Write-Host "VLC: $VlcPath"
