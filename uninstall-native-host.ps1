<# Removes only this folder's current-user registration and generated local files.
   Does not stop VLC or Node processes or delete source files. Close managed VLC windows first.
#>
[CmdletBinding(SupportsShouldProcess)]
param()
$ErrorActionPreference = 'Stop'
$hostDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'native-host'))
$manifest = Join-Path $hostDir 'host-manifest.json'
foreach ($path in @('Software\Google\Chrome\NativeMessagingHosts\com.streamurl.player', 'Software\Microsoft\Edge\NativeMessagingHosts\com.streamurl.player')) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
    if ($key) {
        try { $registered = [string]$key.GetValue('') } finally { $key.Close() }
        if ($registered -ieq $manifest) {
            if ($PSCmdlet.ShouldProcess("HKCU:\$path", 'Remove this helper registration')) { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($path, $false) }
        } else { Write-Host "Keeping registration belonging to another installation: $path" }
    }
}
foreach ($name in @('host-manifest.json', 'config.json', 'state.json')) {
    $file = Join-Path $hostDir $name
    if ((Test-Path -LiteralPath $file -PathType Leaf) -and $PSCmdlet.ShouldProcess($file, 'Remove generated helper data')) { Remove-Item -LiteralPath $file }
}
Write-Host 'Uninstall finished (or previewed with -WhatIf). Source files are retained.'
Write-Host 'Existing playback proxies close after ten idle minutes. Close managed VLC windows yourself.'
