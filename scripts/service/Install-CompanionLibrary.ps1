param(
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [Parameter(Mandatory=$true)][string]$Attempt,
    [Parameter(Mandatory=$true)][string]$RequestSha256,
    [Parameter(Mandatory=$true)][string]$GenerationId
)
# Hash-pinned administrator controls only. Uses the existing gateway lock and
# stopped-state admission. Never starts services, acquires files or grants keys.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibrary')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory
Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
if (Test-Path -LiteralPath $path) { Assert-PilotSingleFile $path }
$lock=[IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    Install-CompanionLibraryRead $ExpectedAddress $ManifestSha256 $Attempt $RequestSha256 $GenerationId | ConvertTo-Json -Depth 5
} finally { $lock.Dispose() }
