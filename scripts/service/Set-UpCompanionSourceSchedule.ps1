param(
    [Parameter(Mandatory=$true)][ValidateSet('Install','Enable','Disable','Status','Tick','Rebind','ResumeRebind','RecoverBootAndRebind')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [string]$Runner='',
    [string]$RunnerSha256='',
    [string]$PreviousManifestSha256='',
    [string[]]$UpdateJournals=@(),
    [string]$RebindId=''
)
# The generated protected launcher verifies this entire import closure first.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceFailure','HostSourceObservation','HostSourceCycle','HostWorkerUpdate',
    'HostLibraryPayload','HostSourceScheduleTask','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind','HostSourceSchedule')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
Invoke-CompanionSourceScheduleCommand $Mode $ExpectedAddress $ManifestSha256 $Runner $RunnerSha256 $PreviousManifestSha256 $UpdateJournals $RebindId | ConvertTo-Json -Depth 5
