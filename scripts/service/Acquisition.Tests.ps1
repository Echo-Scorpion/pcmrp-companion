# Synthetic file receipts with a substituted Windows scheduler/control boundary.
# Real exclusive file locks prove the task starts only after host lock release.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostInstallation','HostSourceRetention','HostAcquisition')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
$script:acquisitionOpenLock=(Get-Command Open-CompanionReaderLock).ScriptBlock

Describe 'Companion maintained source acquisition' {
    BeforeEach {
        $parent=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $parent 'Companion'; $readerRoot=Join-Path $parent 'PCMRPSourceReader'
        $captures=Join-Path $readerRoot 'captures'
        foreach ($path in @((Join-Path $root 'admin'),(Join-Path $root 'backend'),$captures)) { $null=New-Item -ItemType Directory -Path $path -Force }
        $ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        foreach ($pair in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $pair[0]),$ids[$pair[1]])
        }
        $owner=@{root=$root;ids=$ids}
        Write-PilotNewJson (Join-Path $readerRoot 'reader.json') @{schema='pcmrp-source-reader-1';instanceId=$ids.source;sid='S-1-5-21-1-2-3-1001';host='FIXTURE';source='\\fixture\synthetic\dbf'}
        foreach ($name in @('Reader.exe','Set-UpSourceReader.ps1','HostPackage.ps1','HostSecurity.ps1')) {
            [IO.File]::WriteAllText((Join-Path $readerRoot $name),'# synthetic control, never executed')
        }
        $controlPins=@{}
        foreach ($name in @('Reader.exe','reader.json','Set-UpSourceReader.ps1','HostPackage.ps1','HostSecurity.ps1')) {
            $controlPins[$name]=(Get-FileHash -LiteralPath (Join-Path $readerRoot $name)).Hash
        }
        Write-PilotNewJson (Join-Path $readerRoot 'enrollment.json') @{schema='pcmrp-source-installation-1';instanceId=$ids.source;files=$controlPins}
        [IO.File]::WriteAllText((Join-Path $captures 'reader.lock'),'')
        Write-PilotNewJson (Join-Path $root 'admin/source-reader.json') @{schema='companion-source-reader-1';instanceId=$ids.app;sourceInstanceId=$ids.source;
            configurationSha256=(Get-FileHash -LiteralPath (Join-Path $readerRoot 'reader.json')).Hash.ToLowerInvariant();
            enrollmentSha256=(Get-FileHash -LiteralPath (Join-Path $readerRoot 'enrollment.json')).Hash.ToLowerInvariant();
            setupSha256=(Get-FileHash -LiteralPath (Join-Path $readerRoot 'Set-UpSourceReader.ps1')).Hash.ToLowerInvariant()}
        $request=[guid]::NewGuid().ToString('N')
        $journal=Join-Path $root ('admin/source-acquisitions/'+$request)
        $script:acquisitionCaptures=$captures; $script:acquisitionSource=$ids.source
        $script:acquisitionFault=''; $script:acquisitionRunCount=0; $script:acquisitionStopUnverified=$false
        $script:acquisitionPolls=0; $script:acquisitionLockCount=0
        $script:acquisitionTask=[pscustomobject]@{Enabled=$false;LastTaskResult=0}
        $script:acquisitionTask | Add-Member ScriptMethod GetInstances {
            param($flags)
            if ($script:acquisitionPolls -gt 0) { $script:acquisitionPolls--; return @(1) }
            return @()
        }
        $script:acquisitionTask | Add-Member ScriptMethod Run {
            param($arguments)
            $script:acquisitionRunCount++
            $held=[IO.FileStream]::new((Join-Path $script:acquisitionCaptures 'reader.lock'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
            try {
                if ($script:acquisitionFault -eq 'run') { throw 'Synthetic run failure' }
                if ($script:acquisitionFault -eq 'result') { $this.LastTaskResult=40; return }
                if ($script:acquisitionFault -eq 'poll') { $script:acquisitionPolls=2 }
                $capture=[guid]::NewGuid().ToString('N')
                $directory=Join-Path $script:acquisitionCaptures $capture; $null=New-Item -ItemType Directory -Path $directory
                $files=@(foreach ($name in @('PARTMAST.DBF','BOM.DBF','SALES.DBF','PURCHASE.DBF')) {
                    $path=Join-Path $directory $name; [IO.File]::WriteAllText($path,('synthetic '+$name))
                    @{name=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash;lastWriteUtcTicks=639270019445714197L}
                })
                if ($script:acquisitionFault -ne 'incomplete') {
                    Write-PilotNewJson (Join-Path $directory 'complete.json') @{schema='pcmrp-source-capture-2';instanceId=$script:acquisitionSource;captureId=$capture;files=$files}
                }
                if ($script:acquisitionFault -eq 'extra') { [IO.File]::WriteAllText((Join-Path $script:acquisitionCaptures ('failure-'+[guid]::NewGuid().ToString('N')+'.json')),'{}') }
            } finally { $held.Dispose() }
        }
        Mock Get-CompanionReaderTask { $script:acquisitionTask }
        Mock Invoke-CompanionReaderControl {
            if ($Mode -eq 'Disable' -and $script:acquisitionFault -eq 'disable') { throw 'Synthetic disable failure' }
            if ($Mode -eq 'Disable' -and -not $script:acquisitionStopUnverified) { $script:acquisitionTask.Enabled=$false }
            [pscustomobject]@{taskRegistered=$true;instanceId=$script:acquisitionSource;enabled=$script:acquisitionTask.Enabled;running=0}
        }
        Mock New-PilotDirectory { if (Test-Path -LiteralPath $Path) { throw 'Existing claim' }; $null=New-Item -ItemType Directory -Path $Path }
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotTreeAccess {}
        Mock Open-CompanionReaderLock {
            $script:acquisitionLockCount++
            if ($script:acquisitionFault -eq 'postLock' -and $script:acquisitionLockCount -eq 2) { throw 'Synthetic post-shutdown lock conflict' }
            & $script:acquisitionOpenLock $Reader
        }
    }
    It 'runs only the enrolled reader once, verifies shutdown, and retains a complete fresh capture' {
        $result=Invoke-CompanionSourceAcquisition $owner $request
        $result.readerDisabled | Should Be $true; $result.sourceInstanceId | Should Be $ids.source
        $script:acquisitionTask.Enabled | Should Be $false; $script:acquisitionRunCount | Should Be 1
        Test-Path -LiteralPath (Join-Path $journal 'reader-stopped.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'acquired.json') | Should Be $true
        (Read-CompanionWorkingCapture (Join-Path $captures $result.captureId) $ids.source $result.captureId $result.receiptSha256).files.Count | Should Be 5
        (Read-CompanionSourceAcquisition $owner $request (Read-CompanionSourceReader $owner)).captureId | Should Be $result.captureId
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'retained work'
        $script:acquisitionRunCount | Should Be 1
    }
    It 'refuses changed pinned reader <name> before any control execution' -TestCases @(@{name='reader.json'},@{name='enrollment.json'},@{name='Set-UpSourceReader.ps1'},@{name='HostPackage.ps1'},@{name='HostSecurity.ps1'},@{name='Reader.exe'}) {
        param($name)
        [IO.File]::AppendAllText((Join-Path $readerRoot $name),'changed')
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'control changed'
        $script:acquisitionRunCount | Should Be 0
        Assert-MockCalled Invoke-CompanionReaderControl -Exactly 0 -Scope It
    }
    It 'refuses retained success with missing or contradictory intent: <fault>' -TestCases @(
        @{fault='missing'},@{fault='instanceId'},@{fault='sourceInstanceId'},@{fault='requestId'},@{fault='configurationSha256'},
        @{fault='oldCapture'},@{fault='scalar'},@{fault='duplicate'},@{fault='traversal'},@{fault='oversized'}
    ) {
        param($fault)
        $result=Invoke-CompanionSourceAcquisition $owner $request
        $path=Join-Path $journal 'intent.json'
        $intent=Read-PilotJson $path
        if ($fault -eq 'missing') { Remove-Item -LiteralPath $path }
        else {
            switch ($fault) {
                'oldCapture' { $intent.before=@('reader.lock',$result.captureId) }
                'scalar' { $intent.before='reader.lock' }
                'duplicate' { $intent.before=@('reader.lock','reader.lock') }
                'traversal' { $intent.before=@('reader.lock','../other') }
                'oversized' { $intent.before=@('reader.lock')*257 }
                default { $intent.$fault='different' }
            }
            [IO.File]::WriteAllText($path,($intent | ConvertTo-Json -Depth 8))
        }
        { Read-CompanionSourceAcquisition $owner $request (Read-CompanionSourceReader $owner) } | Should Throw
        Test-Path -LiteralPath (Join-Path $journal 'acquired.json') | Should Be $true
        $script:acquisitionRunCount | Should Be 1
    }
    It 'refuses an enabled reader or occupied reader lock' {
        $script:acquisitionTask.Enabled=$true
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'disabled'
        $script:acquisitionTask.Enabled=$false
        $held=[IO.FileStream]::new((Join-Path $captures 'reader.lock'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw } finally { $held.Dispose() }
        $script:acquisitionRunCount | Should Be 0
        Test-Path -LiteralPath $journal | Should Be $false
    }
    It 'waits for running task instances to finish before admitting captured bytes' {
        $script:acquisitionFault='poll'
        (Invoke-CompanionSourceAcquisition $owner $request).readerDisabled | Should Be $true
        $script:acquisitionPolls | Should Be 0
        $script:acquisitionRunCount | Should Be 1
    }
    It 'disables the task and retains failed invocation <fault> without success or retry' -TestCases @(@{fault='run'},@{fault='result'}) {
        param($fault)
        $script:acquisitionFault=$fault
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'failed or cleanup'
        $script:acquisitionTask.Enabled | Should Be $false
        Test-Path -LiteralPath (Join-Path $journal 'failed.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'acquired.json') | Should Be $false
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'retained work'
        $script:acquisitionRunCount | Should Be 1
    }
    It 'cannot accept a complete capture when task shutdown is unverified' {
        $script:acquisitionStopUnverified=$true
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'cleanup is unverified'
        Test-Path -LiteralPath (Join-Path $journal 'acquired.json') | Should Be $false
        Test-Path -LiteralPath (Join-Path $journal 'reader-stopped.json') | Should Be $false
    }
    It 'retains acquisition evidence when Disable throws or the post-shutdown lock is unavailable: <fault>' -TestCases @(@{fault='disable'},@{fault='postLock'}) {
        param($fault)
        $script:acquisitionFault=$fault
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw
        Assert-MockCalled Invoke-CompanionReaderControl -Exactly 1 -Scope It -ParameterFilter { $Mode -eq 'Disable' }
        Test-Path -LiteralPath (Join-Path $journal 'acquired.json') | Should Be $false
        Test-Path -LiteralPath (Join-Path $journal 'intent.json') | Should Be $true
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw
        $script:acquisitionRunCount | Should Be 1
    }
    It 'retains ambiguous or incomplete new files without creating acquisition success: <fault>' -TestCases @(@{fault='extra'},@{fault='incomplete'}) {
        param($fault)
        $script:acquisitionFault=$fault
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw
        $script:acquisitionTask.Enabled | Should Be $false
        Test-Path -LiteralPath (Join-Path $journal 'reader-stopped.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'acquired.json') | Should Be $false
        (Get-ChildItem -LiteralPath $captures -Directory).Count | Should Be 1
        { Invoke-CompanionSourceAcquisition $owner $request } | Should Throw 'retained work'
    }
    It 'preserves existing failed-launch evidence and refuses unexpected members' {
        $failure=Join-Path $captures ('failure-'+[guid]::NewGuid().ToString('N')+'.json')
        [IO.File]::WriteAllText($failure,'retained failure')
        $null=Invoke-CompanionSourceAcquisition $owner $request
        [IO.File]::ReadAllText($failure) | Should Be 'retained failure'
        [IO.File]::WriteAllText((Join-Path $captures 'unexpected'),'retained')
        { Invoke-CompanionSourceAcquisition $owner ([guid]::NewGuid().ToString('N')) } | Should Throw 'Unexpected reader'
        $script:acquisitionRunCount | Should Be 1
    }
}
