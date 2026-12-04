$conn = Get-NetTCPConnection -LocalPort 3845 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
    foreach ($c in $conn) {
        Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
        Write-Host "[YDown] Stopped local server (PID $($c.OwningProcess))." -ForegroundColor Green
    }
} else {
    Write-Host "[YDown] Local server is not running on port 3845." -ForegroundColor Yellow
}
