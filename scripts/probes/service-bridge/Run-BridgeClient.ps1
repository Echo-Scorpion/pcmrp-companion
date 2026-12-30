#requires -Version 5.1
<# A finite laptop check using the existing VM account through Windows runas.
   Only Worker enrolls temporary trust, and it attempts owned cleanup in finally. #>
[CmdletBinding()]
param(
    [ValidateSet('CheckOnly','Launch','Worker')][string]$Mode='Launch',
    [Parameter(Mandatory)][string]$ManifestPath,
    [Parameter(Mandatory)][string]$ExpectedManifestSha256
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

function Assert-BridgeFile([string]$Path,[string]$Hash) {
    if ($Hash -notmatch '^[A-Fa-f0-9]{64}$' -or
        (Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Hash) { throw 'Bridge client package bytes changed.' }
}

function Read-BridgeClientPackage([string]$Path,[string]$Hash) {
    Assert-BridgeFile $Path $Hash
    $config=Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    $address=[ipaddress]$config.serverAddress
    if ($config.proof -ne 'PythonBridge' -or $address.AddressFamily -ne 'InterNetwork' -or
        $address.IPAddressToString -ne $config.serverAddress -or
        $config.expectedSid -notmatch '^S-1-5-21-(\d+-){3}\d+$' -or
        $config.vmAccount -notmatch '^[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+$') { throw 'Unexpected bridge client enrollment.' }
    $base=Split-Path -Parent (Resolve-Path -LiteralPath $Path).Path
    foreach ($name in @('client','native','certificate')) {
        $member=$config.$name
        if ($member.file -notmatch '^[A-Za-z0-9_.-]+$' -or $member.file -in @('.','..')) { throw 'Unexpected bridge client member path.' }
        $member | Add-Member -NotePropertyName path -NotePropertyValue (Join-Path $base $member.file)
        Assert-BridgeFile $member.path $member.sha256
    }
    $certificate=[Security.Cryptography.X509Certificates.X509Certificate2]::new([IO.File]::ReadAllBytes($config.certificate.path))
    try {
        if ($certificate.HasPrivateKey -or $certificate.Subject -ne 'CN=PCMRP isolated Python bridge' -or
            $certificate.Issuer -ne $certificate.Subject -or $certificate.NotBefore -gt (Get-Date) -or
            $certificate.NotAfter -le (Get-Date)) { throw 'Expected the current public bridge certificate.' }
    } finally { $certificate.Dispose() }
    return $config
}

function Get-BridgeLaunchCommand([string]$Wrapper) {
    $bootstrap="& '" + $Wrapper.Replace("'", "''") + "' -Mode Worker"
    $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($bootstrap))
    $command='powershell.exe -NoProfile -NoExit -ExecutionPolicy RemoteSigned -EncodedCommand ' + $encoded
    if ($command.Length -ge 1024) { throw 'Windows sign-in command exceeds its length limit.' }
    return $command
}

function Invoke-BridgeClientCommand($Config,[string]$Action) {
    $arguments=@('-NoProfile','-ExecutionPolicy','RemoteSigned','-File',$Config.client.path,'-Proof','PythonBridge','-Mode',$Action)
    switch ($Action) {
        'Enroll' { $arguments+=@('-ServerAddress',$Config.serverAddress,'-ExpectedSid',$Config.expectedSid,'-CertificatePath',$Config.certificate.path,'-ExpectedSha256',$Config.certificate.sha256) }
        'RestoreTrust' { $arguments+=@('-CertificatePath',$Config.certificate.path) }
        'TestNative' { $arguments+=@('-NativeProbePath',$Config.native.path,'-ExpectedProbeSha256',$Config.native.sha256) }
    }
    $output=& "$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe" @arguments
    if ($LASTEXITCODE -ne 0) { throw ('Bridge client step failed: ' + $Action + '. See the diagnostic above.') }
    return ($output -join [Environment]::NewLine)
}

function Assert-BridgeEnrollment($Config,[string]$StatePath) {
    $state=Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
    if ($state.proof -ne 'PythonBridge' -or $state.endpoint -ne ('https://' + $Config.serverAddress + ':18445') -or
        $state.sid -ne $Config.expectedSid -or $state.sha256 -ne $Config.certificate.sha256 -or
        $state.added -isnot [bool]) { throw 'Existing bridge enrollment differs from this package.' }
    return $state
}

function Invoke-BridgeCheck($Config,[string]$EnrollmentRoot) {
    $result=[ordered]@{observedAtUtc=[DateTime]::UtcNow.ToString('o'); proof='PythonBridge'; passed=$false; native=$null; cleanup=$null; error=$null; cleanupError=$null}
    $statePath=Join-Path $EnrollmentRoot 'enrollment.json'
    $cleanupEligible=$false
    try {
        if (Test-Path -LiteralPath $EnrollmentRoot) {
            $state=Assert-BridgeEnrollment $Config $statePath
            $cleanupEligible=$true
            if ($state.added) { $null=Invoke-BridgeClientCommand $Config 'RestoreTrust' }
        } else {
            # Enroll records ownership before adding trust. Cleanup also runs after a partial failure.
            $cleanupEligible=$true
            $null=Invoke-BridgeClientCommand $Config 'Enroll'
        }
        $result.native=Invoke-BridgeClientCommand $Config 'TestNative' | ConvertFrom-Json
        $result.passed=$true
    } catch { $result.error=$_.Exception.Message }
    finally {
        if ($cleanupEligible) {
            try {
                $result.cleanup=Invoke-BridgeClientCommand $Config 'RemoveTrust' | ConvertFrom-Json
                if ($result.cleanup.temporaryProofTrustRemoved -ne $true -and $result.cleanup.preexistingTrustPreserved -ne $true) { throw 'Temporary trust cleanup remains unverified.' }
            } catch { $result.cleanupError=$_.Exception.Message; $result.passed=$false }
        }
    }
    return $result
}

$config=Read-BridgeClientPackage $ManifestPath $ExpectedManifestSha256
$bundle=Split-Path -Parent (Resolve-Path -LiteralPath $ManifestPath).Path
$command=Get-BridgeLaunchCommand (Join-Path $bundle 'Start-BridgeCheck.ps1')
if ($Mode -eq 'CheckOnly') {
    [ordered]@{packageVerified=$true; commandCharacters=$command.Length; networkCalls=0; trustChanges=0; passwordPrompts=0} | ConvertTo-Json
    return
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run from ordinary laptop PowerShell, not an elevated or VM session.' }
if ($Mode -eq 'Launch') {
    Write-Host ('Enter the password for ' + $config.vmAccount + ' only at the Windows prompt below. Nothing appears while you type.')
    & "$env:windir\System32\runas.exe" /netonly ('/user:' + $config.vmAccount) $command
    if ($LASTEXITCODE -ne 0) { throw 'Windows did not launch the check. No trust was added by this launcher.' }
    return
}
$receipt=Invoke-BridgeCheck $config (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.pcmrp-companion\PythonBridgeProof')
$receipt['clientSha256']=$config.client.sha256
$receipt['nativeSha256']=$config.native.sha256
$receipt['certificateSha256']=$config.certificate.sha256
$json=$receipt | ConvertTo-Json -Depth 8
$json | Set-Content -LiteralPath (Join-Path $bundle ('result-' + [guid]::NewGuid().ToString('N') + '.json')) -Encoding UTF8
$json
if (-not $receipt.passed) { throw 'Bridge check did not pass completely. Report the output above; do not send your password.' }
'Result saved locally. Temporary trust cleanup is included above. Close this window when finished.'
