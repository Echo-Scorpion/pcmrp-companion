param(
    [Parameter(Mandatory=$true)][ValidateSet('Inspect','Submit','Status','Retire')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [string]$Attempt='',
    [string[]]$UpdateJournals=@()
)
# Reviewed protected administrator controls only. No credential grant, service
# control or publication. Submit exposes one request to the existing app owner.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind',
    'HostLibraryCredential','HostLibraryAcquisition','HostLibraryCommand')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
if ($Mode -eq 'Inspect') {
    if ($Attempt) { throw 'Inspection cannot select a library attempt.' }
} else { Assert-PilotUuid $Attempt 'N' }
$identity=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
$directory=Join-Path $identity.root 'admin/gateway'
Assert-PilotPath $directory
Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
Assert-PilotSingleFile $path
$lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
    $worker=Read-CompanionLibraryWorker $owner $UpdateJournals
    if ($Mode -eq 'Inspect') {
        @{configurationSha256=$worker.configurationSha256;resourceId=$worker.template.resource_id;
            manifestSha256=$owner.state.packageIdentity;mutation=$false} | ConvertTo-Json
    } elseif ($Mode -eq 'Submit') {
        Submit-CompanionLibraryCommand $owner $worker $Attempt | ConvertTo-Json -Depth 5
    } elseif ($Mode -eq 'Status') {
        Read-CompanionLibraryCommandStatus $owner $worker $Attempt | ConvertTo-Json -Depth 5
    } else {
        Retire-CompanionLibraryCommand $owner $worker $Attempt | ConvertTo-Json -Depth 5
    }
} finally { $lock.Dispose() }
