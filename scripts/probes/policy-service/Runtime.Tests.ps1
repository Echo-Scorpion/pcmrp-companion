# Runtime/SCM boundary tests. SCM commands are mocked; only TestDrive metadata
# is read or written. No service is created, started, stopped or reconfigured.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostRuntime.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot runtime syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}

Describe 'Installed pilot lifetime evidence' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D')
        $appBoot=[guid]::NewGuid().ToString('N')
        $dbBoot=[guid]::NewGuid().ToString('N')
        $certificate='A'*64
        $audience='urn:pcmrp:policy:'+$instance.Replace('-','')
        $script:services=@{}
        $script:stops=@()
        $script:stopFailure=$false
        $script:stopPending=$false
        $script:foreignDependent=$false
        $script:stopWaits=@{}
        foreach ($name in @('admin','backend','database')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($name in @('admin/cluster.id','backend/instance.id','database/instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$instance) }
        foreach ($profile in @('app','database')) {
            $spec=Get-PilotServiceProfile $profile
            $directory=Join-Path $root $spec.runtime
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
            $boot=if ($profile -eq 'app') { $appBoot } else { $dbBoot }
            [IO.File]::WriteAllText((Join-Path $directory 'boot.id'),$boot)
            [IO.File]::WriteAllText((Join-Path $directory 'supervisor.launch'),$boot)
            $terminal=@{schema=$spec.schema;synthetic=$true;phase='stopped';jobEmpty=$true;forcedStop=$false;bootToken=$boot;instanceId=$instance;observedAtUtc='2026-10-01T17:00:00.0000000Z'}
            $terminal[$spec.exitField]=0
            Write-PilotNewJson (Join-Path $directory 'supervisor.json') $terminal
            $script:services[$spec.name]=[pscustomobject]@{Name=$spec.name;PathName=('"'+(Join-Path $root $spec.executable)+'"');StartName=('NT SERVICE\'+$spec.name);State='Stopped';StartMode='Disabled'}
        }
        New-Item -ItemType Directory -Path (Join-Path $root 'site') | Out-Null
        [IO.File]::WriteAllText((Join-Path $root 'site/audience.txt'),$audience)
        [IO.File]::WriteAllText((Join-Path $root 'runtime/audience.txt'),$audience)
        Write-PilotNewJson (Join-Path $root 'runtime/ready.json') @{schema='pilot-runtime-1';synthetic=$true;instance_id=$instance;boot_id=([guid]$appBoot).ToString('D');endpoint='https://127.0.0.1:18446/';audience=$audience;certificate_sha256=$certificate;process_id=123}
        Write-PilotNewJson (Join-Path $root 'database-runtime/ready.json') @{schema='pilot-database-ready-2';synthetic=$true;instanceId=$instance;bootToken=$dbBoot;port=18447;deadlineTick=2800000}
        [IO.File]::WriteAllText((Join-Path $root 'runtime/deadline.txt'),(@('pilot-app-deadline-1',$instance,$appBoot,$dbBoot,'2800000') -join "`n"))
        Mock Get-PilotUptime { 1000000L }
        $runningApp=@{schema='pilot-supervisor-1';synthetic=$true;phase='running';jobEmpty=$false;forcedStop=$false;bootToken=$appBoot;instanceId=$instance;observedAtUtc='2026-10-02T16:00:00.0000000Z';workerExitCode=$null} | ConvertTo-Json -Compress
        Mock Get-CimInstance { $script:services[($Filter -replace "^Name='|'$",'')] }
        Mock Set-Service { $script:services[@($Name)[0]].StartMode='Disabled' }
        Mock Stop-Service {
            if (-not $NoWait -or $Force) { throw 'Unsafe stop request.' }
            if ($script:foreignDependent -and $Name -eq 'PCMRPPolicyPilot') { throw 'synthetic dependent service blocks stop' }
            $script:stops+=@($Name)
            if ($script:stopFailure -and $Name -eq 'PCMRPPolicyPilot') { throw 'synthetic stop failure' }
            $script:services[@($Name)[0]].State='StopPending'
        }
        Mock New-PilotServiceController {
            $controller=[pscustomobject]@{Name=$Name}
            $controller | Add-Member ScriptMethod Stop {
                throw 'Do not cascade service stop through dependent services.'
            }
            $controller | Add-Member ScriptMethod WaitForStatus {
                param($status,$timeout)
                $script:stopWaits[$this.Name]=$timeout.TotalSeconds
                if ($script:stopPending -and $this.Name -eq 'PCMRPPolicyPilot') { throw [TimeoutException]::new('synthetic held StopPending') }
                $script:services[$this.Name].State='Stopped'
            }
            $controller | Add-Member ScriptMethod Dispose {}
            return $controller
        }
    }
    It 'verifies both current stopped lifetimes against their distinct schemas' {
        (Read-PilotCleanup $root 'app' $instance).bootToken | Should Be $appBoot
        (Read-PilotCleanup $root 'database' $instance).bootToken | Should Be $dbBoot
    }
    It 'rejects stopped SCM state when terminal evidence is missing' {
        Remove-Item -LiteralPath (Join-Path $root 'runtime/supervisor.json')
        { Read-PilotCleanup $root 'app' $instance } | Should Throw
    }
    It 'distinguishes a never-started install without inventing a Job receipt' {
        foreach ($name in @('boot.id','supervisor.launch','supervisor.json','ready.json','audience.txt','deadline.txt')) { Remove-Item -LiteralPath (Join-Path $root ('runtime/'+$name)) }
        $state=Read-PilotStoppedState $root 'app' $instance
        $state.kind | Should Be 'never-started'
        $state.ContainsKey('terminal') | Should Be $false
        New-Item -ItemType Directory -Path (Join-Path $root 'admin/start-intents') | Out-Null
        Write-PilotNewJson (Join-Path $root ('admin/start-intents/app-'+$appBoot+'.json')) @{bootToken=$appBoot}
        { Read-PilotStoppedState $root 'app' $instance } | Should Throw 'start intent'
    }
    It 'never accepts missing boot metadata as evidence that a used runtime is new' {
        Remove-Item -LiteralPath (Join-Path $root 'runtime/boot.id')
        { Read-PilotStoppedState $root 'app' $instance } | Should Throw 'unexplained evidence'
    }
    It 'rejects duplicate receipt fields instead of accepting the last value' {
        $path=Join-Path $root 'runtime/supervisor.json'
        $value=(Get-Content -LiteralPath $path -Raw).Replace('"jobEmpty":true','"jobEmpty":false,"jobEmpty":true')
        [IO.File]::WriteAllText($path,$value)
        { Read-PilotCleanup $root 'app' $instance } | Should Throw 'metadata fields'
    }
    It 'rejects a different selected service enrollment and a missing nullable field' {
        [IO.File]::WriteAllText((Join-Path $root 'backend/instance.id'),[guid]::NewGuid().ToString('D'))
        { Read-PilotCleanup $root 'app' $instance } | Should Throw 'instance'
        [IO.File]::WriteAllText((Join-Path $root 'backend/instance.id'),$instance)
        $path=Join-Path $root 'runtime/supervisor.json'
        $value=(Get-Content -LiteralPath $path -Raw).Replace('workerExitCode','unexpectedField')
        [IO.File]::WriteAllText($path,$value)
        { Read-PilotCleanup $root 'app' $instance } | Should Throw 'cleanup differs'
    }
    It 'rejects wrong instance, boot, schema, types and unverified cleanup' {
        $path=Join-Path $root 'runtime/supervisor.json'
        $original=Get-Content -LiteralPath $path -Raw
        foreach ($change in @(@{instanceId=[guid]::NewGuid().ToString('D')},@{bootToken=$dbBoot},@{schema='pilot-database-supervisor-1'},@{jobEmpty='true'},@{jobEmpty=$false},@{forcedStop=0},@{phase='running'},@{workerExitCode=-1})) {
            $value=$original | ConvertFrom-Json
            foreach ($key in $change.Keys) { $value.$key=$change[$key] }
            $value | ConvertTo-Json | Set-Content -LiteralPath $path
            { Read-PilotCleanup $root 'app' $instance } | Should Throw
        }
    }
    It 'requires both SCM identity and state to match before trusting readiness' {
        [IO.File]::WriteAllText((Join-Path $root 'runtime/supervisor.json'),$runningApp)
        $service=$script:services['PCMRPPolicyPilot']
        $service.State='Running'; $service.StartMode='Manual'
        (Read-PilotReady $root 'app' $instance $certificate).audience | Should Be $audience
        $service.StartName='LocalSystem'
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'ownership'
    }
    It 'requires matching pinned certificate and administrator-published audience' {
        [IO.File]::WriteAllText((Join-Path $root 'runtime/supervisor.json'),$runningApp)
        $script:services['PCMRPPolicyPilot'].State='Running'; $script:services['PCMRPPolicyPilot'].StartMode='Manual'
        { Read-PilotReady $root 'app' $instance ('B'*64) } | Should Throw 'readiness'
        [IO.File]::WriteAllText((Join-Path $root 'site/audience.txt'),'urn:pcmrp:policy:'+([guid]::NewGuid().ToString('N')))
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'audience'
    }
    It 'rejects missing, terminal, malformed or differently enrolled app supervisor records' {
        $path=Join-Path $root 'runtime/supervisor.json'
        $script:services['PCMRPPolicyPilot'].State='Running'; $script:services['PCMRPPolicyPilot'].StartMode='Manual'
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'supervisor'
        Remove-Item -LiteralPath $path
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw
        foreach ($change in @(@{instanceId=[guid]::NewGuid().ToString('D')},@{bootToken=$dbBoot},@{schema='pilot-database-supervisor-1'},
            @{phase='startup_failed'},@{synthetic='true'},@{jobEmpty=$true},@{jobEmpty=0},@{forcedStop=$true},@{forcedStop='false'},
            @{workerExitCode=0},@{observedAtUtc='invalid'})) {
            $value=$runningApp | ConvertFrom-Json
            foreach ($key in $change.Keys) { $value.$key=$change[$key] }
            [IO.File]::WriteAllText($path,($value | ConvertTo-Json -Compress))
            { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'supervisor'
        }
        [IO.File]::WriteAllText($path,$runningApp.Replace('workerExitCode','unexpectedNullableField'))
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'supervisor'
        [IO.File]::WriteAllText($path,$runningApp.Replace('"jobEmpty":false','"jobEmpty":true,"jobEmpty":false'))
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'metadata fields'
    }
    It 'does not admit a database with a retained supervisor receipt while SCM says running' {
        $script:services['PCMRPPolicyDatabase'].State='Running'; $script:services['PCMRPPolicyDatabase'].StartMode='Manual'
        { Read-PilotReady $root 'database' $instance '' } | Should Throw 'stopped database boot'
    }
    It 'requires the database ready instance and boot even while SCM is running' {
        Remove-Item -LiteralPath (Join-Path $root 'database-runtime/supervisor.json')
        $script:services['PCMRPPolicyDatabase'].State='Running'; $script:services['PCMRPPolicyDatabase'].StartMode='Manual'
        (Read-PilotReady $root 'database' $instance '').port | Should Be 18447
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/boot.id'),$appBoot)
        { Read-PilotReady $root 'database' $instance '' } | Should Throw
    }
    It 'attempts database shutdown even if the application stop fails' {
        foreach ($service in $script:services.Values) { $service.State='Running'; $service.StartMode='Manual' }
        $script:stopFailure=$true
        $result=Disable-PilotRuntime $root $instance
        $result.verified | Should Be $false
        $script:stops | Should Be @('PCMRPPolicyPilot','PCMRPPolicyDatabase')
        $script:services['PCMRPPolicyDatabase'].State | Should Be 'Stopped'
        $script:services['PCMRPPolicyDatabase'].StartMode | Should Be 'Disabled'
    }
    It 'never stops a foreign service sharing the enrolled name' {
        $script:services['PCMRPPolicyPilot'].PathName='"C:\unrelated\service.exe"'
        $script:services['PCMRPPolicyDatabase'].State='Running'
        (Disable-PilotRuntime $root $instance).verified | Should Be $false
        $script:stops | Should Be @('PCMRPPolicyDatabase')
    }
    It 'bounds a held application stop and still attempts database containment' {
        foreach ($service in $script:services.Values) { $service.State='Running'; $service.StartMode='Manual' }
        $script:stopPending=$true
        $result=Disable-PilotRuntime $root $instance
        $result.verified | Should Be $false
        $script:stops | Should Be @('PCMRPPolicyPilot','PCMRPPolicyDatabase')
        $script:stopWaits['PCMRPPolicyPilot'] | Should Be 50
        $script:stopWaits['PCMRPPolicyDatabase'] | Should Be 45
        $script:services['PCMRPPolicyDatabase'].State | Should Be 'Stopped'
        @($result.errors | Where-Object { $_.profile -eq 'app' -and $_.stage -eq 'stop' }).Count | Should Be 1
    }
    It 'does not force an unowned dependent service to stop' {
        foreach ($service in $script:services.Values) { $service.State='Running'; $service.StartMode='Manual' }
        $script:foreignDependent=$true
        (Disable-PilotRuntime $root $instance).verified | Should Be $false
        $script:stops | Should Be @('PCMRPPolicyDatabase')
        $script:services['PCMRPPolicyPilot'].State | Should Be 'Running'
        Assert-MockCalled Stop-Service -Scope It -Exactly 2 -ParameterFilter { $NoWait -and -not $Force }
    }
    It 'never admits a terminal boot as currently ready' {
        $script:services['PCMRPPolicyPilot'].State='Running'; $script:services['PCMRPPolicyPilot'].StartMode='Manual'
        { Read-PilotReady $root 'app' $instance $certificate } | Should Throw 'supervisor is not running'
    }
}
