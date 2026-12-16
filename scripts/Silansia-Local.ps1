$ErrorActionPreference = 'Stop'
$SilansiaRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$SilansiaWeb = Join-Path $SilansiaRoot 'services/web'
$SilansiaAI = Join-Path $SilansiaRoot 'services/ai-service'
$SilansiaPrivate = Join-Path $SilansiaWeb 'storage/app/private'
$SilansiaState = Join-Path $SilansiaPrivate 'exhibition-control'
$SilansiaReceipt = Join-Path $SilansiaState 'owner.clixml'
$SilansiaProfile = Join-Path $SilansiaState 'local-profile.clixml'
$SilansiaDefaultPhp = Join-Path $env:USERPROFILE '.config/herd/bin/php85/php.exe'

function Resolve-SilansiaTool([string] $Path, [string] $Name) {
    if (-not $Path) {
        $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $Path = $command.Source }
    }
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "$Name belum tersedia." }
    (Resolve-Path -LiteralPath $Path).ProviderPath
}

function Test-SilansiaPort([int] $Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $result = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if ($result.AsyncWaitHandle.WaitOne(350)) { $client.EndConnect($result) }
        $client.Connected
    } catch { $false } finally { $client.Dispose() }
}

function Get-SilansiaDatabase([string] $Php, [string[]] $Expected = @()) {
    Push-Location -LiteralPath $SilansiaWeb
    try {
        $db = & $Php artisan silansia:exhibition-db --no-interaction @Expected | Select-Object -Last 1 | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $db.status -ne 'verified') { throw 'Identitas PostgreSQL loopback belum dapat diperiksa.' }
        $db
    } finally { Pop-Location }
}

function Test-SilansiaLogin {
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(4)
    try {
        $response = $client.GetAsync('http://127.0.0.1:8000/login').GetAwaiter().GetResult()
        [int]$response.StatusCode -eq 200
    } catch { $false } finally { $client.Dispose() }
}

function Initialize-SilansiaState {
    if ((Get-Item -LiteralPath $SilansiaPrivate).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Penyimpanan pameran tidak boleh memakai alias.' }
    Initialize-SilansiaPrivateDirectory $SilansiaState
}

function Read-SilansiaProfile {
    if (Test-Path -LiteralPath $SilansiaProfile) {
        Initialize-SilansiaState
        $item = Get-Item -LiteralPath $SilansiaProfile
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Profil startup lokal tidak berupa file privat.'
        }
        $profile = Import-Clixml -LiteralPath $SilansiaProfile
        if ($profile.Version -ne 1) { throw 'Versi profil startup lokal tidak didukung.' }
        $profile
    }
}

function Save-SilansiaProfile($Profile) {
    $temporary = Join-Path $SilansiaState ('local-profile-' + [guid]::NewGuid() + '.tmp')
    $Profile | Export-Clixml -LiteralPath $temporary
    if (Test-Path -LiteralPath $SilansiaProfile) {
        [IO.File]::Replace($temporary, $SilansiaProfile, $null)
    } else {
        [IO.File]::Move($temporary, $SilansiaProfile)
    }
}

function Initialize-SilansiaPrivateDirectory([string] $Directory) {
    [IO.Directory]::CreateDirectory($Directory) | Out-Null
    if ((Get-Item -LiteralPath $Directory).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Penyimpanan pameran tidak boleh memakai alias.' }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $existing = Get-Acl -LiteralPath $Directory
    $existingRules = @($existing.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($existing.AreAccessRulesProtected -and $existing.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $sid.Value `
            -and $existingRules.Count -eq 1 -and $existingRules[0].IdentityReference.Value -eq $sid.Value `
            -and $existingRules[0].AccessControlType -eq 'Allow' -and $existingRules[0].FileSystemRights -eq 'FullControl' `
            -and $existingRules[0].InheritanceFlags -eq 'ContainerInherit, ObjectInherit') {
        return
    }
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $Directory -AclObject $acl
    $actual = Get-Acl -LiteralPath $Directory
    $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (-not $actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value) {
        throw 'ACL direktori pengendali belum terverifikasi.'
    }
}

function New-SilansiaHex {
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 32
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Read-SilansiaProtected([Security.SecureString] $Secret) {
    $value = New-Object System.Net.NetworkCredential('', $Secret)
    $value.Password
}

function Invoke-SilansiaControl([string] $Token, [string] $Route, [string] $Method = 'Get') {
    # An explicit HttpClient handler avoids proxy discovery and rejects redirects.
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(4)
    $client.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', $Token)
    try {
        $url = 'http://127.0.0.1:8090' + $Route
        if ($Method -eq 'Post') { $response = $client.PostAsync($url, (New-Object System.Net.Http.StringContent('{}'))).GetAwaiter().GetResult() }
        else { $response = $client.GetAsync($url).GetAwaiter().GetResult() }
        if (-not $response.IsSuccessStatusCode) { throw "Pengendali lokal menolak permintaan ($([int]$response.StatusCode))." }
        $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    } finally { $client.Dispose() }
}

function Get-SilansiaOwner {
    if (-not (Test-Path -LiteralPath $SilansiaReceipt -PathType Leaf)) { throw 'Receipt startup lokal belum tersedia.' }
    $receiptItem = Get-Item -LiteralPath $SilansiaReceipt
    if ($receiptItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Receipt pengendali berupa alias.' }
    $receipt = Import-Clixml -LiteralPath $SilansiaReceipt
    $process = Get-Process -Id $receipt.Pid -ErrorAction SilentlyContinue
    if (-not $process -or $process.StartTime.ToUniversalTime().Ticks -ne $receipt.Started -or $process.Path -ne $receipt.Executable) {
        throw 'Proses pada receipt sudah berhenti atau berubah.'
    }
    $token = Read-SilansiaProtected $receipt.Token
    $status = Invoke-SilansiaControl $token '/monitoring'
    if ($status.stack.owner_pid -ne $process.Id) { throw 'Identitas listener AI Service berbeda dari receipt.' }
    [pscustomobject]@{ Token = $token; Status = $status; Process = $process }
}
