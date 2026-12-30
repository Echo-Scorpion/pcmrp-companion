# Retained partial-install fixtures. All privileged boundaries are mocked.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot initial-resume syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Partial installation resume admission' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D'); $boot=[guid]::NewGuid().ToString('N')
        foreach ($name in @('admin/start-intents','admin/operations','admin/boots/database/initial','database/data','database/logs','backend','runtime/temp','runtime/reports','database-runtime/temp','site')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($name in @('admin/cluster.id','database/instance.id','admin/initialize.launch')) { [IO.File]::WriteAllText((Join-Path $root $name),$instance) }
        [IO.File]::WriteAllText((Join-Path $root 'database/data/PG_VERSION'),"17`n")
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/boot.id'),$boot)
        Write-PilotNewJson (Join-Path $root ('admin/start-intents/database-'+$boot+'.json')) @{schema='pilot-start-intent-1';profile='database';instanceId=$instance;bootToken=$boot}
        $script:resumeInitialResult=@{schema='pilot-setup-result-1';instanceId=$instance;operation='Initialize';synthetic=$true;exitCode=0;jobEmpty=$true;forcedStop=$false;observedAtUtc='2026-10-01T20:11:58Z'}
        Write-PilotNewJson (Join-Path $root 'admin/initialize.result.json') $script:resumeInitialResult
        $access=@{schema='pilot-initialization-access-1';instanceId=$instance;sid='S-1-5-21-1-2-3-1001'}
        Write-PilotNewJson (Join-Path $root 'admin/initialization-access.json') $access
        $access.restored=$true
        Write-PilotNewJson (Join-Path $root 'admin/initialization-access.complete.json') $access
        $prepared=@{schema='pilot-boot-prepared-1';synthetic=$true;instanceId=$instance;profile='database';previousBoot=$null;bootToken=$boot;files=@()}
        foreach ($name in @('preparation','complete')) { Write-PilotNewJson (Join-Path $root ('admin/boots/database/initial/'+$name+'.json')) $prepared }
        $cluster=@{schema='pilot-cluster-prepared-1';synthetic=$true;instance_id=$instance;port=18447;bootstrapRole='pcmrp_pilot_bootstrap'}
        Write-PilotNewJson (Join-Path $root 'admin/cluster.complete.json') $cluster
        foreach ($operation in @('Prepare','PrepareDatabaseBoot')) {
            $request=[guid]::NewGuid().ToString('N')
            $directory=Join-Path $root ('admin/operations/'+$request)
            New-Item -ItemType Directory -Path $directory | Out-Null
            [IO.File]::WriteAllText((Join-Path $directory 'setup.launch'),$(if ($operation -ceq 'Prepare') { 'pilot-cluster-prepare-1' } else { $instance }))
            Write-PilotNewJson (Join-Path $directory 'operation.json') $(if ($operation -ceq 'Prepare') { $cluster } else { $prepared })
            $result=$script:resumeInitialResult.Clone(); $result.schema='pilot-setup-result-2'; $result.operation=$operation; $result.requestId=$request
            $result.operationSha256=(Get-FileHash -LiteralPath (Join-Path $directory 'operation.json')).Hash
            Write-PilotNewJson (Join-Path $directory 'setup.result.json') $result
        }
        $script:resumeIdentities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'}
        $enrollment=@{phase='failed';instanceId=$instance;identities=$script:resumeIdentities;poolSid=$script:resumeIdentities.pool;configurationFiles=@();address='10.211.89.98';allowedSid='S-1-5-21-1-2-3-1001'}
        $script:initialService=[pscustomobject]@{State='Stopped';StartMode='Disabled';ProcessId=0;ExitCode=1077;ServiceSpecificExitCode=0}
        [IO.File]::WriteAllText((Join-Path $root 'signing-public.cer'),'inert signer')
        $script:initialSigner=@{keyPath=(Join-Path $root 'signing-public.cer');sha256=(Get-FileHash -LiteralPath (Join-Path $root 'signing-public.cer')).Hash}
        Mock Get-PilotRuntimeIdentities { $script:resumeIdentities }
        Mock Get-PilotOwnedService { $script:initialService }
        Mock Assert-PilotHostPrerequisites {}
        Mock Assert-PilotPerson {}
        Mock Assert-PilotEnrolledPeople {}
        Mock Assert-PilotTreeAccess {}
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotInitialIis {}
        Mock Read-PilotHostCertificate { $script:initialSigner }
        Mock Save-PilotHostState {}
        Mock Disable-PilotHost { @{verified=$false} }
        Mock Complete-PilotHostInstallation { $enrollment.phase='disabled' }
    }
    It 'admits the exact initialized but unused database without changing files' {
        $before=@(Get-ChildItem -LiteralPath $root -File -Recurse | ForEach-Object { (Get-FileHash -LiteralPath $_.FullName).Hash }) -join ','
        Assert-PilotInitialResume $root $enrollment @{} | Should Be $boot
        Assert-MockCalled Assert-PilotEnrolledPeople -Scope It -Exactly 1
        $after=@(Get-ChildItem -LiteralPath $root -File -Recurse | ForEach-Object { (Get-FileHash -LiteralPath $_.FullName).Hash }) -join ','
        $after | Should Be $before
    }
    It 'rejects incomplete native initialization, altered boot preparation and unknown setup history' {
        $path=Join-Path $root 'admin/initialize.result.json'
        $script:resumeInitialResult.jobEmpty=$false
        [IO.File]::WriteAllText($path,($script:resumeInitialResult | ConvertTo-Json))
        { Assert-PilotInitialResume $root $enrollment @{} } | Should Throw 'completion differs'
        $script:resumeInitialResult.jobEmpty=$true
        [IO.File]::WriteAllText($path,($script:resumeInitialResult | ConvertTo-Json))
        $path=Join-Path $root 'admin/boots/database/initial/preparation.json'
        [IO.File]::AppendAllText($path,' ')
        { Assert-PilotInitialResume $root $enrollment @{} } | Should Throw 'boot completion differs'
        [IO.File]::WriteAllText($path,([IO.File]::ReadAllText((Join-Path $root 'admin/boots/database/initial/complete.json'))))
        New-Item -ItemType Directory -Path (Join-Path $root ('admin/operations/'+[guid]::NewGuid().ToString('N'))) | Out-Null
        { Assert-PilotInitialResume $root $enrollment @{} } | Should Throw 'setup history differs'
    }
    It 'rejects existing enrollment, changed permissions or prior execution without modifying the host' {
        $enrollment.publicCertificate='A'*40
        { Resume-PilotInitialDatabase $root $enrollment @{} ('A'*64) } | Should Throw 'pre-enrollment'
        $enrollment.publicCertificate=''
        [IO.File]::WriteAllText((Join-Path $root 'admin/enroll.launch'),$instance)
        { Resume-PilotInitialDatabase $root $enrollment @{} ('A'*64) } | Should Throw 'advanced'
        Remove-Item -LiteralPath (Join-Path $root 'admin/enroll.launch')
        Mock Assert-PilotTreeAccess { throw 'changed permissions' }
        { Resume-PilotInitialDatabase $root $enrollment @{} ('A'*64) } | Should Throw 'changed permissions'
        Assert-MockCalled Complete-PilotHostInstallation -Scope It -Exactly 0
        Assert-MockCalled Disable-PilotHost -Scope It -Exactly 0
        Test-Path -LiteralPath (Join-Path $root 'admin/resume-initial-database.json') | Should Be $false
    }
    It 'claims one repair and calls only the shared remaining installation sequence' {
        (Resume-PilotInitialDatabase $root $enrollment @{} ('A'*64)).phase | Should Be 'disabled'
        Assert-MockCalled Complete-PilotHostInstallation -Scope It -Exactly 1 -ParameterFilter { $ResumeInitialBoot -ceq $boot }
        $enrollment.phase='failed'
        { Resume-PilotInitialDatabase $root $enrollment @{} ('A'*64) } | Should Throw 'already attempted'
    }
    It 'retains a failed repair claim and contains without swallowing the original error' {
        Mock Complete-PilotHostInstallation { throw 'synthetic continuation failure' }
        { Resume-PilotInitialDatabase $root $enrollment @{} ('A'*64) } | Should Throw 'synthetic continuation failure'
        $enrollment.phase | Should Be 'failed'
        Test-Path -LiteralPath (Join-Path $root 'admin/resume-initial-database.json') | Should Be $true
        Assert-MockCalled Disable-PilotHost -Scope It -Exactly 1
    }
}

