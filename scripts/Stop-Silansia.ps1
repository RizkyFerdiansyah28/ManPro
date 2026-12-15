[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'Silansia-Local.ps1')
if (-not (Test-SilansiaPort 8000) -and -not (Test-SilansiaPort 8090)) {
    Write-Host 'Port Silansia lokal sudah tertutup.'
    return
}
$owner = Get-SilansiaOwner
$status = Invoke-SilansiaControl $owner.Token '/monitoring/stop' Post
for ($attempt = 0; $status.busy -and $attempt -lt 45; $attempt++) {
    Start-Sleep -Seconds 1
    $status = Invoke-SilansiaControl $owner.Token '/monitoring'
    if ($status.stack.owner_pid -ne $owner.Process.Id) { throw 'Identitas listener berubah saat cleanup.' }
}
if ($status.busy) { throw 'Pelepasan monitoring belum terverifikasi. Resource dipertahankan untuk pemeriksaan.' }
Invoke-SilansiaControl $owner.Token '/shutdown' Post | Out-Null
Write-Host 'Monitoring berhenti. Menunggu worker menyelesaikan konversi yang sedang berjalan.'
$deadline = [DateTime]::UtcNow.AddSeconds(195)
while (-not $owner.Process.HasExited -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Seconds 1 }
if (-not $owner.Process.HasExited -or (Test-SilansiaPort 8000) -or (Test-SilansiaPort 8090)) { throw 'Cleanup layanan belum terverifikasi.' }
Write-Host 'Laravel, worker video, pengendali AI, dan port lokal sudah berhenti.'
