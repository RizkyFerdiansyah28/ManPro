[CmdletBinding()]
param([switch] $Database, [string] $Php)
. (Join-Path $PSScriptRoot 'Silansia-Local.ps1')
if ($Database) {
    if (-not $Php) { $Php = (Read-SilansiaProfile).Php }
    if (-not $Php -and (Test-Path -LiteralPath $SilansiaDefaultPhp -PathType Leaf)) { $Php = $SilansiaDefaultPhp }
    Get-SilansiaDatabase (Resolve-SilansiaTool $Php 'php.exe') | Select-Object status,host,port,database,oid,owner,video_schema,jobs,scanner
}
$status = $null
$receipt = $null
try {
    $owner = Get-SilansiaOwner
    $status = $owner.Status
    $receipt = Import-Clixml -LiteralPath $SilansiaReceipt
} catch { Write-Host $_.Exception.Message }
[pscustomobject]@{
    Laravel8000 = Test-SilansiaLogin
    AI8090 = Test-SilansiaPort 8090
    PostgreSQL = if ($receipt.Database) { Test-SilansiaPort $receipt.Database.port } else { 'Belum diperiksa' }
    WorkerVideo = if ($status) { $status.stack.queue } else { 'Belum terverifikasi' }
    WorkerNotifikasi = if ($status) { $status.stack.notifications } else { 'Belum terverifikasi' }
    ScannerAkademik = if ($receipt.Database.scanner -ne 'admitted') { $receipt.Database.scanner }
                      elseif ($status) { $status.stack.scanner } else { 'Belum terverifikasi' }
    GPU = $status.gpu_available
    SuhuC = $status.temperature
    FFmpeg = [bool](($receipt.FFmpeg -and (Test-Path -LiteralPath $receipt.FFmpeg -PathType Leaf)) -or (Get-Command ffmpeg.exe -ErrorAction SilentlyContinue))
    FFprobe = [bool](($receipt.FFprobe -and (Test-Path -LiteralPath $receipt.FFprobe -PathType Leaf)) -or (Get-Command ffprobe.exe -ErrorAction SilentlyContinue))
    Monitoring = if ($status) { $status.state } else { 'Offline' }
}
