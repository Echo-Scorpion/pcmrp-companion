#requires -Version 5.1
<#
Uses the laptop's current unelevated Windows identity. No passwords or manual credentials.
Enroll trusts only the verified public test certificate in this user's Root store for the proof.
RemoveTrust removes it only if this script originally added it. Never changes machine trust.
#>
[CmdletBinding()]
param(
    [ValidateSet('Enroll','RestoreTrust','Test','TestNative','RemoveTrust')][string]$Mode = 'Test',
    [ValidateSet('Identity','PythonBridge')][string]$Proof = 'Identity',
    [ipaddress]$ServerAddress,
    [string]$CertificatePath,
    [string]$ExpectedSha256,
    [string]$ExpectedSid,
    [string]$NativeProbePath,
    [string]$ExpectedProbeSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run from ordinary laptop PowerShell, not an elevated or VM session.' }
function Get-ProofProfile([string]$Name) {
    switch ($Name) {
        'Identity' { return @{name='Identity'; folder='IdentityProof'; port=18443; subject='CN=PCMRP isolated identity proof'; nativeArgument='--enrolled-proof'} }
        'PythonBridge' { return @{name='PythonBridge'; folder='PythonBridgeProof'; port=18445; subject='CN=PCMRP isolated Python bridge'; nativeArgument='--bridge-proof'} }
        default { throw 'Unknown proof profile.' }
    }
}
$proofProfile = Get-ProofProfile $Proof
# Keep enrollment outside AppData, which packaged hosts can redirect privately.
$root = Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.pcmrp-companion\' + $proofProfile.folder)
$statePath = Join-Path $root 'enrollment.json'

function New-ProofRequest { return New-Object -ComObject WinHttp.WinHttpRequest.5.1 }
function Close-ProofRequest($Request) { [Runtime.InteropServices.Marshal]::FinalReleaseComObject($Request) | Out-Null }

function Assert-EnrollmentOwnership([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Enrollment path is a reparse point.' }
    $acl = Get-Acl -LiteralPath $Path
    $allowed = @($identity.User.Value,'S-1-5-18','S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw 'Enrollment has an unexpected owner.' }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { throw 'Enrollment permits another identity access.' }
    }
}

function Add-ProofTrust($Certificate) {
    $store = [Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
    try { $store.Open('ReadWrite'); $store.Add($Certificate) } finally { $store.Dispose() }
}

function Assert-RestoreCertificate($Certificate) {
    if ($state.added -ne $true -or $Certificate.HasPrivateKey -or $Certificate.Thumbprint -ne $state.thumbprint -or
        $Certificate.Subject -ne $proofProfile.subject -or $Certificate.Issuer -ne $Certificate.Subject -or
        $Certificate.NotBefore -gt (Get-Date) -or $Certificate.NotAfter -le (Get-Date)) {
        throw 'Restore requires the same owned, valid public proof certificate.'
    }
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($hash.ComputeHash($Certificate.RawData)).Replace('-','') } finally { $hash.Dispose() }
    if ($actual -ne $state.sha256) { throw 'Restored certificate differs from the retained enrollment.' }
}

function Restore-ProofTrust($Certificate) {
    Assert-RestoreCertificate $Certificate
    $certPath = 'Cert:\CurrentUser\Root\' + $state.thumbprint
    if (Test-Path -LiteralPath $certPath) {
        Assert-RestoreCertificate (Get-Item -LiteralPath $certPath)
    } else {
        Add-ProofTrust $Certificate
    }
    # Verify the actual store after either a no-op or an add. Retain ownership.
    Assert-RestoreCertificate (Get-Item -LiteralPath $certPath)
}

function New-NativeProofProcess { return [Diagnostics.Process]::new() }

function Assert-NativeProofReceipt($Result) {
    foreach ($name in @('anonymousRejected','personalIdentityMatched','forgedIdentityIgnored','incrementalEventsPassed','concurrentEchoPassed')) {
        $property=$Result.PSObject.Properties[$name]
        if ($null -eq $property -or $property.Value -isnot [bool] -or -not $property.Value) { throw 'Native proof result is incomplete.' }
    }
    if ($proofProfile.name -eq 'PythonBridge' -and $Result.proof -ne 'PythonBridge') { throw 'Native result belongs to another proof.' }
}

function Remove-ProofTrust {
    $path='Cert:\CurrentUser\Root\' + $state.thumbprint
    if (-not $state.added) { return @{temporaryProofTrustRemoved=$false; preexistingTrustPreserved=$true} }
    if (Test-Path -LiteralPath $path) {
        $certificate=Get-Item -LiteralPath $path
        # Ownership and exact bytes remain required even if the test cert expired.
        $sha=[Security.Cryptography.SHA256]::Create()
        try { $actual=[BitConverter]::ToString($sha.ComputeHash($certificate.RawData)).Replace('-','') } finally { $sha.Dispose() }
        if ($actual -ne $state.sha256 -or $certificate.HasPrivateKey) { throw 'Refusing to remove a changed certificate.' }
        Remove-Item -LiteralPath $path
    }
    if (Test-Path -LiteralPath $path) { throw 'Owned proof trust removal remains unverified.' }
    return @{temporaryProofTrustRemoved=$true; preexistingTrustPreserved=$false}
}

function Invoke-NativeProof([string]$Path, [string]$ExpectedHash) {
    if ($ExpectedHash -notmatch '^[A-Fa-f0-9]{64}$' -or
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $ExpectedHash) { throw 'Native proof executable differs from the reviewed package.' }
    $process = New-NativeProofProcess
    try {
        $process.StartInfo.FileName = (Resolve-Path -LiteralPath $Path).Path
        $process.StartInfo.Arguments = $proofProfile.nativeArgument
        $process.StartInfo.UseShellExecute = $false
        $process.StartInfo.CreateNoWindow = $true
        $process.StartInfo.RedirectStandardOutput = $true
        $process.StartInfo.RedirectStandardError = $true
        $process.StartInfo.EnvironmentVariables['USERPROFILE'] = [Environment]::GetFolderPath('UserProfile')
        if (-not $process.Start()) { throw 'Native proof did not start.' }
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(30000)) {
            $process.Kill()
            if (-not $process.WaitForExit(3000)) { throw 'Native proof exceeded its deadline; owned process exit remains unverified.' }
            throw 'Native proof exceeded its 30-second process deadline; its owned process was stopped.'
        }
        $output = $stdout.GetAwaiter().GetResult()
        $errorText = $stderr.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw ('Native proof failed: ' + $errorText.Trim()) }
        $result = $output | ConvertFrom-Json
        Assert-NativeProofReceipt $result
        return $output.Trim()
    } finally { $process.Dispose() }
}

