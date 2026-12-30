# Ordering and failure checks only. Every process, ACL and host operation is
# mocked; no Windows service, IIS site, firewall rule or certificate is changed.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot lifecycle syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Pilot activation and recovery order' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'runtime') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $root 'runtime/boot.id'),[guid]::NewGuid().ToString('N'))
        $enrollment=@{instanceId=([guid]::NewGuid().ToString('D'));backendCertificate=('A'*64)}
        $script:lifecycle=@(); $script:failOperation=''; $script:failCleanup=$false
        Mock Read-PilotIisState { @{stopped=$true;publicWithdrawn=$true;blockEffective=$true} }
        Mock Read-PilotStoppedState { @{kind='terminal';terminal=@{jobEmpty=$true}} }
        Mock Read-PilotCleanup { @{jobEmpty=$true} }
        Mock Read-PilotReady { @{synthetic=$true} }
        Mock Invoke-PilotSetup {
            $script:lifecycle+=$Operation
            if ($script:failOperation -eq $Operation) { throw 'synthetic operation failure' }
            return @{operation=$Operation;jobEmpty=$true}
        }
        Mock Set-PilotTreeAccess { $script:lifecycle+=('permissions-'+$Relative) }
        Mock Write-PilotAppDeadline { $script:lifecycle+='deadline' }
        Mock Start-PilotPrivateService { $script:lifecycle+=('start-'+$Profile); return @{synthetic=$true} }
        Mock Start-PilotIis { $script:lifecycle+='publish' }
        Mock Disable-PilotIis { $script:lifecycle+='withdraw' }
        Mock Disable-PilotRuntime { $script:lifecycle+='stop-runtime'; return @{verified=(-not $script:failCleanup);errors=@()} }
    }
    It 'reconciles the stopped app before boot rotation and public admission' {
        $result=Start-PilotHost $root $enrollment @{} ('B'*64)
        $result.ready | Should Be $true
        $script:lifecycle | Should Be @('PrepareDatabaseBoot','permissions-database-runtime','start-database','RecoverReport','PrepareAppBoot','deadline','permissions-runtime','start-app','publish')
    }
    It 'starts a new installation without inventing a previous Report recovery' {
        Remove-Item -LiteralPath (Join-Path $root 'runtime/boot.id')
        (Start-PilotHost $root $enrollment @{} ('B'*64)).ready | Should Be $true
        $script:lifecycle -contains 'RecoverReport' | Should Be $false
    }
    It 'keeps the old app boot and shuts down when Report reconciliation fails' {
        $script:failOperation='RecoverReport'
        $result=Start-PilotHost $root $enrollment @{} ('B'*64)
        $result.ready | Should Be $false
        $result.error | Should Be 'synthetic operation failure'
        $script:lifecycle | Should Be @('PrepareDatabaseBoot','permissions-database-runtime','start-database','RecoverReport','withdraw','stop-runtime')
        Test-Path -LiteralPath (Join-Path $root 'runtime/boot.id') | Should Be $true
    }
    It 'contains an IIS publication failure after both private services started' {
        Mock Start-PilotIis { $script:lifecycle+='publish'; throw 'synthetic IIS failure' }
        $result=Start-PilotHost $root $enrollment @{} ('B'*64)
        $result.ready | Should Be $false
        $script:lifecycle[-2..-1] | Should Be @('withdraw','stop-runtime')
    }
    It 'contains an exhausted database lease before starting the application' {
        Mock Write-PilotAppDeadline { $script:lifecycle+='deadline'; throw 'Insufficient session time' }
        $result=Start-PilotHost $root $enrollment @{} ('B'*64)
        $result.ready | Should Be $false
        $result.error | Should Be 'Insufficient session time'
        $script:lifecycle | Should Be @('PrepareDatabaseBoot','permissions-database-runtime','start-database','RecoverReport','PrepareAppBoot','deadline','withdraw','stop-runtime')
    }
    It 'keeps IIS closed if either private service loses readiness during preparation' {
        Mock Read-PilotReady { if ($Profile -eq 'database') { throw 'database no longer ready' }; return @{synthetic=$true} }
        $result=Start-PilotHost $root $enrollment @{} ('B'*64)
        $result.ready | Should Be $false
        $result.error | Should Be 'database no longer ready'
        $script:lifecycle -contains 'publish' | Should Be $false
        $script:lifecycle[-2..-1] | Should Be @('withdraw','stop-runtime')
    }
    It 'runs standalone recovery with only the database and leaves the host disabled' {
        $result=Start-PilotHost $root $enrollment @{} ('B'*64) $true
        $result.ready | Should Be $false
        $result.error | Should BeNullOrEmpty
        $result.cleanup.verified | Should Be $true
        $script:lifecycle | Should Be @('PrepareDatabaseBoot','permissions-database-runtime','start-database','RecoverReport','withdraw','stop-runtime')
    }
    It 'still contains the runtimes when public withdrawal fails completely' {
        Mock Disable-PilotIis { $script:lifecycle+='withdraw'; throw 'synthetic IIS unavailable' }
        $result=Disable-PilotHost $root $enrollment
        $result.verified | Should Be $false
        $script:lifecycle | Should Be @('withdraw','stop-runtime')
    }
    It 'does not call uncertain runtime cleanup verified' {
        $script:failCleanup=$true
        (Start-PilotHost $root $enrollment @{} ('B'*64) $true).cleanup.verified | Should Be $false
    }
    It 'rejects an exposed endpoint before preparing another boot' {
        Mock Read-PilotIisState { @{stopped=$true;publicWithdrawn=$false;blockEffective=$true} }
        { Start-PilotHost $root $enrollment @{} ('B'*64) } | Should Throw 'public access withdrawn'
        $script:lifecycle.Count | Should Be 0
    }
}