Describe 'Unused initial database start intent' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D'); $boot=[guid]::NewGuid().ToString('N')
        foreach ($name in @('admin/start-intents','database','database-runtime/temp')) { New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null }
        foreach ($name in @('admin/cluster.id','database/instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$instance) }
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/boot.id'),$boot)
        $intent=Join-Path $root ('admin/start-intents/database-'+$boot+'.json')
        Write-PilotNewJson $intent @{schema='pilot-start-intent-1';profile='database';instanceId=$instance;bootToken=$boot}
        $script:resumeService=[pscustomobject]@{State='Stopped';StartMode='Disabled';ProcessId=0;ExitCode=1077;ServiceSpecificExitCode=0}
        Mock Get-PilotOwnedService { $script:resumeService }
        Mock Assert-PilotDescriptor {}
        Mock Read-PilotReady { @{ready=$true} }
        $script:resumeStarts=0
        Mock New-PilotServiceController {
            $controller=[pscustomobject]@{ServicesDependedOn=@()}
            $controller | Add-Member ScriptMethod Start { $script:resumeStarts++ }
            $controller | Add-Member ScriptMethod WaitForStatus {}
            $controller | Add-Member ScriptMethod Dispose {}
            $controller
        }
        Mock Set-Service {}
    }
    It 'starts the same unused boot once without replacing its original intent' {
        $hash=(Get-FileHash -LiteralPath $intent).Hash
        (Start-PilotPrivateService $root 'database' $instance '' $boot).ready | Should Be $true
        $script:resumeStarts | Should Be 1
        (Get-FileHash -LiteralPath $intent).Hash | Should Be $hash
    }
    It 'keeps ordinary starts from reusing any retained intent' {
        { Start-PilotPrivateService $root 'database' $instance '' } | Should Throw
        $script:resumeStarts | Should Be 0
    }
    It 'rejects another boot, prior service execution, mismatched intent and launch evidence' {
        { Start-PilotPrivateService $root 'database' $instance '' ([guid]::NewGuid().ToString('N')) } | Should Throw
        $script:resumeService.ExitCode=0
        { Start-PilotPrivateService $root 'database' $instance '' $boot } | Should Throw
        $script:resumeService.ExitCode=1077
        [IO.File]::WriteAllText($intent,'{"schema":"pilot-start-intent-1","profile":"app","instanceId":"'+$instance+'","bootToken":"'+$boot+'"}')
        { Start-PilotPrivateService $root 'database' $instance '' $boot } | Should Throw
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/supervisor.launch'),$boot)
        { Start-PilotPrivateService $root 'database' $instance '' $boot } | Should Throw
        $script:resumeStarts | Should Be 0
    }
    It 'rejects app reuse and unrecognized runtime or start history' {
        { Start-PilotPrivateService $root 'app' $instance '' $boot } | Should Throw
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/temp/retained'),'x')
        { Assert-PilotUnusedDatabaseIntent $root $instance $boot } | Should Throw
        Remove-Item -LiteralPath (Join-Path $root 'database-runtime/temp/retained')
        [IO.File]::WriteAllText((Join-Path $root 'admin/start-intents/unexplained.json'),'{}')
        { Assert-PilotUnusedDatabaseIntent $root $instance $boot } | Should Throw
        $script:resumeStarts | Should Be 0
    }
}

