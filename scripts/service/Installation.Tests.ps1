# Synthetic files and substituted SCM/IIS/certificate boundaries only.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }

Describe 'Companion sealed initial input selection' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path $root
        $baseline=Join-Path $root 'baseline.json'
        [IO.File]::WriteAllText($baseline,'{"fixture":true}')
        $baselineHash=(Get-FileHash -LiteralPath $baseline).Hash.ToLowerInvariant()
        [IO.File]::WriteAllBytes((Join-Path $root 'snapshot.db'),[byte[]]@(1,2,3))
        $source=[guid]::NewGuid().ToString('D')
        Write-PilotNewJson (Join-Path $root 'generation.json') @{
            schema='pcmrp-prepared-source-1';backendPublished=$false;receipt=@{instanceId=$source};snapshotBytes=3;
            snapshotSha256=(Get-FileHash -LiteralPath (Join-Path $root 'snapshot.db')).Hash.ToLowerInvariant()
        }
        $generationHash=(Get-FileHash -LiteralPath (Join-Path $root 'generation.json')).Hash.ToLowerInvariant()
    }
    It 'admits only the selected baseline, source identity and sealed snapshot bytes' {
        $value=Read-CompanionInitialSelection $baseline $baselineHash $root $generationHash $source
        $value.snapshotBytes | Should Be 3
        { Read-CompanionInitialSelection $baseline $baselineHash $root $generationHash ([guid]::NewGuid().ToString('D')) } | Should Throw
        [IO.File]::WriteAllBytes((Join-Path $root 'snapshot.db'),[byte[]]@(1,2,4))
        { Read-CompanionInitialSelection $baseline $baselineHash $root $generationHash $source } | Should Throw
    }
    It 'refuses changed policy or generation metadata before creating installation resources' {
        { Read-CompanionInitialSelection $baseline ('0'*64) $root $generationHash $source } | Should Throw
        { Read-CompanionInitialSelection $baseline $baselineHash $root ('0'*64) $source } | Should Throw
    }
    It 'copies an input without modifying it and refuses a changed copied digest' {
        Mock Assert-PilotDescriptor {}
        $target=Join-Path $root 'copy.json'
        Copy-CompanionPinnedInput $baseline $target (Get-Item -LiteralPath $baseline).Length $baselineHash
        (Get-FileHash -LiteralPath $target).Hash | Should Be $baselineHash.ToUpperInvariant()
        { Copy-CompanionPinnedInput $baseline $target (Get-Item -LiteralPath $baseline).Length $baselineHash } | Should Throw
        { Copy-CompanionPinnedInput $baseline (Join-Path $root 'bad.json') (Get-Item -LiteralPath $baseline).Length ('0'*64) } | Should Throw
        (Get-FileHash -LiteralPath $baseline).Hash | Should Be $baselineHash.ToUpperInvariant()
    }
}

