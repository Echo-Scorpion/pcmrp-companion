# Exercise the actual entry and file lock with inert imported owners.
Describe 'Library command entry and exclusive lifecycle lock' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach ($directory in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Set-UpCompanionLibraryCommand.ps1') -Destination $service
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
            'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind',
            'HostLibraryCredential','HostLibraryAcquisition')) {
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Read-CompanionInstalledIdentity { @{root='FIXTURE'} }
function Read-CompanionInstalledOwner($Address,$Manifest) { @{root='FIXTURE';address=$Address;state=@{packageIdentity=$Manifest}} }
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile { if(-not(Test-Path -LiteralPath $args[0])){throw 'Missing owned file'} }
function Assert-PilotUuid($Value,$Format) { if($Value -cnotmatch '\A[a-f0-9]{32}\z' -or $Value -ceq ('0'*32)){throw 'Invalid attempt'} }
function Read-CompanionLibraryWorker($Owner,$Journals) {
    @{configurationSha256=('b'*64);template=@{resource_id='11111111-1111-4111-8111-111111111111'};journals=$Journals}
}
function Save-TestLibraryDispatch($Mode,$Owner,$Worker,$Attempt) {
    $value=@{mode=$Mode;address=$Owner.address;manifest=$Owner.state.packageIdentity;attempt=$Attempt;journals=$Worker.journals}
    [IO.File]::WriteAllText('FIXTURE/result.json',($value|ConvertTo-Json))
    return $value
}
function Submit-CompanionLibraryCommand($Owner,$Worker,$Attempt) { Save-TestLibraryDispatch 'submit' $Owner $Worker $Attempt }
function Read-CompanionLibraryCommandStatus($Owner,$Worker,$Attempt) { Save-TestLibraryDispatch 'status' $Owner $Worker $Attempt }
function Retire-CompanionLibraryCommand($Owner,$Worker,$Attempt) { Save-TestLibraryDispatch 'retire' $Owner $Worker $Attempt }
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostLibraryCommand.ps1'),$helpers)
        $entry=Join-Path $service 'Set-UpCompanionLibraryCommand.ps1'
        $lockPath=Join-Path $root 'admin/gateway/operation.lock'
        [IO.File]::WriteAllText($lockPath,'')
        $attempt=[guid]::NewGuid().ToString('N')
        $arguments=@{ExpectedAddress='192.0.2.98';ManifestSha256=('A'*64);UpdateJournals=@('reviewed-update')}
    }
    foreach ($mode in @('Submit','Status','Retire','submit','status','retire')) {
        It "routes $mode through bound admission and releases the existing lock" {
            $null=& $entry -Mode $mode -Attempt $attempt @arguments
            $result=Get-Content -LiteralPath (Join-Path $root 'result.json') -Raw|ConvertFrom-Json
            $result.mode | Should Be $mode.ToLowerInvariant()
            $result.address | Should Be '192.0.2.98'
            $result.manifest | Should Be ('A'*64)
            $result.attempt | Should Be $attempt
            $result.journals[0] | Should Be 'reviewed-update'
            $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
            $handle.Dispose()
        }
    }
    It 'inspects without issuing work or creating files' {
        $before=@(Get-ChildItem -LiteralPath $root -File -Recurse).Count
        $result=(& $entry -Mode Inspect @arguments)|ConvertFrom-Json
        $result.mutation | Should Be $false
        $result.configurationSha256 | Should Be ('b'*64)
        @(Get-ChildItem -LiteralPath $root -File -Recurse).Count | Should Be $before
    }
    It 'refuses competing lifecycle work without dispatching an operation' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            { & $entry -Mode Submit -Attempt $attempt @arguments } | Should Throw
            (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
        } finally { $handle.Dispose() }
    }
    It 'does not recreate a missing enrollment lock' {
        Remove-Item -LiteralPath $lockPath
        { & $entry -Mode Inspect @arguments } | Should Throw 'Missing owned file'
        (Test-Path -LiteralPath $lockPath) | Should Be $false
    }
    It 'rejects unknown modes, malformed attempts and attempt-bearing inspection' {
        { & $entry -Mode Start -Attempt $attempt @arguments } | Should Throw
        { & $entry -Mode Submit -Attempt '../other' @arguments } | Should Throw 'Invalid attempt'
        { & $entry -Mode Inspect -Attempt $attempt @arguments } | Should Throw 'cannot select'
        (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
    }
}
