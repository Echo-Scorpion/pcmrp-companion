param(
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$PreviousSha256,
    [Parameter(Mandatory=$true)][string]$NextSha256,
    [Parameter(Mandatory=$true)][string]$JournalId
)
# Fixed explicit Apply only. The common lifecycle lock excludes gateway,
# acquisition and schedule changes. Never starts, migrates or retries a result.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
    'HostSourceScheduleTask','HostSourceSchedule','HostReportRelease')){. (Join-Path $PSScriptRoot ($name+'.ps1'))}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
Assert-PilotUuid $JournalId 'N'
if($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $PreviousSha256 -ceq $NextSha256){
    throw 'Invalid Report release package identities.'
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $PreviousSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory;Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
if(Test-Path -LiteralPath $path){Assert-PilotSingleFile $path}
$lock=[IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{
    $packages=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPCompanionPackages'
    $journal=Join-Path $packages ('report-release-'+$JournalId)
    $result=Install-CompanionReportRelease (Join-Path $packages $NextSha256) $journal $ExpectedAddress $PreviousSha256 $NextSha256
    $result | ConvertTo-Json -Depth 5
    if(-not $result.operationSucceeded){throw 'Report release is incomplete; retain its evidence without repeating Apply.'}
}finally{$lock.Dispose()}
