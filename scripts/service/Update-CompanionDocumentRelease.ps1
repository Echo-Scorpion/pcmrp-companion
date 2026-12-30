param(
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$PreviousSha256,
    [Parameter(Mandatory=$true)][string]$NextSha256,
    [Parameter(Mandatory=$true)][string]$JournalId,
    [ValidateSet('Apply','Restore','RestoreBeforeStart')][string]$Mode='Apply'
)
# Explicit package-only transition under the established administrative lifecycle lock.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
    'HostSourceScheduleTask','HostSourceSchedule','HostReportRelease','HostDocumentRelease')){. (Join-Path $PSScriptRoot ($name+'.ps1'))}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
Assert-PilotUuid $JournalId 'N'
if($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $PreviousSha256 -ceq $NextSha256){
    throw 'Invalid Document refresh package identities.'
}
$pin=$PreviousSha256
if($Mode -cne 'Apply'){
    $root=Get-CompanionInstallationRoot
    $ownerPath=Join-Path $root 'ownership.json'
    Assert-PilotSingleFile $ownerPath
    $pin=(Read-PilotJson $ownerPath).packageIdentity
    if($pin -cnotin @($PreviousSha256,$NextSha256)){throw 'Installed package is outside the Document transition.'}
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $pin
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory;Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
if(Test-Path -LiteralPath $path){Assert-PilotSingleFile $path}
$lock=[IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{
    $packages=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPCompanionPackages'
    $journal=Join-Path $packages ('document-release-'+$JournalId)
    $result=if($Mode -cne 'Apply'){
        Restore-CompanionDocumentRelease $journal $ExpectedAddress $PreviousSha256 $NextSha256 -BeforeStart:($Mode -ceq 'RestoreBeforeStart')
    }else{
        Install-CompanionDocumentRelease (Join-Path $packages $NextSha256) $journal $ExpectedAddress $PreviousSha256 $NextSha256
    }
    $result | ConvertTo-Json -Depth 5
    if(-not $result.operationSucceeded){throw 'Document refresh is incomplete; inspect evidence without repeating Apply.'}
}finally{$lock.Dispose()}
