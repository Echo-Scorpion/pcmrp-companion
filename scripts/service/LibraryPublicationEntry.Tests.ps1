# Exercise the actual protected entry and existing lifecycle lock, with inert
# imported owners. These checks never acquire, publish or start a real service.
Describe 'Library publication entry and exclusive lifecycle lock' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach ($directory in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'),(Join-Path $root 'library'))) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Publish-CompanionLibraryGeneration.ps1') -Destination $service
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
            'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind',
            'HostLibraryCredential','HostLibraryAcquisition','HostLibraryCommand')) {
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Read-CompanionInstalledIdentity { @{root='FIXTURE'} }
function Read-CompanionInstalledOwner($Address,$Manifest) { @{root='FIXTURE';address=$Address;state=@{packageIdentity=$Manifest}} }
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile { if(-not(Test-Path -LiteralPath $args[0])){throw 'Missing owned file'} }
function Assert-PilotUuid($Value,$Format) { if($Value -cnotmatch '\A[a-f0-9]{32}\z' -or $Value -ceq ('0'*32)){throw 'Invalid attempt'} }
function Assert-CompanionLibraryDigest($Value) { if($Value -cnotmatch '\A[a-f0-9]{64}\z'){throw 'Invalid pin'} }
function Read-CompanionLibraryWorker($Owner,$Journals) { @{journals=$Journals} }
function Read-PilotRuntimeJson { @{generation_id=('c'*64)} }
function Read-CompanionLibraryCandidate { @{pdfCount=1;pdfBytes=17} }
function Read-CompanionLibraryNativePublication {}
function Read-CompanionLibraryPublicationHistory {}
function Publish-CompanionLibraryGeneration($Owner,$Worker,$Attempt,$Request,$Generation,$Previous) {
    $result=@{address=$Owner.address;manifest=$Owner.state.packageIdentity;journals=$Worker.journals;
        attempt=$Attempt;request=$Request;generation=$Generation;previous=$Previous;published=$true}
    [IO.File]::WriteAllText('FIXTURE/result.json',($result|ConvertTo-Json))
    return $result
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostLibraryPublication.ps1'),$helpers)
        $entry=Join-Path $service 'Publish-CompanionLibraryGeneration.ps1'
        $lockPath=Join-Path $root 'admin/gateway/operation.lock';[IO.File]::WriteAllText($lockPath,'')
        $attempt=[guid]::NewGuid().ToString('N')
        $arguments=@{ExpectedAddress='192.0.2.98';ManifestSha256=('A'*64);UpdateJournals=@('reviewed-update');
            Attempt=$attempt;RequestSha256=('b'*64);GenerationId=('d'*64);ExpectedGeneration=('c'*64)}
    }
    It 'dispatches exact publication pins and releases the existing lock' {
        $result=(& $entry -Mode Publish @arguments)|ConvertFrom-Json
        $result.address | Should Be '192.0.2.98'
        $result.manifest | Should Be ('A'*64)
        $result.attempt | Should Be $attempt
        $result.request | Should Be ('b'*64)
        $result.generation | Should Be ('d'*64)
        $result.previous | Should Be ('c'*64)
        $result.journals[0] | Should Be 'reviewed-update'
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        $handle.Dispose()
    }
    It 'inspects the fixed candidate without creating publication state' {
        $before=@(Get-ChildItem -LiteralPath $root -File -Recurse).Count
        $result=(& $entry -Mode Inspect @arguments)|ConvertFrom-Json
        $result.mutation | Should Be $false
        $result.published | Should Be $false
        $result.publicationVerificationRequired | Should Be $true
        @(Get-ChildItem -LiteralPath $root -File -Recurse).Count | Should Be $before
    }
    It 'refuses concurrent lifecycle work without dispatch' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            { & $entry -Mode Publish @arguments } | Should Throw
            (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
        } finally { $handle.Dispose() }
    }
    It 'does not recreate a missing enrollment lock' {
        Remove-Item -LiteralPath $lockPath
        { & $entry -Mode Inspect @arguments } | Should Throw 'Missing owned file'
        (Test-Path -LiteralPath $lockPath) | Should Be $false
    }
    It 'refuses unknown modes and malformed exact pins before dispatch' {
        { & $entry -Mode Start @arguments } | Should Throw
        $arguments.Attempt='../other'
        { & $entry -Mode Publish @arguments } | Should Throw 'Invalid attempt'
        $arguments.Attempt=$attempt;$arguments.GenerationId='false'
        { & $entry -Mode Publish @arguments } | Should Throw 'Invalid pin'
        (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
    }
}
