# Real entry lock/argument binding; the controller boundary is inert.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostRuntime.ps1')
Describe 'Protected Report maintenance entry' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service';$root=Join-Path $fixture 'host'
        foreach($path in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))){New-Item -ItemType Directory -Path $path -Force | Out-Null}
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Set-UpCompanionReports.ps1') -Destination $service
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
            'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
            'HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleTask','HostSourceScheduleRebind','HostSourceSchedule')){
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Assert-PilotAdministrator {}
function Assert-PilotAssignedAddress {}
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile {}
function Read-CompanionInstalledIdentity {
    param($ExpectedAddress,$ManifestSha256)
    if($ManifestSha256 -cne ('B'*64)){throw 'Unselected installed package'}
    return @{root='FIXTURE'}
}
function Invoke-CompanionReportMaintenance {
    param($Mode,$Address,$ManifestSha256,$UpdateJournals,$CommandId,$PreviousSchemaSha256,$NextSchemaSha256,$JournalId)
    $result=@{mode=$Mode;address=$Address;manifest=$ManifestSha256;updates=$UpdateJournals;command=$CommandId;previous=$PreviousSchemaSha256;next=$NextSchemaSha256;journal=$JournalId}
    [IO.File]::WriteAllText((Join-Path 'FIXTURE' 'operation.json'),($result | ConvertTo-Json))
    if(Test-Path -LiteralPath (Join-Path 'FIXTURE' 'fail.marker')){throw 'Synthetic uncertain controller result'}
    return @{disabledVerified=$true}
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostReportMaintenance.ps1'),$helpers)
        $entry=Join-Path $service 'Set-UpCompanionReports.ps1';$lockPath=Join-Path $root 'admin/gateway/operation.lock';$operation=Join-Path $root 'operation.json'
        $arguments=@{Mode='Upgrade';ExpectedAddress='192.0.2.98';ManifestSha256=('B'*64);UpdateJournals=@('retained-update-proof');
            CommandId=[guid]::NewGuid().ToString('D');PreviousSchemaSha256=('a'*64);NextSchemaSha256=('b'*64);JournalId=[guid]::NewGuid().ToString('N')}
    }
    It 'passes the exact protected intent under an exclusive lock: <mode>' -TestCases @(@{mode='Upgrade'},@{mode='Reconcile'},@{mode='reconcile'}) {
        param($mode)
        $arguments.Mode=$mode;$null=& $entry @arguments
        $result=Get-Content -LiteralPath $operation -Raw | ConvertFrom-Json
        $result.mode | Should Be $mode;$result.command | Should Be $arguments.CommandId;$result.journal | Should Be $arguments.JournalId
        @($result.updates).Count | Should Be 1;$result.updates[0] | Should Be 'retained-update-proof'
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$handle.Dispose()
    }
    It 'excludes competing lifecycle work before invoking the controller' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try{{ & $entry @arguments } | Should Throw;(Test-Path -LiteralPath $operation) | Should Be $false}finally{$handle.Dispose()}
    }
    It 'rejects invalid authority before creating the lock: <fault>' -TestCases @(
        @{fault='mode'},@{fault='command'},@{fault='journal'},@{fault='schema'},@{fault='manifest'}
    ) {
        param($fault)
        switch -CaseSensitive ($fault){
            'mode' {$arguments.Mode='Retry'} 'command' {$arguments.CommandId='../other'} 'journal' {$arguments.JournalId='../other'}
            'schema' {$arguments.NextSchemaSha256=$arguments.PreviousSchemaSha256} 'manifest' {$arguments.ManifestSha256='A'*64}
        }
        { & $entry @arguments } | Should Throw
        (Test-Path -LiteralPath $operation) | Should Be $false;(Test-Path -LiteralPath $lockPath) | Should Be $false
    }
    It 'releases the lock after an uncertain controller result without another call' {
        [IO.File]::WriteAllText((Join-Path $root 'fail.marker'),'retain failure')
        { & $entry @arguments } | Should Throw 'uncertain'
        (Test-Path -LiteralPath $operation) | Should Be $true
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$handle.Dispose()
    }
}
