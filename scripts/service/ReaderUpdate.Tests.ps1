# Real temporary files, SHA pins, exclusive locks and atomic NTFS replacements.
# Scheduler, IIS and privileged permission boundaries are substituted.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostRuntime','HostInstallation','HostSourceRetention','HostAcquisition','HostGateway',
    'HostGatewayLifecycle','HostSourceCycle','HostReaderUpdate')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
$script:readerUpdateReplace=(Get-Command Replace-PilotUpdateFile).ScriptBlock

Describe 'Reader update shared lifecycle lock' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'admin/gateway') -Force
        $script:readerUpdateEntryLock=Join-Path $root 'admin/gateway/operation.lock'
        [IO.File]::WriteAllText($script:readerUpdateEntryLock,'')
        $script:readerUpdateEntryOwner=@{root=$root};$script:readerUpdateEntryFailure=$false
        Mock Read-CompanionInstalledIdentity { $script:readerUpdateEntryOwner }
        Mock Read-CompanionInstalledOwner {
            $null=({ $held=[IO.FileStream]::new($script:readerUpdateEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose() } | Should Throw)
            if ($script:readerUpdateEntryFailure) { throw 'Installed package differs' }
            $script:readerUpdateEntryOwner
        }
        Mock Assert-PilotDescriptor {}
        Mock Update-CompanionSourceReader { @{operationSucceeded=$true} }
        Mock Restore-CompanionReaderUpdate { $true }
    }
    It 'admits the installed owner under lock and dispatches <mode>' -TestCases @(@{mode='Apply'},@{mode='apply'},@{mode='Restore'},@{mode='restore'}) {
        param($mode)
        $result=Invoke-CompanionReaderUpdateCommand $mode '192.0.2.1' ('A'*64) 'candidate' ('B'*64) ([guid]::NewGuid().ToString('N'))
        if ($mode -eq 'Apply') { $result.operationSucceeded | Should Be $true } else { $result.restoredVerified | Should Be $true }
        Assert-MockCalled Read-CompanionInstalledOwner -Exactly 1 -Scope It
        $held=[IO.FileStream]::new($script:readerUpdateEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose()
    }
    It 'rejects a competing lifecycle operation or changed package before mutation' {
        $held=[IO.FileStream]::new($script:readerUpdateEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { Invoke-CompanionReaderUpdateCommand 'Apply' '192.0.2.1' ('A'*64) 'candidate' ('B'*64) ([guid]::NewGuid().ToString('N')) } | Should Throw } finally { $held.Dispose() }
        $script:readerUpdateEntryFailure=$true
        { Invoke-CompanionReaderUpdateCommand 'Apply' '192.0.2.1' ('A'*64) 'candidate' ('B'*64) ([guid]::NewGuid().ToString('N')) } | Should Throw 'package differs'
        Assert-MockCalled Update-CompanionSourceReader -Exactly 0 -Scope It
    }
}