function Invoke-ProofRequest([string]$Path, [bool]$WindowsSignIn, [string]$Method='GET', [string]$Body='') {
    $request = New-ProofRequest
    try {
        $request.SetTimeouts(3000,3000,3000,5000)
        $request.SetProxy(1)        # DIRECT: default credentials must never go to a configured proxy.
        $request.Open($Method,($state.endpoint + $Path),$false)
        $request.Option(6) = $false # EnableRedirects
        $request.Option(4) = 0      # No TLS certificate-error bypass flags
        $request.Option(18) = $true # Certificate revocation checking
        $request.SetAutoLogonPolicy($(if ($WindowsSignIn) { 0 } else { 2 }))
        $request.SetRequestHeader('X-Windows-Sid','S-1-5-18') # Must not override IIS's principal.
        $payload = $Body
        if ($Method -eq 'POST') {
            $request.SetRequestHeader('X-PCMRP-Probe','1')
            $request.SetRequestHeader('Content-Type','application/json')
            # A COM string adds a charset parameter; bytes preserve the exact media type.
            $payload = [Text.Encoding]::UTF8.GetBytes($Body)
        }
        $request.Send($payload)
        return [pscustomobject]@{status=[int]$request.Status; body=[string]$request.ResponseText}
    } finally { Close-ProofRequest $request }
}

