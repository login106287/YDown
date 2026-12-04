param(
    [switch]$Uninstall
)

$StartupDir = [Environment]::GetFolderPath("Startup")
$ShortcutPath = Join-Path $StartupDir "YDown Local Engine.lnk"
$TargetVbs = Join-Path $PSScriptRoot "start-ydown.vbs"

if ($Uninstall) {
    if (Test-Path $ShortcutPath) {
        Remove-Item -Force $ShortcutPath
        Write-Host "[YDown] Removed Windows startup shortcut." -ForegroundColor Yellow
    } else {
        Write-Host "[YDown] Startup shortcut was not installed." -ForegroundColor DarkGray
    }
    exit 0
}

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = "wscript.exe"
$Shortcut.Arguments = "`"$TargetVbs`""
$Shortcut.WorkingDirectory = Split-Path -Parent $PSScriptRoot
$Shortcut.Description = "YDown Local Companion Server (yt-dlp + ffmpeg)"
$Shortcut.Save()

Write-Host "[YDown] Auto-start enabled: $ShortcutPath" -ForegroundColor Green
