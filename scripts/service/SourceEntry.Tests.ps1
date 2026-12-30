# Real operation lock shared with gateway/service control. Full installed-package
# admission and the separately tested source owners are substituted.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostGateway','HostGatewayLifecycle','HostRefresh','HostSourceCycle','HostSourceFailure',
    'HostSourceObservation','HostSourceScheduleRebind','HostSourceSchedule')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
Describe 'Companion source command admission' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $directory=Join-Path $root 'admin/gateway'; $null=New-Item -ItemType Directory -Path $directory -Force
        $script:sourceEntryLock=Join-Path $directory 'operation.lock'; [IO.File]::WriteAllText($script:sourceEntryLock,'')
        $script:sourceEntryOwner=@{root=$root}; $script:sourceEntryFail=$false
        Mock Read-CompanionInstalledIdentity { $script:sourceEntryOwner }
        Mock Read-CompanionInstalledOwner {
            $null=({ $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose() } | Should Throw)
            if ($script:sourceEntryFail) { throw 'Installed payload differs' }
            $script:sourceEntryOwner
        }
        Mock Assert-PilotDescriptor {}
        $script:sourceEntryGatewayPhase='disabled';$script:sourceEntryReady=$false;$script:sourceEntryDisabled=$true
        Mock Read-CompanionGatewayEnrollment { @{phase=$script:sourceEntryGatewayPhase} }
        Mock Read-CompanionGatewayStatus { @{readyVerified=$script:sourceEntryReady;disabledVerified=$script:sourceEntryDisabled} }
        Mock Read-CompanionSourceCycleState { @{state=@{kind='status'}} }
        Mock Invoke-CompanionSourceCycle {
            Assert-PilotUuid $Request 'N'
            @{kind='refresh';request=$Request}
        }
        Mock Retire-CompanionStoppedRefresh { @{kind='retire'} }
        $script:sourceRestartFails=$false
        Mock Assert-CompanionSourceRestart {
            $null=({ $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose() } | Should Throw)
            if ($script:sourceRestartFails) { throw 'Retirement incomplete' }
        }
        Mock Start-CompanionGateway { @{kind='start'} }
        Mock Archive-CompanionFailedAcquisition {
            $null=({ $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose() } | Should Throw)
            @{kind='archive';request=$Request}
        }
    }
    It 'dispatches only after taking the shared operation lock: <mode>' -TestCases @(
        @{mode='Status'},@{mode='Refresh'},@{mode='Retire'},@{mode='refresh'},@{mode='Start'}
    ) {
        param($mode)
        (Invoke-CompanionSourceCommand $mode '192.0.2.1' ('A'*64)).kind | Should Be $mode.ToLowerInvariant()
        Assert-MockCalled Read-CompanionInstalledOwner -Exactly 1 -Scope It
        $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose()
    }
    It 'retains a caller-selected request identity' {
        $request=[guid]::NewGuid().ToString('N')
        (Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) $request).request | Should Be $request
    }
    It 'skips an occupied lifecycle lock only for scheduled refresh without admitting or mutating the package' {
        $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            (Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled).reason | Should Be 'lifecycle-busy'
            { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) } | Should Throw
        } finally { $held.Dispose() }
        Assert-MockCalled Read-CompanionInstalledOwner -Exactly 0 -Scope It
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'skips a verified disabled backend without starting it or acquiring a source' {
        (Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled).reason | Should Be 'backend-disabled'
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
        Assert-MockCalled Start-CompanionGateway -Exactly 0 -Scope It
    }
    It 'rejects unhealthy scheduled admission with the bounded reason <reason>' -TestCases @(
        @{reason='iis-layout';code='iis-layout'},@{reason='iis-tls-binding';code='iis-tls-binding'},
        @{reason='gateway-status';code='synthetic private path and connection details'},
        @{reason='gateway-phase';code=''},@{reason='database-readiness';code=''},@{reason='app-readiness';code=''},
        @{reason='iis-site-state';code=''},@{reason='iis-pool-state';code=''},
        @{reason='firewall-admission';code=''},@{reason='firewall-block';code=''}
    ) {
        param($reason,$code)
        $script:sourceEntryGatewayPhase=if ($reason -ceq 'gateway-phase') { 'starting' } else { 'ready' }
        $script:observedHealth=@{readyVerified=$false;errors=@();ready=@{app=@{};database=@{}};
            iis=@{siteState='Started';poolState='Started';publicAdmitted=$true;blockEffective=$true}}
        if ($code) {$script:observedHealth.errors=@($code)}
        switch ($reason) {
            'app-readiness' {$script:observedHealth.ready.Remove('app')}
            'database-readiness' {$script:observedHealth.ready.Remove('database')}
            'iis-site-state' {$script:observedHealth.iis.siteState='Stopped'}
            'iis-pool-state' {$script:observedHealth.iis.poolState='Stopped'}
            'firewall-admission' {$script:observedHealth.iis.publicAdmitted=$false}
            'firewall-block' {$script:observedHealth.iis.blockEffective=$false}
        }
        Mock Read-CompanionGatewayStatus { $script:observedHealth }
        $message=try { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled; 'unexpected success' }
            catch { $_.Exception.Message }
        $message | Should Be ('Scheduled source refresh requires verified backend readiness ('+$reason+').')
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'keeps unverified enrollment and native status errors out of scheduler failures' {
        Mock Read-CompanionGatewayStatus { throw 'synthetic private native diagnostics' }
        $message=try { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled } catch { $_.Exception.Message }
        $message | Should Be 'Scheduled source refresh requires verified backend readiness (gateway-status).'
        Mock Read-CompanionGatewayEnrollment { throw 'synthetic private enrollment details' }
        $message=try { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled } catch { $_.Exception.Message }
        $message | Should Be 'Scheduled source refresh requires verified backend readiness (gateway-enrollment).'
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'pauses the exact enrolled task and retains only bounded categories for a failed readiness tick' {
        $script:sourceEntryOwner.ids=@{app=[guid]::NewGuid().ToString('D')}
        $script:sourceEntryOwner.state=@{address='192.0.2.1';packageIdentity='A'*64}
        $scheduleDirectory=Join-Path $script:sourceEntryOwner.root 'admin/source-schedule'
        $null=New-Item -ItemType Directory -Path $scheduleDirectory
        $script:syntheticSchedule=@{directory=$scheduleDirectory;task=@{Enabled=$true}}
        Mock Read-CompanionSourceSchedule { $script:syntheticSchedule }
        Mock Read-CompanionSourceScheduleTaskOwner { $script:syntheticSchedule }
        Mock Assert-CompanionScheduleRebindsComplete {}
        Mock Assert-PilotTreeAccess {}
        Mock Sync-CompanionSourceCheckStatus {}
        $script:sourceEntryGatewayPhase='ready'
        Mock Read-CompanionGatewayStatus {
            @{readyVerified=$false;errors=@('iis-layout','synthetic secret not for evidence','database-readiness')}
        }
        { Invoke-CompanionSourceScheduleTick $script:sourceEntryOwner } | Should Throw 'retained evidence'
        $record=Read-PilotRuntimeJson (Join-Path $scheduleDirectory 'failure.json')
        $record.error | Should Be 'Scheduled source refresh requires verified backend readiness (iis-layout, database-readiness, gateway-status).'
        $record.operation | Should Be 'tick'
        $record.instanceId | Should Be $script:sourceEntryOwner.ids.app
        $script:syntheticSchedule.task.Enabled | Should Be $false
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'admits a scheduled refresh through the same maintained source owner when ready' {
        $script:sourceEntryGatewayPhase='ready';$script:sourceEntryReady=$true;$script:sourceEntryDisabled=$false
        (Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled).kind | Should Be 'refresh'
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 1 -Scope It
    }
    It 'does not hide unfinished source work behind a verified backend shutdown' {
        Mock Read-CompanionSourceCycleState { throw 'Source cycle has unfinished work' }
        { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled } | Should Throw 'unfinished work'
        Assert-MockCalled Read-CompanionSourceCycleState -Exactly 1 -Scope It
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'preserves the acknowledged generation and returns measured capacity when the volume reaches its reserve' {
        $script:sourceEntryGatewayPhase='ready';$script:sourceEntryReady=$true;$script:sourceEntryDisabled=$false
        Mock Get-CompanionSourceCapacity { @{state='reserve-reached';reserveBytes=6GB;availableBytes=5GB} }
        $result=Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled
        $result.reason | Should Be 'source-volume-headroom'
        $result.capacity.availableBytes | Should Be 5GB
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'does not treat failed or uncertain readiness as a harmless scheduled skip: <phase>' -TestCases @(
        @{phase='failed'},@{phase='starting'},@{phase='disabled'},@{phase='ready'}
    ) {
        param($phase)
        $script:sourceEntryGatewayPhase=$phase;$script:sourceEntryDisabled=$false
        { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled } | Should Throw 'readiness'
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'does not skip other admission failures or accept scheduled lifetime commands' {
        $script:sourceEntryFail=$true
        { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) -Scheduled } | Should Throw 'payload differs'
        { Invoke-CompanionSourceCommand 'Start' '192.0.2.1' ('A'*64) -Scheduled } | Should Throw 'Only Refresh'
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
    }
    It 'requires an explicit failed request and keeps the shared lock through preservation' {
        { Invoke-CompanionSourceCommand 'ArchiveFailure' '192.0.2.1' ('A'*64) } | Should Throw
        $request=[guid]::NewGuid().ToString('N')
        (Invoke-CompanionSourceCommand 'ArchiveFailure' '192.0.2.1' ('A'*64) $request).request | Should Be $request
        Assert-MockCalled Archive-CompanionFailedAcquisition -Exactly 1 -Scope It
    }
    It 'cannot start when retirement validation fails under the lifecycle lock' {
        $script:sourceRestartFails=$true
        { Invoke-CompanionSourceCommand 'Start' '192.0.2.1' ('A'*64) } | Should Throw 'Retirement incomplete'
        Assert-MockCalled Assert-CompanionSourceRestart -Exactly 1 -Scope It
        Assert-MockCalled Start-CompanionGateway -Exactly 0 -Scope It
    }
    It 'refuses competing lifetime control or an altered installed payload before source work' {
        $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) } | Should Throw } finally { $held.Dispose() }
        $script:sourceEntryFail=$true
        { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) } | Should Throw 'payload differs'
        Assert-MockCalled Invoke-CompanionSourceCycle -Exactly 0 -Scope It
        $held=[IO.FileStream]::new($script:sourceEntryLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose()
    }
    It 'refuses unknown modes and inappropriate request identities before admission' {
        { Invoke-CompanionSourceCommand 'Install' '192.0.2.1' ('A'*64) } | Should Throw
        { Invoke-CompanionSourceCommand 'Retire' '192.0.2.1' ('A'*64) ([guid]::NewGuid().ToString('N')) } | Should Throw
        { Invoke-CompanionSourceCommand 'Refresh' '192.0.2.1' ('A'*64) '../other' } | Should Throw
        Assert-MockCalled Read-CompanionInstalledIdentity -Exactly 0 -Scope It
    }
}