Describe 'Initial IIS resume boundary' {
    BeforeEach {
        $root=Join-Path $TestDrive 'inert-root'
        $enrollment=@{existingLayoutSha256=('A'*64)}
        $script:initialPool=[pscustomobject]@{State='Stopped';AutoStart=$false;Enable32BitAppOnWin64=$false;QueueLength=10;Recycling=@{DisallowOverlappingRotation=$true};ProcessModel=@{MaxProcesses=1;LoadUserProfile=$false;IdleTimeout=[TimeSpan]::Zero}}
        $script:initialManager=[pscustomobject]@{Sites=@{};ApplicationPools=@{'PCMRP-Policy-Pilot'=$script:initialPool}}
        $script:initialManager | Add-Member ScriptMethod Dispose {}
        Mock New-PilotIisManager { $script:initialManager }
        Mock Read-PilotOtherIisLayout { 'A'*64 }
        Mock Get-NetFirewallRule { @() }
        Mock Assert-PilotFreePorts {}
        Mock Assert-PilotIisOwnership {}
    }
    It 'requires the stopped dedicated pool and checks the free listener and unchanged layout' {
        { Assert-PilotInitialIis $root $enrollment } | Should Not Throw
        Assert-MockCalled Assert-PilotFreePorts -Scope It -Exactly 1
        Assert-MockCalled Assert-PilotIisOwnership -Scope It -Exactly 1
        $script:initialPool.AutoStart=$true
        { Assert-PilotInitialIis $root $enrollment } | Should Throw 'pool/site differs'
    }
    It 'rejects an existing site, firewall name, port collision or unrelated IIS change' {
        $script:initialManager.Sites['PCMRP-Policy-Pilot']=@{}
        { Assert-PilotInitialIis $root $enrollment } | Should Throw 'pool/site differs'
        $script:initialManager.Sites.Clear()
        Mock Get-NetFirewallRule { [pscustomobject]@{Name='PCMRP-Policy-Pilot-Allow'} }
        { Assert-PilotInitialIis $root $enrollment } | Should Throw 'firewall rules'
        Mock Get-NetFirewallRule { @() }
        Mock Assert-PilotFreePorts { throw 'port collision' }
        { Assert-PilotInitialIis $root $enrollment } | Should Throw 'port collision'
        Mock Read-PilotOtherIisLayout { 'B'*64 }
        { Assert-PilotInitialIis $root $enrollment } | Should Throw 'configuration changed'
    }
}
