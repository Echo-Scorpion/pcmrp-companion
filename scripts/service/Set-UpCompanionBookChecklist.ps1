param(
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$PackageSha256,
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$RendererSha256,
    [string]$PreviousSchedulePackageSha256='',
    [string[]]$UpdateJournals=@()
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
    'HostSourceScheduleTask','HostSourceSchedule','HostReportRelease','HostDocumentRelease',
    'HostLibraryPayload','HostSourceScheduleRebind','HostBookChecklist')){
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $PackageSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory;Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
if(Test-Path -LiteralPath $path){Assert-PilotSingleFile $path}
$lock=[IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{
    $hostState=Read-CompanionWorkerUpdateHost $ExpectedAddress $PackageSha256
    Assert-CompanionWorkerUpdateStopped $hostState.owner $hostState.gateway
    $scheduleOwner=$hostState.owner
    if($PreviousSchedulePackageSha256 -or $UpdateJournals.Count){
        $chain=Read-CompanionScheduleUpdateChain $hostState.owner $PreviousSchedulePackageSha256 $UpdateJournals
        $scheduleOwner=$chain.previousOwner
    }
    Assert-CompanionReportReleaseRefreshInert $scheduleOwner
    if(-not(Read-CompanionDocumentBootBinding $hostState.owner.root $hostState.owner.ids)){
        throw 'Book enrollment requires the completed document service.'
    }
    Install-CompanionBookChecklists $hostState.owner $Source $RendererSha256 | ConvertTo-Json -Depth 4
}finally{$lock.Dispose()}
