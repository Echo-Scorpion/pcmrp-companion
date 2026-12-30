param(
    [Parameter(Mandatory=$true)][ValidateSet('Inspect','Install')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$PreviousSha256,
    [Parameter(Mandatory=$true)][string]$NextSha256,
    [Parameter(Mandatory=$true)][string]$Content,
    [Parameter(Mandatory=$true)][string]$Journal
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $PreviousSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory
Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
Assert-PilotSingleFile $path
$lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    if ($Mode -eq 'Inspect') {
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $PreviousSha256
        Assert-PilotStagePermissions $Content
        $next=Read-CompanionPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $NextSha256
        $additions=@(Get-CompanionLibraryPayloadAdditions $owner.manifest $next)
        @{previous=$PreviousSha256;next=$NextSha256;addedFiles=$additions.Count;mutation=$false} | ConvertTo-Json
    } else {
        Install-CompanionLibraryPayload $Content $Journal $ExpectedAddress $PreviousSha256 $NextSha256 | ConvertTo-Json
    }
} finally { $lock.Dispose() }
