param(
    [Parameter(Mandatory=$true)][ValidateSet('Upgrade','Reconcile')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [string[]]$UpdateJournals=@(),
    [Parameter(Mandatory=$true)][string]$CommandId,
    [Parameter(Mandatory=$true)][string]$PreviousSchemaSha256,
    [Parameter(Mandatory=$true)][string]$NextSchemaSha256,
    [Parameter(Mandatory=$true)][string]$JournalId
)
# Run only from a reviewed, hash-pinned administrative control closure.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
    'HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleTask','HostSourceScheduleRebind','HostSourceSchedule','HostReportMaintenance')){
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
Assert-PilotUuid $CommandId 'D';Assert-PilotUuid $JournalId 'N'
if($PreviousSchemaSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $NextSchemaSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
    $PreviousSchemaSha256 -ceq $NextSchemaSha256){throw 'Exact reviewed Report migration digests required.'}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory;Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
if(Test-Path -LiteralPath $path){Assert-PilotSingleFile $path}
$lock=[IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{
    Invoke-CompanionReportMaintenance $Mode $ExpectedAddress $ManifestSha256 $UpdateJournals $CommandId $PreviousSchemaSha256 $NextSchemaSha256 $JournalId |
        ConvertTo-Json -Depth 6
}finally{$lock.Dispose()}
