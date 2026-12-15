[CmdletBinding()]
param(
    [string] $Php,
    [string] $FFmpeg,
    [string] $FFprobe,
    [string] $ExpectedDatabaseHost,
    [int] $ExpectedDatabasePort,
    [string] $ExpectedDatabaseName,
    [string] $ExpectedDatabaseOwner,
    [switch] $ActivateApprovedDatabase,
    [switch] $VerifiedClipsOnly,
    [switch] $ShortPlayback,
    [guid] $CameraA = [guid]::Empty,
    [guid] $CameraB = [guid]::Empty,
    [guid] $DemoPerawatId = [guid]::Empty,
    [guid] $DemoFamilyId = [guid]::Empty
)
. (Join-Path $PSScriptRoot 'Silansia-Local.ps1')
if (-not $Php -and (Test-Path -LiteralPath $SilansiaDefaultPhp -PathType Leaf)) { $Php = $SilansiaDefaultPhp }
$Php = Resolve-SilansiaTool $Php 'php.exe'
$node = Resolve-SilansiaTool '' 'node.exe'
$python = Resolve-SilansiaTool (Join-Path $SilansiaAI '.venv/Scripts/python.exe') 'python.exe'
if (-not (Test-Path -LiteralPath (Join-Path $SilansiaWeb 'public/build/manifest.json')) -or (Test-Path -LiteralPath (Join-Path $SilansiaWeb 'public/hot'))) {
    throw 'Siapkan npm.cmd run build di services/web dan hentikan Vite dev server sebelum startup pameran.'
}
if (Test-Path -LiteralPath (Join-Path $SilansiaWeb 'bootstrap/cache/config.php')) {
    throw 'Profil ini memerlukan konfigurasi Laravel tanpa cache yang menimpa environment proses.'
}
if ((Test-SilansiaPort 8000) -or (Test-SilansiaPort 8090)) { throw 'Port 8000 atau 8090 sudah dipakai. Periksa Check-Silansia.ps1.' }
if (-not $VerifiedClipsOnly) {
    $FFmpeg = Resolve-SilansiaTool $FFmpeg 'ffmpeg.exe'
    $FFprobe = Resolve-SilansiaTool $FFprobe 'ffprobe.exe'
    $encoders = & $FFmpeg -hide_banner -encoders 2>$null | Out-String
    if ($LASTEXITCODE -ne 0 -or $encoders -notmatch '\blibx264\b') { throw 'FFmpeg yang dipilih belum memiliki encoder libx264.' }
    & $FFprobe -version 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'FFprobe tidak dapat dijalankan.' }
}
& $Php --version | Select-Object -First 1
& $node --version
& $python -B -c 'import fastapi, psutil, uvicorn, silansia_ai; import sys; assert sys.version_info[:2] == (3, 12)'
if ($LASTEXITCODE -ne 0) { throw 'Environment AI lokal belum siap.' }
$database = Get-SilansiaDatabase $Php
$database | Select-Object status,host,port,database,owner,video_schema,jobs
if (-not $ActivateApprovedDatabase -or $database.host -cne $ExpectedDatabaseHost -or $database.port -ne $ExpectedDatabasePort `
        -or $database.database -cne $ExpectedDatabaseName -or $database.owner -cne $ExpectedDatabaseOwner) {
    throw 'Startup worker dan monitoring memerlukan persetujuan owner serta identitas database yang sama.'
}
if (-not $database.video_schema -or -not $database.jobs) { throw 'Schema kamera atau tabel jobs belum siap. Startup tidak menjalankan migration.' }
if ($CameraA -ne [guid]::Empty -and $CameraA -eq $CameraB) { throw 'Kamera A dan B harus berbeda.' }
if (($CameraA -ne [guid]::Empty -or $CameraB -ne [guid]::Empty) -and ($DemoPerawatId -eq [guid]::Empty -or $DemoFamilyId -eq [guid]::Empty)) {
    throw 'Gateway pameran memerlukan ID Perawat dan Keluarga demo agar notifikasi tetap terisolasi.'
}
Initialize-SilansiaState
$token = New-SilansiaHex
$sources = @()
$environment = @{
    APP_DEBUG = 'false'; APP_URL = 'http://127.0.0.1:8000'; MAIL_MAILER = 'array'
    SILANSIA_STACK_PHP = $Php; SILANSIA_STACK_WEB = $SilansiaWeb; SILANSIA_WEB_PRIVATE_ROOT = $SilansiaPrivate
    SILANSIA_AI_LOCAL_CONTROL = '1'; SILANSIA_AI_CONTROL_TOKEN = $token
    SILANSIA_AI_EXHIBITION_PLAYBACK = $(if ($VerifiedClipsOnly -or $ShortPlayback) { '0' } else { '1' })
    SILANSIA_NORMALIZE_VIDEO = 'true'; SILANSIA_VERIFIED_CLIPS_ONLY = $(if ($VerifiedClipsOnly) { 'true' } else { 'false' })
    SILANSIA_FFMPEG = $FFmpeg; SILANSIA_FFPROBE = $FFprobe
    AI_GATEWAY_ENABLED = 'false'; AI_GATEWAY_LOCAL_DEVELOPMENT = 'false'; AI_GATEWAY_AUDIENCE = ''; AI_GATEWAY_SOURCES_JSON = '[]'
}
foreach ($slot in @('A', 'B')) {
    $camera = if ($slot -eq 'A') { $CameraA } else { $CameraB }
    if ($camera -eq [guid]::Empty) { continue }
    $file = Join-Path $SilansiaState ('camera-' + $camera + '.clixml')
    if (Test-Path -LiteralPath $file -PathType Leaf) {
        if ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Profil kamera berupa alias.' }
        $credential = Import-Clixml -LiteralPath $file
        if ($credential.Camera -ne $camera.ToString()) { throw 'Kamera dalam profil privat berbeda.' }
    } else {
        $secret = 'dev_' + (New-SilansiaHex)
        $credential = [pscustomobject]@{ Camera=$camera.ToString(); Source=[guid]::NewGuid().ToString(); Key=[guid]::NewGuid().ToString();
            Secret=(ConvertTo-SecureString $secret -AsPlainText -Force) }
        $credential | Export-Clixml -LiteralPath $file
    }
    $reference = "SILANSIA_AI_GATEWAY_SOURCE_LOCAL_${slot}_SECRET"
    $configuredSecret = Read-SilansiaProtected $credential.Secret
    if ($configuredSecret -cnotmatch '^dev_[a-f0-9]{64}$') { throw 'Format profil kredensial kamera tidak valid.' }
    $environment[$reference] = $configuredSecret
    $sources += @{id=$credential.Source; enabled=$true; camera_ids=@($camera.ToString()); event_types=@('fall'); credential_ref=$reference
        demo_perawat_id=$DemoPerawatId.ToString(); demo_family_id=$DemoFamilyId.ToString()
        keys=@(@{id=$credential.Key; enabled=$true; secret=$configuredSecret})}
}
if ($sources.Count -gt 0) {
    $environment.AI_GATEWAY_ENABLED = 'true'
    $environment.AI_GATEWAY_LOCAL_DEVELOPMENT = 'true'
    $environment.AI_GATEWAY_AUDIENCE = 'silansia-local-development'
    $environment.AI_GATEWAY_SOURCES_JSON = ConvertTo-Json -InputObject $sources -Depth 8 -Compress
}
$previous = @{}
try {
    foreach ($entry in $environment.GetEnumerator()) {
        $previous[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
        [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
    }
    $launch = Start-Process -FilePath $python -ArgumentList @('-B', 'scripts/run_local_control.py') -WorkingDirectory $SilansiaAI -WindowStyle Hidden -PassThru
} finally {
    foreach ($entry in $previous.GetEnumerator()) { [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process') }
}
$status = $null
for ($attempt = 0; $attempt -lt 24 -and -not $launch.HasExited; $attempt++) {
    try { $status = Invoke-SilansiaControl $token '/monitoring'; break } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $status.stack.owner_pid) { throw 'Startup AI Service belum terverifikasi. Periksa dependensi dan port lokal.' }
$owner = Get-Process -Id $status.stack.owner_pid -ErrorAction Stop
[pscustomobject]@{ Pid=$owner.Id; Started=$owner.StartTime.ToUniversalTime().Ticks; Executable=$owner.Path;
    Token=(ConvertTo-SecureString $token -AsPlainText -Force); Database=$database; FFmpeg=$FFmpeg; FFprobe=$FFprobe } | Export-Clixml -LiteralPath $SilansiaReceipt
if (-not $status.stack.php -or -not $status.stack.queue -or -not (Test-SilansiaLogin)) {
    Invoke-SilansiaControl $token '/shutdown' Post | Out-Null
    throw 'Laravel atau worker video belum siap. Pengendali milik startup ini diminta berhenti.'
}
[pscustomobject]@{ Aplikasi='http://127.0.0.1:8000'; PostgreSQL='Terverifikasi'; Laravel='Berjalan'; VideoQueue='Berjalan'; AI=$status.state; KameraDipetakan=$sources.Count }
