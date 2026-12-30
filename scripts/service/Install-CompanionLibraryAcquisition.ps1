param(
    [Parameter(Mandatory=$true)][ValidateSet('Inspect','Install')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [string[]]$UpdateJournals=@()
)
# Reviewed administrator controls only. No command issuance, start or cloud I/O.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind',
    'HostLibraryCredential','HostLibraryAcquisition')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory
Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
# Initial publication already created this lock; inspection must not create it.
Assert-PilotSingleFile $path
$lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    if ($Mode -eq 'Inspect') {
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
        $selected=Read-CompanionLibraryAcquisitionPlan $owner $UpdateJournals
        @{configurationSha256=$selected.configurationSha256;certificateSha256=$selected.grant.certificateSha256;
            appSid=$owner.state.identities.app;keyBeforeSha256=$selected.grant.beforeSha256;keyAfterSha256=$selected.grant.afterSha256;
            sourceStateSha256=$selected.sourceStateSha256;publicationSha256=$selected.publicationSha256;mutation=$false} | ConvertTo-Json
    } else {
        Install-CompanionLibraryAcquisition $ExpectedAddress $ManifestSha256 $UpdateJournals | ConvertTo-Json -Depth 5
    }
} finally { $lock.Dispose() }
