param(
    [Parameter(Mandatory)][guid]$ClientId,
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{40}$')][string]$Thumbprint,
    [Parameter(Mandatory)][string]$ReadyReceipt,
    [Parameter(Mandatory)][guid]$TenantId,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9!_-]+$')][string]$DriveId,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9]+$')][string]$FolderId,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+\.sharepoint\.com$')][string]$SharePointHost,
    [string]$VerifiedDownload
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# A site administrator sets the machine-wide allowlist on the approved backup host.
$approvedHost = [Environment]::GetEnvironmentVariable('PCMRP_APPROVED_BACKUP_HOST', 'Machine')
if ([string]::IsNullOrWhiteSpace($approvedHost) -or $env:COMPUTERNAME -ne $approvedHost -or [Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) {
    throw 'Run the backup publisher only on the approved server in Windows session 0.'
}

$tokenUri = "https://login.microsoftonline.com/$TenantId/oauth2/v2.0/token"
$ready = Get-Item -LiteralPath $ReadyReceipt
$record = Get-Content -Raw -LiteralPath $ready.FullName | ConvertFrom-Json
$name = [string]$record.file
$ExpectedSha256 = [string]$record.sha256
if ($name -cnotmatch '^[a-zA-Z0-9_-]{1,64}-(base-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}|app-[0-9A-F]{1,8}-[0-9A-F]{1,8}-[a-f0-9]{64}|wal-(?:[0-9A-F]{24}(?:\.[0-9A-F]{8}\.backup)?|[0-9A-F]{8}\.history)-[a-f0-9]{64})\.pmb$' -or
    $ready.Name -cne ([IO.Path]::ChangeExtension($name, '.ready.json')) -or $ExpectedSha256 -cnotmatch '^[a-f0-9]{64}$') {
    throw 'Invalid backup receipt.'
}
$source = Get-Item -LiteralPath (Join-Path $ready.DirectoryName $name)
if ($source.Attributes -band [IO.FileAttributes]::ReparsePoint -or $source.Length -lt 1 -or $source.Length -ne $record.bytes -or
    (Get-FileHash -LiteralPath $source.FullName).Hash -ne $ExpectedSha256) { throw 'Prepared backup differs from its receipt.' }
$cert = Get-Item -LiteralPath "Cert:\LocalMachine\My\$Thumbprint"
$now = [DateTimeOffset]::UtcNow
if (!$cert.HasPrivateKey -or $now.UtcDateTime -lt $cert.NotBefore.ToUniversalTime() -or $now.UtcDateTime -gt $cert.NotAfter.ToUniversalTime()) {
    throw 'The server certificate cannot authenticate.'
}

function ConvertTo-Base64Url([byte[]]$Bytes) {
    [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function ConvertTo-JwtPart($Value) {
    ConvertTo-Base64Url ([Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Compress)))
}

$sha = [Security.Cryptography.SHA256]::Create()
try { $certificateHash = ConvertTo-Base64Url ($sha.ComputeHash($cert.RawData)) } finally { $sha.Dispose() }
$header = ConvertTo-JwtPart @{alg='PS256'; typ='JWT'; 'x5t#S256'=$certificateHash}
$claims = ConvertTo-JwtPart @{
    aud=$tokenUri; iss=$ClientId.ToString(); sub=$ClientId.ToString(); jti=[guid]::NewGuid().ToString()
    nbf=$now.AddSeconds(-30).ToUnixTimeSeconds(); exp=$now.AddMinutes(5).ToUnixTimeSeconds()
}
$inputToSign = "$header.$claims"
$rsa = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
try {
    $signature = ConvertTo-Base64Url ($rsa.SignData([Text.Encoding]::ASCII.GetBytes($inputToSign),
        [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pss))
} finally { $rsa.Dispose() }
$token = Invoke-RestMethod -Method Post -Uri $tokenUri -TimeoutSec 30 -Body @{
    client_id=$ClientId.ToString(); scope='https://graph.microsoft.com/.default'; grant_type='client_credentials'
    client_assertion_type='urn:ietf:params:oauth:client-assertion-type:jwt-bearer'; client_assertion="$inputToSign.$signature"
}
$authorization = @{Authorization=('Bearer ' + $token.access_token)}
$root = "https://graph.microsoft.com/v1.0/drives/$DriveId"
$target = Invoke-RestMethod -Method Get -Uri "$root/items/$FolderId" -Headers $authorization -TimeoutSec 30
if ($target.id -cne $FolderId -or $target.name -cne 'Backups' -or !$target.folder) { throw 'Unexpected backup folder.' }
try {
    $null = Invoke-RestMethod -Method Get -Uri "$root/root:/Software/Book%20Builder" -Headers $authorization -TimeoutSec 30
    throw 'The application could read the scope-check item. Review the grant before uploading.'
} catch {
    if ($null -eq $_.Exception.Response -or [int]$_.Exception.Response.StatusCode -notin @(403,404)) { throw }
}
function Publish-PreparedBackup {
    param(
        [IO.FileInfo]$Source,
        [string]$ExpectedSha256,
        [string]$Root,
        [string]$FolderId,
        [string]$SharePointHost,
        [hashtable]$Authorization,
        [string]$VerifiedDownload
    )
    $name = $source.Name
    $itemUri = "$root/items/${FolderId}:/${name}"
    $item = $null
    try { $item = Invoke-RestMethod -Method Get -Uri $itemUri -Headers $authorization -TimeoutSec 30 }
    catch { if ($null -eq $_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 404) { throw } }
    if ($item -and ($item.size -is [int] -or $item.size -is [long]) -and $item.size -eq 0 -and $source.Length -gt 0) {
        # An interrupted upload can reserve the final name with an empty file.
        # Preserve that item and its permissions, guarded by this exact version.
        $receipt = [IO.Path]::ChangeExtension($source.FullName, '.cloud.json')
        if ($item.id -cnotmatch '^[A-Za-z0-9]+$' -or $item.name -cne $name -or
            $item.parentReference.id -cne $FolderId -or $null -eq $item.file -or $null -ne $item.folder -or
            $item.eTag -cnotmatch '^(?:W/)?"[^"\r\n]{1,240}"$' -or (Test-Path -LiteralPath $receipt)) {
            throw 'The empty backup item cannot be reconciled safely.'
        }
        $quarantineName = 'incomplete-' + [guid]::NewGuid().ToString('N') + '-' + $name
        $moved = Invoke-RestMethod -Method Patch -Uri "$root/items/$($item.id)" -TimeoutSec 30 `
            -Headers ($authorization + @{'If-Match'=$item.eTag}) -ContentType 'application/json' `
            -Body (@{name=$quarantineName} | ConvertTo-Json -Compress)
        if ($moved.id -cne $item.id -or $moved.name -cne $quarantineName -or
            $moved.parentReference.id -cne $FolderId -or $null -eq $moved.size -or $moved.size -ne 0) {
            throw 'Quarantined backup placeholder could not be confirmed.'
        }
        $item = $null
    }
    if (!$item) {
        $session = Invoke-RestMethod -Method Post -Uri "${itemUri}:/createUploadSession" -Headers $authorization `
            -ContentType 'application/json' -Body '{"item":{"@microsoft.graph.conflictBehavior":"fail"}}' -TimeoutSec 30
        $uploadUri = [uri]$session.uploadUrl
        if ($uploadUri.Scheme -ne 'https' -or $uploadUri.Host -ne $SharePointHost) { throw 'Unexpected upload host.' }
        $stream = [IO.File]::OpenRead($source.FullName)
        try {
            $buffer = New-Object byte[] (10MB)
            while ($stream.Position -lt $stream.Length) {
                $first = $stream.Position
                $count = [int][Math]::Min($buffer.Length, $stream.Length - $first)
                for ($read = 0; $read -lt $count; $read += $received) {
                    $received = $stream.Read($buffer, $read, $count - $read)
                    if ($received -eq 0) { throw 'Prepared backup ended unexpectedly.' }
                }
                if ($count -ne $buffer.Length) { [Array]::Resize([ref]$buffer, $count) }
                $range = 'bytes {0}-{1}/{2}' -f $first,($stream.Position - 1),$stream.Length
                $fragment = Join-Path $source.DirectoryName ([guid]::NewGuid().ToString('N') + '.fragment')
                try {
                    [IO.File]::WriteAllBytes($fragment, $buffer)
                    $item = Invoke-RestMethod -Method Put -Uri $uploadUri -Headers @{'Content-Range'=$range} -InFile $fragment `
                        -ContentType 'application/octet-stream' -MaximumRedirection 0 -TimeoutSec 150
                } catch { throw 'SharePoint upload fragment failed. The local package was preserved.' }
                finally { if (Test-Path -LiteralPath $fragment) { Remove-Item -LiteralPath $fragment } }
                if ($stream.Position -lt $stream.Length) {
                    $ranges = @($item.nextExpectedRanges)
                    $expectedRange = '^{0}-(?:{1})?$' -f $stream.Position,($stream.Length - 1)
                    if ($ranges.Count -ne 1 -or $ranges[0] -notmatch $expectedRange) {
                        $reported = if ($ranges.Count -eq 1 -and $ranges[0] -match '^[0-9]+-[0-9]*$') { $ranges[0] } else { 'unavailable' }
                        throw "SharePoint expected range $reported after byte $($stream.Position - 1)."
                    }
                }
            }
        } finally { $stream.Dispose() }
    }
    if ([string]$item.id -cnotmatch '^[A-Za-z0-9]+$') { throw 'SharePoint did not return an uploaded item ID.' }
    $fresh = Invoke-RestMethod -Method Get -Uri "$root/items/$($item.id)" -Headers $authorization -TimeoutSec 30
    if ($fresh.id -cne $item.id -or $fresh.name -cne $name -or $fresh.parentReference.id -cne $FolderId -or $fresh.size -ne $source.Length) {
        throw ('Stored backup metadata mismatch (item={0}, name={1}, parent={2}, bytes={3}, expectedBytes={4}).' -f
            ($fresh.id -ceq $item.id), ($fresh.name -ceq $name), ($fresh.parentReference.id -ceq $FolderId), $fresh.size, $source.Length)
    }
    $downloadUri = [uri]$fresh.'@microsoft.graph.downloadUrl'
    if ($downloadUri.Scheme -ne 'https' -or $downloadUri.Host -ne $SharePointHost) { throw 'Unexpected download host.' }
    $download = Join-Path $source.DirectoryName ('.download-' + [guid]::NewGuid().ToString('N'))
    try {
        try { Invoke-WebRequest -Uri $downloadUri -UseBasicParsing -MaximumRedirection 0 -OutFile $download -TimeoutSec 150 }
        catch { throw 'SharePoint download failed.' }
        $hash = (Get-FileHash -LiteralPath $download).Hash
        if ($hash -ne $ExpectedSha256) { throw 'The cloud copy failed checksum verification.' }
        if ($VerifiedDownload) {
            if ($name -cnotlike 'synthetic-*') { throw 'The download export is only available for synthetic rehearsals.' }
            [IO.File]::Move($download, $VerifiedDownload)
        }
        [pscustomobject]@{session=0; scopeCheckDenied=$true; itemId=$fresh.id; name=$name; bytes=$fresh.size; sha256=$hash} | ConvertTo-Json
    } finally {
        if (Test-Path -LiteralPath $download) { Remove-Item -LiteralPath $download }
    }
}

Publish-PreparedBackup -Source $source -ExpectedSha256 $ExpectedSha256 -Root $root -FolderId $FolderId `
    -SharePointHost $SharePointHost -Authorization $authorization -VerifiedDownload $VerifiedDownload
