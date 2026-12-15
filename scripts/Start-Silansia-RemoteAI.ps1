[CmdletBinding()]
param(
    [Parameter(Mandatory)] [guid] $Source,
    [Parameter(Mandatory)] [guid] $Camera,
    [Parameter(Mandatory)] [guid] $ControlKey,
    [Parameter(Mandatory)] [guid] $EventKey
)

. (Join-Path $PSScriptRoot 'Silansia-Local.ps1')

$uv = Resolve-SilansiaTool '' 'uv.exe'
$python = Resolve-SilansiaTool (Join-Path $SilansiaAI '.venv/Scripts/python.exe') 'python.exe'
if (Test-SilansiaPort 8090) {
    throw 'Pengendali AI lokal masih aktif pada port 8090. Lepaskan runtime lokal sebelum menggunakan GPU untuk demo VPS.'
}

foreach ($relative in @('artifacts', 'artifacts/state', 'artifacts/samples')) {
    $directory = Join-Path $SilansiaAI $relative
    if (Test-Path -LiteralPath $directory) {
        if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Direktori artefak tidak boleh memakai alias.' }
    } else {
        [IO.Directory]::CreateDirectory($directory) | Out-Null
    }
}
$runtime = Join-Path $SilansiaAI 'artifacts/state/remote-monitoring'
Initialize-SilansiaPrivateDirectory $runtime
Initialize-SilansiaPrivateDirectory (Join-Path $SilansiaAI 'artifacts/samples/remote-monitoring')
$log = Join-Path $runtime ("worker-" + [guid]::NewGuid().ToString('N') + ".log")
$references = @('SILANSIA_REMOTE_AI_CONTROL_SECRET', 'SILANSIA_AI_GATEWAY_SOURCE_REMOTE_SECRET')
$createdReferences = @()
Push-Location -LiteralPath $SilansiaAI
try {
    foreach ($reference in $references) {
        if (-not [Environment]::GetEnvironmentVariable($reference, 'Process')) {
            $secret = Read-Host -AsSecureString "Masukkan kredensial privat $reference"
            [Environment]::SetEnvironmentVariable($reference, (Read-SilansiaProtected $secret), 'Process')
            $secret.Dispose()
            $createdReferences += $reference
        }
    }
    & $uv run --offline --no-sync --python $python python -B -m silansia_ai.service.remote_worker `
        --source $Source --camera $Camera --control-key $ControlKey --event-key $EventKey |
        ForEach-Object {
            if ($_ -match '^(Worker |Checkpoint,)') {
                "$(Get-Date -Format o) $_" | Add-Content -LiteralPath $log
                Write-Host $_
            }
        }
    if ($LASTEXITCODE -ne 0) { throw 'Worker berhenti sebelum siap. Periksa ringkasan preflight.' }
} finally {
    foreach ($reference in $createdReferences) { [Environment]::SetEnvironmentVariable($reference, $null, 'Process') }
    Pop-Location
}
