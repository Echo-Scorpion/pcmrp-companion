# Real receipt/files/identity checks; only process creation and SCM substituted.
# No service registration or real installation is performed by this suite.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','Set-UpPilotHost')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
. (Join-Path $PSScriptRoot 'HostRuntime.ps1')
. (Join-Path $PSScriptRoot 'HostSetup.ps1')
. (Join-Path $PSScriptRoot 'HostGateway.ps1')
. (Join-Path $PSScriptRoot 'HostGatewayLifecycle.ps1')
$script:realReportMaintenanceState=${function:Assert-CompanionReportMaintenanceState}

Describe 'Companion fixed installation command boundary' {
    BeforeEach {
        $script:root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $enrollment=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        foreach ($name in @('admin/operations','database','database-runtime','setup-host','service','database-service','backend')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($item in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('database/instance.id','database'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $item[0]),$enrollment[$item[1]])
        }
        foreach ($name in @('setup-host/Pcmrp.CompanionSetup.exe','service/Pcmrp.CompanionService.exe','database-service/Pcmrp.CompanionDatabase.exe')) {
            [IO.File]::WriteAllBytes((Join-Path $root $name),[byte[]]@(1,2,3))
        }
        $hash=(Get-FileHash -LiteralPath (Join-Path $root 'setup-host/Pcmrp.CompanionSetup.exe')).Hash
        $script:services=@{}
        foreach ($profile in @('app','database')) {
            $spec=Get-CompanionServiceProfile $profile
            $script:services[$spec.name]=[pscustomobject]@{Name=$spec.name;PathName=('"'+(Join-Path $root $spec.executable)+'"');StartName=('NT SERVICE\'+$spec.name);State='Stopped';StartMode='Disabled'}
        }
        Mock Get-CimInstance { $script:services[($Filter -replace "^Name='|'$",'')] }
        Mock Assert-CompanionReportMaintenanceState {}
        $boot=[guid]::NewGuid().ToString('N')
        foreach ($name in @('boot.id','supervisor.launch')) { [IO.File]::WriteAllText((Join-Path $root ('database-runtime/'+$name)),$boot) }
        Write-PilotNewJson (Join-Path $root 'database-runtime/ready.json') @{schema='companion-database-ready-1';instanceId=$enrollment.database;bootToken=$boot;port=15434}
        $script:changes=@{}; $script:missing=$false; $script:corrupt=$false; $script:claim='companion-setup-1'
        $script:process=[pscustomobject]@{StartInfo=[Diagnostics.ProcessStartInfo]::new();ExitCode=0;Timeout=$false;UnverifiedExit=$false;Killed=$false;Disposed=$false;Started=$false;Request=''}
        $script:process | Add-Member ScriptMethod Start {
            $this.Started=$true
            $operation=[regex]::Match($this.StartInfo.Arguments,'--operation ([A-Za-z]+)').Groups[1].Value
            $this.Request=[regex]::Match($this.StartInfo.Arguments,'--request ([a-f0-9]{32})').Groups[1].Value
            if ($script:missing) { return $true }
            $directory=Join-Path $script:root ('admin/operations/'+$this.Request)
            New-Item -ItemType Directory -Path $directory | Out-Null
            [IO.File]::WriteAllText((Join-Path $directory 'setup.launch'),$script:claim)
            $pin=$null
            if ($operation -ceq 'Initialize') { [IO.File]::WriteAllText((Join-Path $script:root 'admin/initialize.launch'),$this.Request) }
            else {
                $path=Join-Path $directory 'operation.json'
                [IO.File]::WriteAllText($path,'{"fixture":true}')
                $pin=(Get-FileHash -LiteralPath $path).Hash
                if ($script:corrupt) { [IO.File]::WriteAllText($path,'changed') }
            }
            $value=@{schema='companion-setup-result-1';requestId=$this.Request;operation=$operation;exitCode=0;jobEmpty=$true;forcedStop=$false;operationVerified=$true;operationSha256=$pin;observedAtUtc='2026-10-09T17:00:00.0000000Z'}
            foreach ($key in $script:changes.Keys) { $value[$key]=$script:changes[$key] }
            Write-PilotNewJson (Join-Path $directory 'setup.result.json') $value
            return $true
        }
        $script:process | Add-Member ScriptMethod WaitForExit { param($milliseconds) return (-not $this.Timeout -or ($this.Killed -and -not $this.UnverifiedExit)) }
        $script:process | Add-Member ScriptMethod Kill { $this.Killed=$true }
        $script:process | Add-Member ScriptMethod Dispose { $this.Disposed=$true }
        Mock New-PilotSetupProcess { $script:process }
        Mock Start-Service { throw 'Setup started a service.' }
        Mock Set-Service { throw 'Setup changed a service.' }
        Mock Stop-Service { throw 'Setup stopped a service.' }
        Mock Read-PilotBackendEnrollment { 'A'*64 }
    }
    It 'runs each fixed command with exact arguments and fresh owned receipt: <operation>' -TestCases @(
        @{operation='Prepare'},@{operation='Initialize'},@{operation='PrepareDatabaseBoot'},@{operation='Enroll'},@{operation='PublishInitial'},@{operation='PrepareSource'},@{operation='PublishLibrary'},@{operation='PrepareAppBoot'},@{operation='UpgradeReports'},@{operation='ReconcileReports'},@{operation='InstallUserAccess'}
    ) {
        param($operation)
        if ($operation -cin @('Enroll','PublishInitial','PrepareAppBoot','UpgradeReports','ReconcileReports','InstallUserAccess')) { $script:services.PCMRPCompanionDatabase.State='Running'; $script:services.PCMRPCompanionDatabase.StartMode='Manual' }
        $selected=if ($operation -ceq 'Prepare') { $null } else { $enrollment }
        $result=Invoke-CompanionSetup $root $operation $selected $hash
        $result.operation | Should Be $operation
        $script:process.StartInfo.Arguments | Should Be ('--root "'+$root+'" --operation '+$operation+' --request '+$result.requestId)
        $script:process.StartInfo.CreateNoWindow | Should Be $true
        $script:process.StartInfo.UseShellExecute | Should Be $false
        $script:process.Disposed | Should Be $true
        Assert-MockCalled Start-Service -Scope It -Exactly 0
        Assert-MockCalled Set-Service -Scope It -Exactly 0
        Assert-MockCalled Stop-Service -Scope It -Exactly 0
        if($operation -cin @('UpgradeReports','ReconcileReports')){Assert-MockCalled Assert-CompanionReportMaintenanceState -Scope It -Exactly 1}
        if($operation -ceq 'InstallUserAccess'){Assert-MockCalled Assert-CompanionReportMaintenanceState -Scope It -Exactly 1 -ParameterFilter {$ExpectedPhase -ceq 'starting'}}
    }
    It 'refuses Report maintenance before launch when application or host admission fails: <fault>' -TestCases @(
        @{fault='application'},@{fault='host'}
    ) {
        param($fault)
        $script:services.PCMRPCompanionDatabase.State='Running';$script:services.PCMRPCompanionDatabase.StartMode='Manual'
        if($fault -ceq 'application'){$script:services.PCMRPCompanion.State='Running'}
        if($fault -ceq 'host'){Mock Assert-CompanionReportMaintenanceState { throw 'synthetic withdrawn-host admission failure' }}
        { Invoke-CompanionSetup $root 'UpgradeReports' $enrollment $hash } | Should Throw
        $script:process.Started | Should Be $false
        Assert-MockCalled Start-Service -Scope It -Exactly 0
    }
    It 'binds source preparation to one preclaimed acquisition identity without allowing replay' {
        $selectedRequest=[guid]::NewGuid().ToString('N')
        (Invoke-CompanionSetup $root 'PrepareSource' $enrollment $hash $selectedRequest).requestId | Should Be $selectedRequest
        $script:process.Started=$false
        { Invoke-CompanionSetup $root 'PrepareSource' $enrollment $hash $selectedRequest } | Should Throw 'retained work'
        { Invoke-CompanionSetup $root 'PrepareSource' $enrollment $hash '../other' } | Should Throw
        { Invoke-CompanionSetup $root 'PrepareDatabaseBoot' $enrollment $hash ([guid]::NewGuid().ToString('N')) } | Should Throw 'only own source'
        $script:process.Started | Should Be $false
    }
    It 'keeps ready services running while source decoding is owned separately' {
        foreach ($service in $script:services.Values) { $service.State='Running'; $service.StartMode='Manual' }
        $appBoot=[guid]::NewGuid().ToString('N')
        $audience='urn:pcmrp:companion:'+$enrollment.app.Replace('-','')
        foreach ($name in @('runtime','site')) { $null=New-Item -ItemType Directory -Path (Join-Path $root $name) }
        foreach ($name in @('runtime/boot.id','runtime/supervisor.launch')) { [IO.File]::WriteAllText((Join-Path $root $name),$appBoot) }
        foreach ($name in @('runtime/audience.txt','site/audience.txt')) { [IO.File]::WriteAllText((Join-Path $root $name),$audience) }
        Write-PilotNewJson (Join-Path $root 'runtime/supervisor.json') @{
            schema='companion-supervisor-1';instanceId=$enrollment.app;sourceInstanceId=$enrollment.source;
            bootToken=$appBoot;phase='running';jobEmpty=$false;forcedStop=$false;workerExitCode=$null;observedAtUtc='2026-10-21T15:00:00Z'
        }
        Write-PilotNewJson (Join-Path $root 'runtime/ready.json') @{
            schema='companion-runtime-1';contract='companion-v1';process_id=123;instance_id=$enrollment.app;
            source_instance_id=$enrollment.source;boot_id=([guid]$appBoot).ToString('D');endpoint='https://127.0.0.1:18450/';
            certificate_sha256=('A'*64);audience=$audience;generation_id=('b'*64);policy_revision='1';cursor='0';planning_as_of='2026-10-21'
        }
        $result=Invoke-CompanionSetup $root 'PrepareSource' $enrollment $hash
        $result.operation | Should Be 'PrepareSource'
        Assert-MockCalled Read-PilotBackendEnrollment -Scope It -Exactly 1 -ParameterFilter { $Instance -ceq $enrollment.app -and $Profile -ceq 'companion' }
        Assert-MockCalled Start-Service -Scope It -Exactly 0
        Assert-MockCalled Set-Service -Scope It -Exactly 0
        Assert-MockCalled Stop-Service -Scope It -Exactly 0
    }
    It 'refuses library publication while either owned service is still running' {
        foreach ($profile in @('app','database')) {
            $name=(Get-CompanionServiceProfile $profile).name
            $script:services[$name].State='Running'
            { Invoke-CompanionSetup $root 'PublishLibrary' $enrollment $hash } | Should Throw 'stopped and disabled'
            $script:services[$name].State='Stopped'
        }
        Assert-MockCalled New-PilotSetupProcess -Scope It -Exactly 0
    }
    It 'refuses source decoding during an uncertain running lifetime' {
        $script:services.PCMRPCompanion.State='Running'; $script:services.PCMRPCompanion.StartMode='Manual'
        Mock Read-CompanionReady { throw 'No current readiness.' }
        { Invoke-CompanionSetup $root 'PrepareSource' $enrollment $hash } | Should Throw 'No current readiness'
        $script:process.Started | Should Be $false
    }
    It 'rejects <field> completion drift' -TestCases @(
        @{field='schema';value='pilot-setup-result-2'},@{field='requestId';value=('a'*32)},@{field='operation';value='Enroll'},
        @{field='exitCode';value=1},@{field='exitCode';value='0'},@{field='jobEmpty';value=$false},@{field='jobEmpty';value='true'},
        @{field='forcedStop';value=$true},@{field='operationVerified';value=$false},@{field='operationVerified';value='true'},
        @{field='operationSha256';value=('a'*64)},@{field='observedAtUtc';value='2026-02-30T17:00:00Z'},
        @{field='observedAtUtc';value="2026-10-09T17:00:00Z`n"},@{field='synthetic';value=$true}
    ) {
        param($field,$value)
        $script:changes[$field]=$value
        { Invoke-CompanionSetup $root 'PrepareDatabaseBoot' $enrollment $hash } | Should Throw 'failed or is uncertain'
        Test-Path -LiteralPath (Join-Path $root ('admin/operations/'+$script:process.Request+'/setup.result.json')) | Should Be $true
    }
    It 'retains the request in missing, altered and wrong-claim failures: <fault>' -TestCases @(@{fault='missing'},@{fault='altered'},@{fault='claim'}) {
        param($fault)
        $script:missing=$fault -ceq 'missing'; $script:corrupt=$fault -ceq 'altered'
        if ($fault -ceq 'claim') { $script:claim='pilot-setup-1' }
        $message=''
        try { Invoke-CompanionSetup $root 'PrepareDatabaseBoot' $enrollment $hash } catch { $message=$_.Exception.Message }
        $message | Should Match $script:process.Request
        $message | Should Match 'do not retry automatically'
    }
    It 'rejects invalid operation, enrollment and package before process creation' {
        { Invoke-CompanionSetup $root 'Repair' $enrollment $hash } | Should Throw
        { Invoke-CompanionSetup $root 'Prepare' $enrollment $hash } | Should Throw
        { Invoke-CompanionSetup $root 'Initialize' $enrollment ($hash+"`n") } | Should Throw
        { Invoke-CompanionSetup $root 'Initialize' $enrollment ('A'*64) } | Should Throw
        $enrollment.source=$enrollment.database
        { Invoke-CompanionSetup $root 'Initialize' $enrollment $hash } | Should Throw
        $script:process.Started | Should Be $false
    }
    It 'requires both owned services and the actual current database-ready receipt' {
        { Invoke-CompanionSetup $root 'Enroll' $enrollment $hash } | Should Throw
        $script:services.PCMRPCompanionDatabase.State='Running'; $script:services.PCMRPCompanionDatabase.StartMode='Manual'
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/ready.json'),'{}')
        { Invoke-CompanionSetup $root 'Enroll' $enrollment $hash } | Should Throw
        $script:services.PCMRPCompanion.StartName='LocalSystem'
        { Invoke-CompanionSetup $root 'PrepareAppBoot' $enrollment $hash } | Should Throw
        $script:process.Started | Should Be $false
    }
    It 'does not accept initialization with an operation hash or changed claim' {
        $script:changes.operationSha256='A'*64
        { Invoke-CompanionSetup $root 'Initialize' $enrollment $hash } | Should Throw 'create-only claim'
        $script:changes=@{}
        $result=Invoke-CompanionSetup $root 'Initialize' $enrollment $hash
        [IO.File]::WriteAllText((Join-Path $root 'admin/initialize.launch'),'b'*32)
        { Read-CompanionSetupCompletion $root 'Initialize' $result.requestId } | Should Throw 'create-only claim'
    }
    It 'kills only its held process on timeout and never accepts even its successful receipt' {
        $script:process.Timeout=$true
        { Invoke-CompanionSetup $root 'Initialize' $enrollment $hash } | Should Throw 'timed out'
        $script:process.Killed | Should Be $true
        $script:process.Disposed | Should Be $true
        Assert-MockCalled New-PilotSetupProcess -Scope It -Exactly 1
    }
    It 'registers each fixed Companion service disabled and refuses another attempt: <profile>' -TestCases @(@{profile='app'},@{profile='database'}) {
        param($profile)
        $spec=Get-CompanionServiceProfile $profile
        $script:services.Remove($spec.name)
        Mock Invoke-PilotNativeOwner {
            $spec=Get-CompanionServiceProfile $profile
            $script:services[$spec.name]=[pscustomobject]@{Name=$spec.name;PathName=('"'+$Executable+'"');StartName=('NT SERVICE\'+$spec.name);State='Stopped';StartMode='Disabled'}
        }
        Register-CompanionService $root $profile $hash
        (Read-PilotRuntimeJson (Join-Path $root ($profile+'.registration.json'))).schema | Should Be 'companion-registration-intent-1'
        { Register-CompanionService $root $profile $hash } | Should Throw 'already exists'
        Assert-MockCalled Invoke-PilotNativeOwner -Scope It -Exactly 1 -ParameterFilter { $Arguments -ceq '--register' -and $Seconds -eq 15 }
    }
}

Describe 'Report maintenance drained host admission' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $root | Out-Null
        Write-PilotNewJson (Join-Path $root 'ownership.json') @{address='192.0.2.8';packageIdentity=('A'*64)}
        $enrollment=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        $script:reportHost=@{root=$root;ids=$enrollment}
        $script:reportGateway=@{phase='disabled'}
        $script:reportState=@{errors=@();iis=@{stopped=$true;publicWithdrawn=$true;blockEffective=$true};stopped=@{app=@{kind='terminal'}};ready=@{database=@{}}}
        Mock Read-CompanionInstalledOwner { $script:reportHost }
        Mock Read-CompanionGatewayEnrollment { $script:reportGateway }
        Mock Read-CompanionGatewayStatus { $script:reportState }
        # The command tests substitute this boundary. Exercise its original
        # implementation here; native processes and SCM are never invoked.
    }
    It 'admits only a proved stopped app with withdrawn ingress and ready private database' {
        & $script:realReportMaintenanceState $root $enrollment
        Assert-MockCalled Read-CompanionInstalledOwner -Scope It -Exactly 1 -ParameterFilter { $ExpectedAddress -ceq '192.0.2.8' -and $ManifestSha256 -ceq ('A'*64) }
    }
    It 'rejects incomplete or changed host ownership: <fault>' -TestCases @(
        @{fault='phase'},@{fault='errors'},@{fault='iis'},@{fault='ingress'},@{fault='firewall'},
        @{fault='app'},@{fault='database'},@{fault='running-app'},@{fault='identity'}
    ) {
        param($fault)
        switch -CaseSensitive ($fault) {
            'phase' {$script:reportGateway.phase='ready'}
            'errors' {$script:reportState.errors=@('unproved cleanup')}
            'iis' {$script:reportState.iis.stopped=$false}
            'ingress' {$script:reportState.iis.publicWithdrawn=$false}
            'firewall' {$script:reportState.iis.blockEffective=$false}
            'app' {$script:reportState.stopped.app=$null}
            'database' {$script:reportState.ready.database=$null}
            'running-app' {$script:reportState.ready.app=@{}}
            'identity' {$script:reportHost.root+='-different'}
        }
        { & $script:realReportMaintenanceState $root $enrollment } | Should Throw
    }
}