Describe 'Retained private service start intent' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D'); $boot=[guid]::NewGuid().ToString('N')
        foreach ($directory in @('admin/start-intents','backend','runtime')) { New-Item -ItemType Directory -Path (Join-Path $root $directory) -Force | Out-Null }
        foreach ($name in @('admin/cluster.id','backend/instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$instance) }
        [IO.File]::WriteAllText((Join-Path $root 'runtime/boot.id'),$boot)
        $script:startRoot=$root; $script:startBoot=$boot; $script:started=$false; $script:startFailure=$false
        $script:controller=[pscustomobject]@{ServicesDependedOn=@();Disposed=$false}
        $script:controller | Add-Member ScriptMethod Start {
            if (-not (Test-Path -LiteralPath (Join-Path $script:startRoot ('admin/start-intents/app-'+$script:startBoot+'.json')))) { throw 'Missing prior intent.' }
            $script:started=$true
            if ($script:startFailure) { throw 'synthetic SCM start failure' }
        }
        $script:controller | Add-Member ScriptMethod WaitForStatus { param($status,$timeout) if ($status -ne 'Running' -or $timeout.TotalSeconds -ne 35) { throw 'Unexpected start wait.' } }
        $script:controller | Add-Member ScriptMethod Dispose { $this.Disposed=$true }
        Mock Get-PilotOwnedService { @{State='Stopped';StartMode='Disabled'} }
        Mock New-PilotServiceController { $script:controller }
        Mock Get-Acl { $null }
        Mock Assert-PilotDescriptor {}
        Mock Set-Service {}
        Mock Read-PilotReady { @{synthetic=$true} }
        Mock New-PilotDirectory { throw 'This fixture already has its private intent directory.' }
    }
    It 'retains intent before any start and requires readiness after the bounded state wait' {
        (Start-PilotPrivateService $root 'app' $instance ('A'*64)).synthetic | Should Be $true
        $script:started | Should Be $true
        $script:controller.Disposed | Should Be $true
        Assert-MockCalled Read-PilotReady -Scope It -Exactly 1
        Assert-MockCalled Set-Service -Scope It -Exactly 1 -ParameterFilter { $Name -eq 'PCMRPPolicyPilot' -and $StartupType -eq 'Manual' }
    }
    It 'preserves failed intent and refuses to replay it' {
        $script:startFailure=$true
        { Start-PilotPrivateService $root 'app' $instance ('A'*64) } | Should Throw 'SCM start failure'
        $script:startFailure=$false; $script:started=$false
        { Start-PilotPrivateService $root 'app' $instance ('A'*64) } | Should Throw
        $script:started | Should Be $false
        $script:controller.Disposed | Should Be $true
    }
    It 'never starts an unowned dependency' {
        $script:controller.ServicesDependedOn=@('unrelated')
        { Start-PilotPrivateService $root 'app' $instance ('A'*64) } | Should Throw 'unowned startup dependencies'
        $script:started | Should Be $false
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'rejects a reused boot before changing service startup mode' {
        [IO.File]::WriteAllText((Join-Path $root 'runtime/supervisor.launch'),$boot)
        { Start-PilotPrivateService $root 'app' $instance ('A'*64) } | Should Throw 'unused prepared boot'
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
}
