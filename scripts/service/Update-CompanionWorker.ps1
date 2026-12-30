param(
    [Parameter(Mandatory=$true)][ValidateSet('Apply','Restore')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$PreviousSha256,
    [Parameter(Mandatory=$true)][string]$NextSha256
)
# Reviewed hash-pinned controls only. Uses the same exclusive lock as gateway
# Start/Disable, and never starts the result or changes runtime enrollment.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
if ($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
    $PreviousSha256 -ceq $NextSha256) { throw 'Invalid worker update package identities.' }
$root=Get-CompanionInstallationRoot
$ownership=Read-PilotJson (Join-Path $root 'ownership.json')
if ($ownership.packageIdentity -cnotin @($PreviousSha256,$NextSha256)) { throw 'Current package is outside this update.' }
$null=Read-CompanionInstalledIdentity $ExpectedAddress $ownership.packageIdentity
$directory=Join-Path $root 'admin/gateway'
Assert-PilotPath $directory
Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
if (Test-Path -LiteralPath $path) { Assert-PilotSingleFile $path }
$lock=[IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    $base=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPCompanionPackages'
    $journal=Join-Path $base ('worker-update-'+$PreviousSha256+'-'+$NextSha256)
    if ($Mode -eq 'Restore') {
        $verified=Restore-CompanionWorkerUpdate $journal $ExpectedAddress $PreviousSha256 $NextSha256
        @{restoredVerified=$verified;manifestSha256=$PreviousSha256;journal=$journal} | ConvertTo-Json
    } else {
        $result=Update-CompanionWorker (Join-Path $base $NextSha256) $journal $ExpectedAddress $PreviousSha256 $NextSha256
        $result | ConvertTo-Json -Depth 5
        if (-not $result.operationSucceeded) { throw 'Worker update failed; inspect retained result before any further operation.' }
    }
} finally { $lock.Dispose() }