Describe 'Stopped enrolled source reader replacement' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'Companion';$readerRoot=Join-Path $base 'PCMRPSourceReader'
        foreach ($path in @((Join-Path $root 'admin'),(Join-Path $root 'backend'),(Join-Path $readerRoot 'captures'))) {
            $null=New-Item -ItemType Directory -Path $path -Force
        }
        $ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D')}
        $owner=@{root=$root;ids=$ids}
        foreach ($pair in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $pair[0]),$ids[$pair[1]])
        }
        Write-PilotNewJson (Join-Path $readerRoot 'reader.json') @{schema='pcmrp-source-reader-1';instanceId=$ids.source;sid='S-1-5-21-1-2-3-1001';host='FIXTURE';source='\\fixture\synthetic\dbf'}
        $pins=@{}
        foreach ($name in @('Reader.exe','Set-UpSourceReader.ps1','HostPackage.ps1','HostSecurity.ps1')) {
            [IO.File]::WriteAllText((Join-Path $readerRoot $name),('synthetic old '+$name))
        }
        foreach ($name in @('Reader.exe','reader.json','Set-UpSourceReader.ps1','HostPackage.ps1','HostSecurity.ps1')) {
            $pins[$name]=(Get-FileHash -LiteralPath (Join-Path $readerRoot $name)).Hash
        }
        Write-PilotNewJson (Join-Path $readerRoot 'enrollment.json') @{schema='pcmrp-source-installation-1';instanceId=$ids.source;files=$pins}
        [IO.File]::WriteAllText((Join-Path $readerRoot 'captures/reader.lock'),'')
        [IO.File]::WriteAllText((Join-Path $readerRoot 'captures/retained-evidence'),'retained fixture')
        Write-PilotNewJson (Join-Path $root 'admin/source-reader.json') @{schema='companion-source-reader-1';instanceId=$ids.app;sourceInstanceId=$ids.source;
            configurationSha256=$pins.'reader.json'.ToLowerInvariant();
            enrollmentSha256=(Get-FileHash -LiteralPath (Join-Path $readerRoot 'enrollment.json')).Hash.ToLowerInvariant();
            setupSha256=$pins.'Set-UpSourceReader.ps1'.ToLowerInvariant()}
        $candidate=Join-Path $base 'Reader.next.exe';[IO.File]::WriteAllText($candidate,'synthetic new reader')
        $sha=(Get-FileHash -LiteralPath $candidate).Hash
        $request=[guid]::NewGuid().ToString('N');$journal=Join-Path $root ('admin/source-reader-updates/'+$request)
        $before=@{};foreach ($row in (Get-CompanionReaderUpdateTargets $owner)) { $before[$row.name]=(Get-FileHash -LiteralPath $row.path).Hash }
        $script:readerUpdateSource=$ids.source;$script:readerUpdateCalls=0;$script:readerUpdateFailure=0;$script:readerUpdateFailed=$false
        $script:readerUpdateConfig=Join-Path $readerRoot 'reader.json'
        $script:readerUpdateRunning=0;$script:readerUpdateGateway=$true;$script:readerUpdateCycle=$true;$script:readerUpdateFault=''
        $script:readerUpdateTask=[pscustomobject]@{Enabled=$false;Definition=[pscustomobject]@{XmlText='<synthetic-task/>'};Descriptor='synthetic-sddl'}
        $script:readerUpdateTask | Add-Member ScriptMethod GetInstances { param($flags); return @(for ($i=0;$i -lt $script:readerUpdateRunning;$i++) { 1 }) }
        $script:readerUpdateTask | Add-Member ScriptMethod GetSecurityDescriptor { param($flags); return $this.Descriptor }
        Mock Get-CompanionReaderTask { $script:readerUpdateTask }
        Mock Invoke-CompanionReaderControl {
            if ($Mode -ne 'Status') { throw 'Updater must not modify task registration or credentials.' }
            [pscustomobject]@{taskRegistered=$true;instanceId=$script:readerUpdateSource;enabled=$script:readerUpdateTask.Enabled;running=$script:readerUpdateRunning}
        }
        Mock Read-CompanionGatewayEnrollment { @{phase='disabled'} }
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$script:readerUpdateGateway} }
        Mock Read-CompanionSourceCycleState { if (-not $script:readerUpdateCycle) { throw 'Unfinished source work' }; @{} }
        Mock New-PilotDirectory { $null=New-Item -ItemType Directory -Path $Path -ErrorAction Stop }
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotTreeAccess {}
        Mock Replace-PilotUpdateFile {
            $script:readerUpdateCalls++
            if (-not $script:readerUpdateFailed -and $script:readerUpdateCalls -eq $script:readerUpdateFailure) {
                $script:readerUpdateFailed=$true
                switch ($script:readerUpdateFault) {
                    'external' { [IO.File]::WriteAllText($Target,'external administrator change') }
                    'task' { $script:readerUpdateTask.Definition.XmlText='<changed-task/>' }
                    'descriptor' { $script:readerUpdateTask.Descriptor='changed-sddl' }
                    'configuration' { [IO.File]::AppendAllText($script:readerUpdateConfig,'changed') }
                }
                throw 'Injected replacement interruption'
            }
            & $script:readerUpdateReplace $Source $Target $Before $After
        }
    }
    It 'updates only the reader and two pins without changing the task, configuration or retained captures' {
        $result=Update-CompanionSourceReader $owner $candidate $sha $request
        $result.operationSucceeded | Should Be $true
        $result.taskUnchanged | Should Be $true
        (Read-CompanionSourceReader $owner).configurationSha256 | Should Be $pins.'reader.json'.ToLowerInvariant()
        (Get-FileHash -LiteralPath (Join-Path $readerRoot 'Reader.exe')).Hash | Should Be $sha
        [IO.File]::ReadAllText((Join-Path $readerRoot 'captures/retained-evidence')) | Should Be 'retained fixture'
        $script:readerUpdateTask.Definition.XmlText | Should Be '<synthetic-task/>'
        $script:readerUpdateTask.Descriptor | Should Be 'synthetic-sddl'
        $script:readerUpdateTask.Enabled | Should Be $false
        foreach ($row in (Get-CompanionReaderUpdateTargets $owner)) { (Get-FileHash -LiteralPath (Join-Path $journal ($row.name+'.old'))).Hash | Should Be $before[$row.name] }
        Assert-MockCalled Invoke-CompanionReaderControl -Exactly 0 -Scope It -ParameterFilter { $Mode -ne 'Status' }
        { Update-CompanionSourceReader $owner $candidate $sha $request } | Should Throw
        { Restore-CompanionReaderUpdate $owner $request $sha } | Should Throw 'Completed'
    }
    It 'restores all three files after replacement <position> fails' -TestCases @(@{position=1},@{position=2},@{position=3}) {
        param($position)
        $script:readerUpdateFailure=$position
        $result=Update-CompanionSourceReader $owner $candidate $sha $request
        $result.operationSucceeded | Should Be $false;$result.restoredVerified | Should Be $true
        foreach ($row in (Get-CompanionReaderUpdateTargets $owner)) { (Get-FileHash -LiteralPath $row.path).Hash | Should Be $before[$row.name] }
        Test-Path -LiteralPath (Join-Path $journal 'complete.json') | Should Be $false
        Test-Path -LiteralPath (Join-Path $journal 'failed.json') | Should Be $true
        { Update-CompanionSourceReader $owner $candidate $sha $request } | Should Throw 'retained evidence'
    }
    It 'restores a retained mixed transition after a process interruption' {
        $script:readerUpdateFailure=2
        $null=Update-CompanionSourceReader $owner $candidate $sha $request
        $record=Read-PilotJson (Join-Path $journal 'prepared.json')
        # Recreate the bytes left by an abrupt exit after the first replacement.
        Copy-PilotUpdateFile (Join-Path $journal 'reader.new') (Join-Path $journal 'interrupt.replace') $sha
        & $script:readerUpdateReplace (Join-Path $journal 'interrupt.replace') $record.files[0].path $record.files[0].before $sha
        Restore-CompanionReaderUpdate $owner $request $sha | Should Be $true
        foreach ($row in (Get-CompanionReaderUpdateTargets $owner)) { (Get-FileHash -LiteralPath $row.path).Hash | Should Be $before[$row.name] }
    }
    It 'does not overwrite an external change or repair changed task settings: <fault>' -TestCases @(@{fault='external'},@{fault='task'},@{fault='descriptor'},@{fault='configuration'}) {
        param($fault)
        $script:readerUpdateFailure=2;$script:readerUpdateFault=$fault
        $result=Update-CompanionSourceReader $owner $candidate $sha $request
        $result.operationSucceeded | Should Be $false;$result.restoredVerified | Should Be $false
        $script:readerUpdateCalls | Should Be 2
        { Restore-CompanionReaderUpdate $owner $request $sha } | Should Throw
        $script:readerUpdateCalls | Should Be 2
    }
    It 'refuses unverified service shutdown, unfinished source work or a live reader: <fault>' -TestCases @(
        @{fault='gateway'},@{fault='cycle'},@{fault='enabled'},@{fault='running'}
    ) {
        param($fault)
        switch ($fault) {
            'gateway' { $script:readerUpdateGateway=$false }
            'cycle' { $script:readerUpdateCycle=$false }
            'enabled' { $script:readerUpdateTask.Enabled=$true }
            'running' { $script:readerUpdateRunning=1 }
        }
        { Update-CompanionSourceReader $owner $candidate $sha $request } | Should Throw
        $script:readerUpdateCalls | Should Be 0
        Test-Path -LiteralPath $journal | Should Be $false
    }
    It 'refuses competing capture lock before creating an update journal' {
        $held=Open-CompanionReaderLock (Read-CompanionSourceReader $owner)
        try { { Update-CompanionSourceReader $owner $candidate $sha $request } | Should Throw } finally { $held.Dispose() }
        Test-Path -LiteralPath $journal | Should Be $false
    }
    It 'refuses changed candidate or bound controls before replacing anything: <name>' -TestCases @(
        @{name='candidate'},@{name='Reader.exe'},@{name='enrollment.json'},@{name='reader.json'}
    ) {
        param($name)
        $path=if ($name -eq 'candidate') { $candidate } else { Join-Path $readerRoot $name }
        [IO.File]::AppendAllText($path,'changed')
        { Update-CompanionSourceReader $owner $candidate $sha $request } | Should Throw
        $script:readerUpdateCalls | Should Be 0
    }
    It 'rejects modified retained restoration evidence before writing: <fault>' -TestCases @(
        @{fault='backup'},@{fault='target'},@{fault='configuration'},@{fault='identity'},@{fault='pin'}
    ) {
        param($fault)
        $script:readerUpdateFailure=2;$null=Update-CompanionSourceReader $owner $candidate $sha $request
        $calls=$script:readerUpdateCalls
        $path=Join-Path $journal 'prepared.json';$record=Read-PilotJson $path
        switch ($fault) {
            'backup' { [IO.File]::AppendAllText((Join-Path $journal 'binding.old'),'changed') }
            'target' { $record.files[2].path=$candidate }
            'configuration' { [IO.File]::AppendAllText((Join-Path $readerRoot 'reader.json'),'changed') }
            'identity' { $record.sourceInstanceId=[guid]::NewGuid().ToString('D') }
            'pin' { $sha='A'*64 }
        }
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        { Restore-CompanionReaderUpdate $owner $request $sha } | Should Throw
        $script:readerUpdateCalls | Should Be $calls
    }
}
