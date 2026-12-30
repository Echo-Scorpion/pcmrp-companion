# Real bounded receipt parsing, mocked SCM. No Windows service mutation.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostRuntime.ps1')
. (Join-Path $PSScriptRoot 'HostRuntime.ps1')

function Write-FixtureJson([string]$Path, $Value) {
    [IO.File]::WriteAllText($Path,($Value | ConvertTo-Json -Depth 5 -Compress))
}

Describe 'Companion installed lifetime admission' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $enrollment=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        $boots=@{app=[guid]::NewGuid().ToString('N');database=[guid]::NewGuid().ToString('N')}
        $certificate='A'*64
        $audience='urn:pcmrp:companion:'+$enrollment.app.Replace('-','')
        foreach ($name in @('admin','backend','database','runtime','database-runtime','site')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($name in @('admin/service.id','backend/instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$enrollment.app) }
        foreach ($name in @('admin/cluster.id','database/instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$enrollment.database) }
        foreach ($name in @('admin/source-instance.id','backend/source-instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$enrollment.source) }
        $script:services=@{}
        foreach ($profile in @('app','database')) {
            $spec=Get-CompanionServiceProfile $profile
            foreach ($name in @('boot.id','supervisor.launch')) { [IO.File]::WriteAllText((Join-Path (Join-Path $root $spec.runtime) $name),$boots[$profile]) }
            $script:services[$spec.name]=[pscustomobject]@{Name=$spec.name;PathName=('"'+(Join-Path $root $spec.executable)+'"');StartName=('NT SERVICE\'+$spec.name);State='Running';StartMode='Manual'}
        }
        $running=@{schema='companion-supervisor-1';instanceId=$enrollment.app;sourceInstanceId=$enrollment.source;bootToken=$boots.app;phase='running';jobEmpty=$false;forcedStop=$false;workerExitCode=$null;observedAtUtc='2026-10-09T15:00:00.0000000Z'}
        Write-FixtureJson (Join-Path $root 'runtime/supervisor.json') $running
        $ready=@{schema='companion-runtime-1';contract='companion-v1';process_id=123;instance_id=$enrollment.app;source_instance_id=$enrollment.source;boot_id=([guid]$boots.app).ToString('D');endpoint='https://127.0.0.1:18450/';certificate_sha256=$certificate;audience=$audience;generation_id=('b'*64);policy_revision='1';cursor='0';planning_as_of='2026-10-09'}
        Write-FixtureJson (Join-Path $root 'runtime/ready.json') $ready
        Write-FixtureJson (Join-Path $root 'database-runtime/ready.json') @{schema='companion-database-ready-1';instanceId=$enrollment.database;bootToken=$boots.database;port=15434}
        foreach ($name in @('runtime/audience.txt','site/audience.txt')) { [IO.File]::WriteAllText((Join-Path $root $name),$audience) }
        Mock Get-CimInstance { $script:services[($Filter -replace "^Name='|'$",'')] }
        Mock Set-Service { throw 'Reader changed SCM.' }
        Mock Stop-Service { throw 'Reader stopped a service.' }
        Mock Start-Service { throw 'Reader started a service.' }
    }
    It 'admits distinct database/app/source identities without a trial deadline' {
        (Read-CompanionReady $root 'app' $enrollment $certificate).generation_id | Should Be ('b'*64)
        (Read-CompanionReady $root 'database' $enrollment '').port | Should Be 15434
        Assert-MockCalled Set-Service -Exactly 0
        Assert-MockCalled Start-Service -Exactly 0
        Assert-MockCalled Stop-Service -Exactly 0
    }
    It 'admits database readiness before backend enrollment exists' {
        Remove-Item -LiteralPath (Join-Path $root 'backend/instance.id')
        Remove-Item -LiteralPath (Join-Path $root 'backend/source-instance.id')
        (Read-CompanionReady $root 'database' $enrollment '').instanceId | Should Be $enrollment.database
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
    }
    It 'rejects <field> service drift' -TestCases @(
        @{field='Name';value='PCMRPPolicyPilot'},@{field='StartName';value='LocalSystem'},
        @{field='PathName';value='"C:\unrelated.exe"'},@{field='State';value='Stopped'},@{field='StartMode';value='Auto'}
    ) {
        param($field,$value)
        $script:services.PCMRPCompanion.$field=$value
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
    }
    It 'rejects readiness <field> = <value>' -TestCases @(
        @{field='schema';value='pilot-runtime-1'},@{field='contract';value='pilot-v2'},
        @{field='instance_id';value='invalid'},@{field='source_instance_id';value='invalid'},@{field='boot_id';value='invalid'},
        @{field='endpoint';value='https://127.0.0.1:18446/'},@{field='certificate_sha256';value=('C'*64)},
        @{field='process_id';value='123'},@{field='process_id';value=0},@{field='generation_id';value=('B'*64)},
        @{field='policy_revision';value='0'},@{field='policy_revision';value='01'},@{field='policy_revision';value=1},
        @{field='generation_id';value=(('b'*64)+"`n")},@{field='policy_revision';value="1`n"},
        @{field='cursor';value='-1'},@{field='cursor';value='9223372036854775808'},
        @{field='planning_as_of';value='2026-02-30'},@{field='audience';value='urn:pcmrp:policy:other'}
    ) {
        param($field,$value)
        $ready[$field]=$value
        Write-FixtureJson (Join-Path $root 'runtime/ready.json') $ready
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
    }
    It 'rejects running supervisor <field> = <value>' -TestCases @(
        @{field='schema';value='pilot-supervisor-1'},@{field='sourceInstanceId';value='invalid'},
        @{field='instanceId';value='invalid'},@{field='bootToken';value='invalid'},@{field='phase';value='stopped'},
        @{field='jobEmpty';value=$true},@{field='jobEmpty';value='false'},@{field='forcedStop';value=$true},
        @{field='observedAtUtc';value="2026-10-09T15:00:00Z`n"},
        @{field='workerExitCode';value=0},@{field='observedAtUtc';value='2026-02-30T15:00:00Z'}
    ) {
        param($field,$value)
        $running[$field]=$value
        Write-FixtureJson (Join-Path $root 'runtime/supervisor.json') $running
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
    }
    It 'rejects a trailing newline in both expected and published certificate pins' {
        $ready.certificate_sha256=$certificate+"`n"
        Write-FixtureJson (Join-Path $root 'runtime/ready.json') $ready
        { Read-CompanionReady $root 'app' $enrollment ($certificate+"`n") } | Should Throw
    }
    It 'rejects malformed, duplicate, extra and missing receipt fields' {
        $path=Join-Path $root 'runtime/ready.json'
        $original=[IO.File]::ReadAllText($path)
        foreach ($value in @($original.Replace('"cursor":"0"','"cursor":"1","cursor":"0"'),$original.Replace('"cursor":','"CURSOR":'),($original.TrimEnd('}')+',"synthetic":true}'),'{broken')) {
            [IO.File]::WriteAllText($path,$value)
            { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
        }
    }
    It 'rejects a changed <path> binding' -TestCases @(
        @{path='admin/source-instance.id'},@{path='backend/source-instance.id'},@{path='admin/service.id'},
        @{path='backend/instance.id'},@{path='admin/cluster.id'},@{path='runtime/supervisor.launch'},
        @{path='runtime/audience.txt'},@{path='site/audience.txt'}
    ) {
        param($path)
        [IO.File]::WriteAllText((Join-Path $root $path),'changed')
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
    }
    It 'rejects a terminal database record even while SCM reports running' {
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/supervisor.json'),'{}')
        { Read-CompanionReady $root 'database' $enrollment '' } | Should Throw
    }
    It 'accepts exact terminal cleanup with exit detail for <profile>' -TestCases @(@{profile='app'},@{profile='database'}) {
        param($profile)
        $spec=Get-CompanionServiceProfile $profile
        $value=@{schema=$spec.schema;instanceId=$enrollment[$profile];bootToken=$boots[$profile];phase='startup_failed';jobEmpty=$true;forcedStop=$true;observedAtUtc='2026-10-09T15:00:00Z'}
        $value[$spec.exitField]=7
        if ($profile -ceq 'app') { $value.sourceInstanceId=$enrollment.source }
        Write-FixtureJson (Join-Path (Join-Path $root $spec.runtime) 'supervisor.json') $value
        $script:services[$spec.name].State='Stopped'; $script:services[$spec.name].StartMode='Disabled'
        $receipt=Read-CompanionCleanup $root $profile $enrollment
        $receipt.forcedStop | Should Be $true
        $receipt.($spec.exitField) | Should Be 7
        $value.jobEmpty=$false
        Write-FixtureJson (Join-Path (Join-Path $root $spec.runtime) 'supervisor.json') $value
        { Read-CompanionCleanup $root $profile $enrollment } | Should Throw
    }
    It 'does not invent cleanup for a never-started or incomplete boot' {
        $script:services.PCMRPCompanion.State='Stopped'; $script:services.PCMRPCompanion.StartMode='Disabled'
        Remove-Item -LiteralPath (Join-Path $root 'runtime/supervisor.json')
        { Read-CompanionCleanup $root 'app' $enrollment } | Should Throw
    }
    It 'rejects unknown profiles and malformed selected enrollment' {
        { Get-CompanionOwnedService $root 'pilot' } | Should Throw
        $enrollment.database=$enrollment.app
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
        $enrollment.extra='unexpected'
        { Read-CompanionReady $root 'app' $enrollment $certificate } | Should Throw
    }
}