if ($Mode -eq 'Enroll') {
    if ($null -eq $ServerAddress -or $ServerAddress.AddressFamily -ne 'InterNetwork' -or
        [ipaddress]::IsLoopback($ServerAddress) -or $ExpectedSha256 -notmatch '^[A-Fa-f0-9]{64}$' -or
        $ExpectedSid -notmatch '^S-1-5-21-(\d+-){3}\d+$') { throw 'Use the VM enrollment address, exact SHA256 and personal SID from the trusted setup output.' }
    if (Test-Path -LiteralPath $root) { throw 'Existing enrollment directory found; inspect it before reenrolling.' }
    $bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $CertificatePath).Path)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-','') } finally { $hash.Dispose() }
    if ($actual -ne $ExpectedSha256) { throw 'Certificate fingerprint differs from trusted setup output.' }
    $certificate = [Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
    try {
        if ($certificate.HasPrivateKey -or $certificate.Subject -ne $proofProfile.subject -or $certificate.Subject -ne $certificate.Issuer -or
            $certificate.NotBefore -gt (Get-Date) -or $certificate.NotAfter -le (Get-Date) -or $certificate.NotAfter -gt (Get-Date).AddDays(31)) { throw 'Expected a current short-lived public self-signed proof certificate.' }
        New-Item -ItemType Directory -Path $root | Out-Null
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetAccessRuleProtection($true,$false)
        $acl.SetOwner($identity.User)
        foreach ($sid in @($identity.User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'),[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        }
        Set-Acl -LiteralPath $root -AclObject $acl
        $existing = Test-Path -LiteralPath ('Cert:\CurrentUser\Root\' + $certificate.Thumbprint)
        $state = [pscustomobject]@{proof=$proofProfile.name; endpoint=('https://' + $ServerAddress.IPAddressToString + ':' + $proofProfile.port); sid=$ExpectedSid; thumbprint=$certificate.Thumbprint; sha256=$ExpectedSha256.ToUpperInvariant(); added=(-not $existing)}
        $state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
        if (-not $existing) {
            # Add the same in-memory certificate whose bytes were fingerprint-checked above.
            Add-ProofTrust $certificate
        }
        'Proof certificate enrolled for this laptop user. Run Mode Test next.'
    } finally { $certificate.Dispose() }
    exit
}

if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) { throw 'Enroll the public certificate first.' }
Assert-EnrollmentOwnership $root
Assert-EnrollmentOwnership $statePath
$state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
$endpoint = [uri]$state.endpoint
if ($endpoint.Scheme -ne 'https' -or $endpoint.Port -ne $proofProfile.port -or $endpoint.AbsolutePath -ne '/' -or
    $endpoint.Query -ne '' -or $endpoint.UserInfo -ne '' -or $endpoint.Fragment -ne '' -or $endpoint.HostNameType -ne 'IPv4' -or
    $state.thumbprint -notmatch '^[A-Fa-f0-9]{40}$' -or $state.sha256 -notmatch '^[A-Fa-f0-9]{64}$' -or
    $state.added -isnot [bool]) { throw 'Unexpected enrollment metadata.' }
if (($proofProfile.name -eq 'PythonBridge' -or $state.PSObject.Properties.Name -contains 'proof') -and
    $state.proof -ne $proofProfile.name) { throw 'Enrollment belongs to a different proof.' }
if ($Mode -eq 'RemoveTrust') {
    Remove-ProofTrust | ConvertTo-Json
    exit
}
if ($Mode -eq 'RestoreTrust') {
    if ([string]::IsNullOrWhiteSpace($CertificatePath)) { throw 'RestoreTrust needs the original public certificate file.' }
    $certificate = [Security.Cryptography.X509Certificates.X509Certificate2]::new([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $CertificatePath).Path))
    try { Restore-ProofTrust $certificate } finally { $certificate.Dispose() }
    'Restored only the same owned proof certificate; enrollment and removal ownership retained.'
    exit
}
$certPath = 'Cert:\CurrentUser\Root\' + $state.thumbprint
$trusted = Get-Item -LiteralPath $certPath
$hash = [Security.Cryptography.SHA256]::Create()
try { $actual = [BitConverter]::ToString($hash.ComputeHash($trusted.RawData)).Replace('-','') } finally { $hash.Dispose() }
if ($actual -ne $state.sha256) { throw 'The trusted certificate differs from the enrollment.' }
if ($Mode -eq 'TestNative') {
    Invoke-NativeProof $NativeProbePath $ExpectedProbeSha256
    exit
}

$anonymous = Invoke-ProofRequest '/whoami' $false
if ($anonymous.status -ne 401) { throw 'Anonymous or forged-header request was not rejected with 401.' }
$person = Invoke-ProofRequest '/whoami' $true
if ($person.status -ne 200) {
    [ordered]@{anonymousRejected=$true; personalStatus=$person.status; authenticated=$false; next='Current laptop Windows credentials were not accepted for the enrolled VM identity. No password was collected or stored.'} | ConvertTo-Json
    exit 2
}
$who = $person.body | ConvertFrom-Json
if (-not $who.authenticated -or $who.sid -ne $state.sid) { throw 'Authenticated person does not match the enrolled SID.' }
$body = '{"synthetic":true}'
$echo = Invoke-ProofRequest '/echo' $true 'POST' $body
if ($echo.status -ne 200 -or $echo.body -ne $body) {
    throw "Authenticated echo failed: HTTP $($echo.status); expected $($body.Length) characters; received $($echo.body.Length)."
}
$events = Invoke-ProofRequest '/events' $true
if ($events.status -ne 200 -or ([regex]::Matches($events.body,'(?m)^id: [123]$')).Count -ne 3) { throw 'Authenticated finite event response did not arrive.' }
[ordered]@{anonymousRejected=$true; forgedIdentityIgnored=$true; personalIdentityMatched=$true; echoPassed=$true; finiteEventsPassed=$true; limitation='COM buffers the finite response; authenticated incremental SSE and a second Windows identity remain separate checks.'} | ConvertTo-Json
