# Real lifecycle lock; task and installed-package owners are separately tested.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostRuntime','HostGateway','HostGatewayLifecycle','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind','HostSourceSchedule')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Describe 'Source schedule command admission' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'admin/gateway') -Force
        $script:scheduleEntryLock=Join-Path $root 'admin/gateway/operation.lock'
        [IO.File]::WriteAllText($script:scheduleEntryLock,'')
        $script:scheduleEntryOwner=@{root=$root};$script:scheduleEntryFail=$false
        Mock Assert-PilotDescriptor {}
        Mock Read-CompanionInstalledIdentity { $script:scheduleEntryOwner }
        Mock Read-CompanionInstalledOwner {
            $null=({ $held=[IO.FileStream]::new($script:scheduleEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose() } | Should Throw)
            if ($script:scheduleEntryFail) {throw 'Changed installed owner'}
            $script:scheduleEntryOwner
        }
        Mock Install-CompanionSourceSchedule { @{mode='install';runner=$Runner;sha=$RunnerSha256} }
        Mock Enable-CompanionSourceSchedule { @{mode='enable'} }
        Mock New-CompanionScheduleRebind { @{mode='rebind'} }
        Mock Complete-CompanionScheduleRebind { @{mode='resumerebind'} }
        Mock Disable-CompanionSourceSchedule { @{mode='disable'} }
        Mock Invoke-CompanionSourceScheduleTick {
            # Tick must leave this lock available for the source command itself.
            $held=[IO.FileStream]::new($script:scheduleEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose()
            @{mode='tick'}
        }
    }
    It 'holds the shared lock through full installed admission: <mode>' -TestCases @(@{mode='Install'},@{mode='Enable'},@{mode='Rebind'},@{mode='ResumeRebind'}) {
        param($mode)
        (Invoke-CompanionSourceScheduleCommand $mode '192.0.2.98' ('A'*64) 'fixture-runner' ('B'*64)).mode | Should Be $mode.ToLowerInvariant()
        Assert-MockCalled Read-CompanionInstalledOwner -Exactly 1 -Scope It
        $held=[IO.FileStream]::new($script:scheduleEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose()
    }
    It 'does not register or enable during lifecycle contention: <mode>' -TestCases @(@{mode='Install'},@{mode='Enable'},@{mode='Rebind'},@{mode='ResumeRebind'}) {
        param($mode)
        $held=[IO.FileStream]::new($script:scheduleEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { Invoke-CompanionSourceScheduleCommand $mode '192.0.2.98' ('A'*64) } | Should Throw } finally { $held.Dispose() }
        Assert-MockCalled Install-CompanionSourceSchedule -Exactly 0 -Scope It
        Assert-MockCalled Enable-CompanionSourceSchedule -Exactly 0 -Scope It
        Assert-MockCalled New-CompanionScheduleRebind -Exactly 0 -Scope It
        Assert-MockCalled Complete-CompanionScheduleRebind -Exactly 0 -Scope It
        Assert-MockCalled Read-CompanionInstalledOwner -Exactly 0 -Scope It
    }
    It 'withdraws future triggers while an active cycle retains the shared lock' {
        $held=[IO.FileStream]::new($script:scheduleEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { (Invoke-CompanionSourceScheduleCommand 'Disable' '192.0.2.98' ('A'*64)).mode | Should Be 'disable' } finally { $held.Dispose() }
        Assert-MockCalled Disable-CompanionSourceSchedule -Exactly 1 -Scope It
    }
    It 'leaves scheduled lifecycle admission to the maintained source command' {
        (Invoke-CompanionSourceScheduleCommand 'Tick' '192.0.2.98' ('A'*64)).mode | Should Be 'tick'
        Assert-MockCalled Read-CompanionInstalledOwner -Exactly 0 -Scope It
    }
    It 'refuses changed installed ownership before activation and releases its lock' {
        $script:scheduleEntryFail=$true
        { Invoke-CompanionSourceScheduleCommand 'Enable' '192.0.2.98' ('A'*64) } | Should Throw 'Changed installed owner'
        Assert-MockCalled Enable-CompanionSourceSchedule -Exactly 0 -Scope It
        $held=[IO.FileStream]::new($script:scheduleEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose()
    }
    It 'rejects an unknown mode before reading or changing any installation' {
        { Invoke-CompanionSourceScheduleCommand 'Restart' '192.0.2.98' ('A'*64) } | Should Throw 'Unknown'
        Assert-MockCalled Read-CompanionInstalledIdentity -Exactly 0 -Scope It
    }
}