Describe 'Companion private installation sequence' {
    BeforeEach {
        $script:fixtureRoot=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $source=[guid]::NewGuid().ToString('D'); $person='S-1-5-21-1-2-3-1001'
        $script:events=@(); $script:failure=''; $script:cleanupVerified=$true; $script:saved=@()
        Mock Get-CompanionInstallationRoot { $script:fixtureRoot }
        Mock Assert-PilotHostPrerequisites { $script:events+='prerequisites' }
        Mock Assert-PilotPerson {}
        Mock Assert-CompanionPrivateResources { if (Test-Path -LiteralPath $Root) { throw 'Occupied root' } }
        Mock Read-CompanionInitialSelection { if ($script:failure -eq 'selection') { throw 'Selection changed' }; @{baselineBytes=4;manifestBytes=4;snapshotBytes=4;snapshotSha256='c'*64} }
        Mock Read-CompanionPayload { @{files=@(@{path='setup-host/Pcmrp.CompanionSetup.exe';sha256='A'*64},@{path='service/Pcmrp.CompanionService.exe';sha256='B'*64},@{path='database-service/Pcmrp.CompanionDatabase.exe';sha256='C'*64})} }
        Mock Assert-PilotTreeAccess { if ($script:failure -eq 'stage') { throw 'Stage permissions differ' } }
        Mock Read-OtherIisLayout { 'D'*64 }
        Mock New-PilotDirectory { $null=New-Item -ItemType Directory -Path $Path }
        Mock Assert-PilotDescriptor {}
        Mock Save-OwnedHostState { $script:saved+=@($Enrollment.phase) }
        Mock Copy-OwnedInstalledPayload { $script:events+='payload' }
        Mock Register-CompanionService { $script:events+=('register-'+$Profile) }
        Mock New-OwnedIisPool { $script:events+='pool' }
        Mock Assert-CompanionPrivateIis {}
        Mock Get-CompanionRuntimeIdentities { @{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'} }
        Mock New-OwnedHostCertificate { @{thumbprint='E'*40;keyPath='fixture';sha256='F'*64;public=[byte[]]@(1,2,3)} }
        Mock Copy-CompanionPinnedInput { [IO.File]::WriteAllText($Target,'fixture') }
        Mock Invoke-CompanionSetup {
            $script:events+=$Operation
            if ($script:failure -eq $Operation) { throw ('Failed '+$Operation) }
            if ($Operation -ceq 'Prepare') {
                $ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=$source}
                foreach ($pair in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('database/instance.id','database'))) {
                    [IO.File]::WriteAllText((Join-Path $Root $pair[0]),$ids[$pair[1]])
                }
            }
            return @{requestId='a'*32}
        }
        Mock Initialize-CompanionDatabase { $script:events+='Initialize'; if ($script:failure -eq 'Initialize') { throw 'Initialization failed' } }
        Mock Set-PilotTreeAccess { $script:events+='permissions' }
        Mock Start-CompanionPrivateService { $script:events+=('start-'+$Profile); if ($script:failure -eq 'start') { throw 'Startup failed' } }
        Mock Disable-CompanionRuntime { $script:events+='stop'; @{verified=$script:cleanupVerified;receipts=@{};errors=@()} }
    }
    It 'initializes and publishes only the private database, then ends stopped' {
        $value=Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person
        $value.phase | Should Be 'private-installed'
        $value.cleanup.verified | Should Be $true
        $value.preparations.database | Should Be ('a'*32)
        ($script:events -join ',') | Should Be 'prerequisites,payload,register-app,register-database,pool,Prepare,Initialize,PrepareDatabaseBoot,permissions,start-database,Enroll,PublishInitial,stop,permissions'
        $selection=Read-PilotJson (Join-Path $script:fixtureRoot 'admin/inputs/selection.json')
        $selection.source_instance_id | Should Be $source
        $selection.administrator_sid | Should Be $person
        Assert-MockCalled Start-CompanionPrivateService -Scope It -Exactly 0 -ParameterFilter { $Profile -ceq 'app' }
        Assert-MockCalled Copy-OwnedInstalledPayload -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' }
        Assert-MockCalled New-OwnedHostCertificate -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' -and $Kind -ceq 'signing' }
    }
    It 'retains failed <stage> work and attempts independent service shutdown' -TestCases @(
        @{stage='Initialize'},@{stage='start'},@{stage='Enroll'},@{stage='PublishInitial'}
    ) {
        param($stage)
        $script:failure=$stage
        { Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person } | Should Throw
        $script:events[-1] | Should Be 'stop'
        $script:saved[-1] | Should Be 'failed'
        Assert-MockCalled Start-CompanionPrivateService -Scope It -Exactly 0 -ParameterFilter { $Profile -ceq 'app' }
        { Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person } | Should Throw 'Occupied root'
    }
    It 'cannot complete without verified shutdown' {
        $script:cleanupVerified=$false
        { Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person } | Should Throw 'unverified'
        $script:saved[-1] | Should Be 'failed'
    }
    It 'attempts shutdown even when ownership persistence itself fails' {
        Mock Save-OwnedHostState { throw 'Ownership persistence unavailable' }
        { Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person } | Should Throw 'Ownership persistence unavailable'
        Assert-MockCalled Disable-CompanionRuntime -Scope It -Exactly 1
    }
    It 'retains a final permission failure instead of publishing installation success' {
        Mock Set-PilotTreeAccess { if ($script:events -contains 'stop') { throw 'Final permissions unavailable' }; $script:events+='permissions' }
        { Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person } | Should Throw 'Final permissions unavailable'
        $script:saved[-1] | Should Be 'failed'
        Assert-MockCalled Disable-CompanionRuntime -Scope It -Exactly 2
    }
    It 'refuses changed <stage> before creating a root or enrolling any resource' -TestCases @(@{stage='selection'},@{stage='stage'}) {
        param($stage)
        $script:failure=$stage
        { Install-CompanionPrivateHost 'fixture' ('A'*64) '192.0.2.98' 'baseline' ('b'*64) 'generation' ('c'*64) $source $person } | Should Throw
        Test-Path -LiteralPath $script:fixtureRoot | Should Be $false
        Assert-MockCalled New-OwnedIisPool -Scope It -Exactly 0
        Assert-MockCalled Register-CompanionService -Scope It -Exactly 0
    }
}
