$ErrorActionPreference = "Stop"

$BinDir = Join-Path (Split-Path -Parent $PSScriptRoot) "bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$YtDlpPath = Join-Path $BinDir "yt-dlp.exe"
$FfmpegPath = Join-Path $BinDir "ffmpeg.exe"
$FfprobePath = Join-Path $BinDir "ffprobe.exe"

Write-Host "[YDown] Downloading latest yt-dlp.exe..." -ForegroundColor Cyan
Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $YtDlpPath -UseBasicParsing
Write-Host "[YDown] yt-dlp saved to $YtDlpPath" -ForegroundColor Green

if (-not (Test-Path $FfmpegPath) -or -not (Test-Path $FfprobePath)) {
    Write-Host "[YDown] Downloading yt-dlp/FFmpeg-Builds (win64-gpl)..." -ForegroundColor Cyan
    $TempZip = Join-Path $env:TEMP "ydown-ffmpeg.zip"
    $TempExtract = Join-Path $env:TEMP "ydown-ffmpeg-extract"
    if (Test-Path $TempExtract) { Remove-Item -Recurse -Force $TempExtract }

    Invoke-WebRequest -Uri "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip" -OutFile $TempZip -UseBasicParsing

    Write-Host "[YDown] Extracting ffmpeg.exe & ffprobe.exe..." -ForegroundColor Cyan
    Expand-Archive -Path $TempZip -DestinationPath $TempExtract -Force

    $FoundFfmpeg = Get-ChildItem -Path $TempExtract -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
    $FoundFfprobe = Get-ChildItem -Path $TempExtract -Recurse -Filter "ffprobe.exe" | Select-Object -First 1

    if (-not $FoundFfmpeg) { throw "ffmpeg.exe not found in archive" }
    Copy-Item $FoundFfmpeg.FullName -Destination $FfmpegPath -Force
    if ($FoundFfprobe) {
        Copy-Item $FoundFfprobe.FullName -Destination $FfprobePath -Force
    }

    Remove-Item -Force $TempZip -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $TempExtract -ErrorAction SilentlyContinue
    Write-Host "[YDown] ffmpeg & ffprobe installed to $BinDir" -ForegroundColor Green
} else {
    Write-Host "[YDown] ffmpeg & ffprobe already present." -ForegroundColor Yellow
}

Write-Host "`n[YDown] Verification:" -ForegroundColor Cyan
& $YtDlpPath --version
(& $FfmpegPath -version | Select-Object -First 1)
