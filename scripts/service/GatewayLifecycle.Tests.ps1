foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }

Describe 'Companion gateway retained enrollment' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $directory=Join-Path $root 'admin/gateway'
        $null=New-Item -ItemType Directory -Path $directory -Force
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')};
            state=@{token=[guid]::NewGuid().ToString('N');packageIdentity='A'*64;address='192.0.2.98';
                identities=@{pool='S-1-5-82-1-2-3-4-5'};signingCertificate='B'*40;signingKeyPath='fixture-key'}}
        $record=@{schema='companion-gateway-install-1';phase='disabled';root=$root;token=$owner.state.token;
            packageIdentity=$owner.state.packageIdentity;address=$owner.state.address;client='192.0.2.20';
            instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;poolSid=$owner.state.identities.pool;
            signingCertificate=$owner.state.signingCertificate;signingKeyPath=$owner.state.signingKeyPath;
            publicCertificate='C'*40;publicSha256='D'*64;backendCertificate='E'*64}
        $path=Join-Path $directory 'ownership.json'
        Mock Assert-PilotDescriptor {}
    }
    It 'admits the stopped installer record and reconstructs mutable preparation history' {
        Write-PilotNewJson $path $record
        $gateway=Read-CompanionGatewayEnrollment $owner
        $gateway.phase | Should Be 'disabled'
        $gateway.preparations.Count | Should Be 0
        $record.preparations=@{database=[guid]::NewGuid().ToString('N')}
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        (Read-CompanionGatewayEnrollment $owner).preparations.database | Should Be $record.preparations.database
    }
    foreach ($field in @('instanceId','sourceInstanceId','token','packageIdentity','signingKeyPath','poolSid','phase')) {
        It "rejects changed retained $field before service operations" {
            $record[$field]='different'
            Write-PilotNewJson $path $record
            { Read-CompanionGatewayEnrollment $owner } | Should Throw 'enrollment differs'
        }
    }
    It 'reads legacy and new capacities, and rejects unknown and contradictory pending profiles' {
        Write-PilotNewJson $path $record
        $retained=Read-CompanionGatewayEnrollment $owner
        (Get-OwnedIisCapacity 'companion' $retained.capacityProfile).maxConnections | Should Be 16
        $record.capacityProfile='48-32'
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        (Read-CompanionGatewayEnrollment $owner).capacityProfile | Should Be '48-32'
        $record.capacityPending='48-32'
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        { Read-CompanionGatewayEnrollment $owner } | Should Throw 'Invalid pending'
        $record.capacityPending='unlimited'
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        { Read-CompanionGatewayEnrollment $owner } | Should Throw 'Unknown enrolled'
    }
    It 'rejects an unknown preparation or invalid preparation request' {
        $record.preparations=@{unknown=[guid]::NewGuid().ToString('N')}
        Write-PilotNewJson $path $record
        { Read-CompanionGatewayEnrollment $owner } | Should Throw 'Unknown'
        $record.preparations=@{app='invalid'}
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        { Read-CompanionGatewayEnrollment $owner } | Should Throw
    }
    It 'preserves separately enrolled Companion clients and rejects duplicates and the server address' {
        $record.client=@('192.0.2.20','192.0.2.41')
        Write-PilotNewJson $path $record
        ((Read-CompanionGatewayEnrollment $owner).client -join ',') | Should Be '192.0.2.20,192.0.2.41'
        $record.client=@('192.0.2.20','192.0.2.20')
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        { Read-CompanionGatewayEnrollment $owner } | Should Throw 'Invalid gateway client addresses'
        $record.client=@('192.0.2.20',$owner.state.address)
        [IO.File]::WriteAllText($path,($record | ConvertTo-Json -Depth 8))
        { Read-CompanionGatewayEnrollment $owner } | Should Throw 'separate workstation'
    }
}

Describe 'Stopped Companion gateway capacity changes' {
    BeforeEach {
        $script:capacityOwner=@{root=$TestDrive}
        $script:enrolled=@{phase='disabled'}
        $script:actual=@{maxConnections=16;queueLength=10}
        $script:attempts=0
        $script:failureAt=0
        $script:contained=$true
        $script:site=@{State='Stopped';Limits=@{MaxConnections=16}}
        $script:pool=@{State='Stopped';QueueLength=10}
        $script:mgr=[pscustomobject]@{Sites=@{'PCMRP-Companion'=$script:site};ApplicationPools=@{'PCMRP-Companion'=$script:pool}}
        $script:mgr | Add-Member ScriptMethod Dispose {}
        $script:mgr | Add-Member ScriptMethod CommitChanges {
            $script:actual=@{maxConnections=$script:site.Limits.MaxConnections;queueLength=$script:pool.QueueLength}
        }
        Mock New-PilotIisManager { $script:mgr }
        Mock Assert-PilotIisConfiguration {
            if($Profile -cne 'companion') { throw 'Only the explicit Companion profile can change' }
            $pair=Get-OwnedIisCapacity $Profile $Enrollment.capacityProfile
            if($pair.queueLength -ne $script:actual.queueLength -or $pair.maxConnections -ne $script:actual.maxConnections) {
                throw 'Existing configuration differs'
            }
        }
        Mock Read-PilotIisState { $script:actual }
        Mock Read-CompanionGatewayStatus {
            $pair=Get-OwnedIisCapacity 'companion' $Gateway.capacityProfile
            @{disabledVerified=($script:contained -and !$Gateway.capacityPending -and
                $pair.queueLength -eq $script:actual.queueLength -and $pair.maxConnections -eq $script:actual.maxConnections)}
        }
        Mock Save-OwnedHostState {
            $script:attempts++
            if($script:attempts -eq $script:failureAt) { throw 'Interrupted ownership publication' }
            $script:enrolled=$Enrollment.Clone()
        }
        Mock Read-CompanionGatewayEnrollment { $script:enrolled.Clone() }
    }
    It 'applies the pair once and restores the exact old limits without repeated writes' {
        (Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32').verified | Should Be $true
        $script:actual.queueLength | Should Be 32
        $script:actual.maxConnections | Should Be 48
        (Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32').changed | Should Be $false
        (Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '16-10').verified | Should Be $true
        $script:actual.queueLength | Should Be 10
        $script:actual.maxConnections | Should Be 16
        $script:enrolled.ContainsKey('capacityProfile') | Should Be $false
        (Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '16-10').changed | Should Be $false
        $script:attempts | Should Be 4
    }
    It 'resumes or reverses either side of an interrupted site commit' {
        foreach ($alreadyApplied in $false,$true) {
            foreach ($target in '16-10','48-32') {
                $script:enrolled=@{phase='disabled';capacityPending='48-32'}
                $current=if ($alreadyApplied){'48-32'}else{'16-10'}
                $script:actual=Get-OwnedIisCapacity 'companion' $current
                (Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled $target).verified | Should Be $true
                (Get-OwnedIisCapacity 'companion' $script:enrolled.capacityProfile).name | Should Be $target
                $script:enrolled.ContainsKey('capacityPending') | Should Be $false
            }
        }
    }
    It 'fails closed on write failure before or after the atomic IIS commit' {
        $script:failureAt=1
        { Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32' } | Should Throw 'Interrupted'
        $script:actual.maxConnections | Should Be 16
        $script:failureAt=3
        { Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32' } | Should Throw 'Interrupted'
        $script:actual.maxConnections | Should Be 48
        $script:enrolled.capacityPending | Should Be '48-32'
        { Assert-CompanionGatewayConfiguration $script:capacityOwner $script:enrolled } | Should Throw 'pending'
        (Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32').verified | Should Be $true
    }
    It 'refuses running, uncontained, mixed and externally changed resources' {
        $script:enrolled.phase='ready'
        { Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32' } | Should Throw 'Disable'
        $script:enrolled.phase='disabled'
        $script:contained=$false
        { Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32' } | Should Throw 'Verify both'
        $script:contained=$true
        $script:actual.maxConnections=48
        { Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32' } | Should Throw 'differs'
        $script:actual.queueLength=32
        { Set-CompanionGatewayCapacity $script:capacityOwner $script:enrolled '48-32' } | Should Throw 'differs'
        $script:attempts | Should Be 0
    }
}

Describe 'Companion workstation admission' {
    BeforeEach {
        $owner=@{root=$TestDrive}
        $gateway=@{phase='ready';address='192.0.2.98';client='192.0.2.20'}
        $script:policy=@{allow=@('192.0.2.20');block=@(Get-PilotOtherAddresses '192.0.2.20')}
        $script:retained=$gateway.Clone()
        $script:changes=@()
        $script:failSave=$false
        Mock Set-NetFirewallRule {
            $which=if($Name -ceq 'PCMRP-Companion-Allow'){'allow'}else{'block'}
            $script:changes+=@($which)
            $script:policy[$which]=$RemoteAddress
        }
        Mock Read-CompanionGatewayStatus {
            $expected=@(Get-PilotFirewallClients $Gateway 'companion')
            @{readyVerified=(($expected -join ',') -ceq ($script:policy.allow -join ',') -and
                ((Get-PilotOtherAddresses $expected) -join ',') -ceq ($script:policy.block -join ','))}
        }
        Mock Save-OwnedHostState {
            $script:retained=$Enrollment.Clone()
            if ($script:failSave) { $script:failSave=$false; throw 'Interrupted state acknowledgement' }
        }
        Mock Read-CompanionGatewayEnrollment { $script:retained }
    }
    It 'adds an exact allow before lifting the complementary block and saves both clients' {
        $result=Add-CompanionGatewayClient $owner $gateway '192.0.2.41'
        $result.added | Should Be $true
        ($result.clients -join ',') | Should Be '192.0.2.20,192.0.2.41'
        ($script:changes -join ',') | Should Be 'allow,block'
        ($script:retained.client -join ',') | Should Be '192.0.2.20,192.0.2.41'
    }
    It 'leaves a previously admitted workstation alone' {
        (Add-CompanionGatewayClient $owner $gateway '192.0.2.20').added | Should Be $false
        Assert-MockCalled Set-NetFirewallRule -Scope It -Exactly 0
    }
    It 'restores complementary blocking, allow and ownership after an interrupted save acknowledgement' {
        $script:failSave=$true
        { Add-CompanionGatewayClient $owner $gateway '192.0.2.41' } | Should Throw 'original policy was verified'
        ($script:changes -join ',') | Should Be 'allow,block,block,allow'
        ($script:policy.allow -join ',') | Should Be '192.0.2.20'
        $script:retained.client | Should Be '192.0.2.20'
    }
    It 'admits employee networks, preserves exact clients, and restores the old scope when cleared' {
        $gateway.address='192.168.4.98'
        $ranges=@('192.168.4.0/24','10.9.0.0/28','10.9.0.8/29')
        $result=Set-CompanionGatewayStaffNetworks $owner $gateway $ranges
        ($result.clients -join ',') | Should Be '10.9.0.0-10.9.0.15,192.0.2.20,192.168.4.0-192.168.4.97,192.168.4.99-192.168.4.255'
        ($script:policy.block -join ',') | Should Be '0.0.0.0-10.8.255.255,10.9.0.16-192.0.2.19,192.0.2.21-192.168.3.255,192.168.4.98,192.168.5.0-255.255.255.255'
        (Set-CompanionGatewayStaffNetworks $owner $script:retained $ranges).added | Should Be $false
        (Set-CompanionGatewayStaffNetworks $owner $script:retained @()).clients | Should Be '192.0.2.20'
        ($script:policy.allow -join ',') | Should Be '192.0.2.20'
    }
    It 'never modifies the firewall for invalid staff CIDRs' {
        foreach ($invalid in '0.0.0.0/0','0.0.0.0/8','10.2.3.4/24','192.168.1.1','192.168.0.0/15','127.0.0.0/8','172.32.0.0/16','10.0.0.0/33','::1/128') {
            { Set-CompanionGatewayStaffNetworks $owner $gateway @($invalid) } | Should Throw
        }
        Assert-MockCalled Set-NetFirewallRule -Scope It -Exactly 0
    }
    It 'verifies prior host restrictions and retained networks after a failed staff change' {
        $script:failSave=$true
        { Set-CompanionGatewayStaffNetworks $owner $gateway @('172.16.32.0/23') } | Should Throw 'original policy was verified'
        ($script:policy.allow -join ',') | Should Be '192.0.2.20'
        $script:retained.staffNetworks | Should BeNullOrEmpty
    }
}

Describe 'Companion gateway activation ordering' {
    BeforeEach {
        $script:owner=@{root=$TestDrive;ids=@{};manifest=@{};plan=@{}}
        $script:gateway=@{phase='disabled';backendCertificate='A'*64;preparations=@{}}
        $script:events=@();$script:failure=''
        Mock Assert-CompanionGatewayConfiguration {}
        Mock Read-CompanionGatewayStatus {
            if ($Gateway.phase -ceq 'disabled') { return @{disabledVerified=$true;stopped=@{}} }
            return @{readyVerified=($script:failure -ne 'post-readiness')}
        }
        Mock Get-PilotEntryHash { 'B'*64 }
        Mock Save-OwnedHostState {
            if ($Enrollment.phase -ceq $script:failure) { throw 'State save failed' }
        }
        Mock Invoke-CompanionSetup {
            $script:events+=$Operation
            if ($script:failure -ceq $Operation) { throw 'Prepare failed' }
            @{requestId=$(if ($Operation -ceq 'PrepareDatabaseBoot') { 'a'*32 } else { 'b'*32 })}
        }
        Mock Set-PilotTreeAccess { $script:events+=('access-'+$Relative) }
        Mock Start-CompanionPrivateService {
            $script:events+=('start-'+$Profile)
            if ($script:failure -ceq ('start-'+$Profile)) { throw 'Service failed' }
        }
        Mock Read-CompanionReady {
            $script:events+=('ready-'+$Profile)
            if ($script:failure -ceq 'readiness') { throw 'Readiness lost' }
        }
        Mock Read-CompanionUnusedBoot { $script:events+=('reuse-'+$Profile) }
        Mock Set-CompanionEmployeeLocation { $script:events+='employee-endpoint' }
        Mock Start-PilotIis {
            $script:events+='ingress'
            if ($script:failure -ceq 'ingress') { throw 'Ingress failed' }
        }
        Mock Disable-CompanionGateway { $script:events+='cleanup';@{verified=$true} }
    }
    It 'prepares fresh database then app boots and admits ingress after current readiness' {
        $result=Start-CompanionGateway $script:owner $script:gateway
        $result.readyVerified | Should Be $true
        $result.phase | Should Be 'ready'
        $script:gateway.preparations.database | Should Be ('a'*32)
        $script:gateway.preparations.app | Should Be ('b'*32)
        ($script:events -join ',') | Should Be 'PrepareDatabaseBoot,access-database-runtime,start-database,PrepareAppBoot,access-runtime,start-app,ready-database,ready-app,ingress'
        Assert-MockCalled Disable-CompanionGateway -Scope It -Exactly 0
    }
    It 'installs employee access only during the explicit start and before the application or ingress opens' {
        $result=Start-CompanionGateway $script:owner $script:gateway -InstallUserAccess
        $result.readyVerified | Should Be $true
        ($script:events -join ',') | Should Be 'PrepareDatabaseBoot,access-database-runtime,start-database,InstallUserAccess,PrepareAppBoot,access-runtime,start-app,ready-database,ready-app,employee-endpoint,ingress'
    }
    It 'returns to containment when employee access maintenance fails' {
        $script:failure='InstallUserAccess'
        { Start-CompanionGateway $script:owner $script:gateway -InstallUserAccess } | Should Throw 'activation failed'
        $script:events[-1] | Should Be 'cleanup'
        Assert-MockCalled Start-PilotIis -Scope It -Exactly 0
    }
    foreach ($failure in @('starting','PrepareDatabaseBoot','start-database','PrepareAppBoot','start-app','readiness','ingress','post-readiness','ready')) {
        It "withdraws and stops independently after $failure failure" {
            $script:failure=$failure
            { Start-CompanionGateway $script:owner $script:gateway } | Should Throw 'activation failed'
            $script:events[-1] | Should Be 'cleanup'
            Assert-MockCalled Disable-CompanionGateway -Scope It -Exactly 1
        }
    }
    It 'does not retry an interrupted start or admit an uncontained disabled phase' {
        $script:gateway.phase='starting'
        { Start-CompanionGateway $script:owner $script:gateway } | Should Throw 'Disable'
        $script:gateway.phase='disabled'
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$false} }
        { Start-CompanionGateway $script:owner $script:gateway } | Should Throw 'not verified disabled'
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
        Assert-MockCalled Start-PilotIis -Scope It -Exactly 0
    }
    It 'reuses only a verified preparation that never acquired a start intent' {
        Mock Read-CompanionGatewayStatus {
            if ($Gateway.phase -ceq 'disabled') {
                return @{disabledVerified=$true;stopped=@{app=@{kind='prepared-unused';preparationRequest='c'*32}}}
            }
            @{readyVerified=$true}
        }
        $null=Start-CompanionGateway $script:owner $script:gateway
        $script:gateway.preparations.app | Should Be ('c'*32)
        Assert-MockCalled Read-CompanionUnusedBoot -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'app' -and $PreparationRequest -ceq ('c'*32) }
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0 -ParameterFilter { $Operation -ceq 'PrepareAppBoot' }
    }
    It 'retains an unused request for cleanup when the first starting-state write fails' {
        $script:gateway.preparations.app='c'*32
        $script:failure='starting'
        $script:cleanupRequest=$null
        Mock Read-CompanionGatewayStatus {
            @{disabledVerified=$true;stopped=@{app=@{kind='prepared-unused';preparationRequest='c'*32}}}
        }
        Mock Disable-CompanionGateway { $script:cleanupRequest=$Gateway.preparations.app;@{verified=$true} }
        { Start-CompanionGateway $script:owner $script:gateway } | Should Throw 'activation failed'
        $script:cleanupRequest | Should Be ('c'*32)
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
    }
}

Describe 'Companion gateway command routing and mutation lock' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $entryDirectory=Join-Path $fixture 'scripts/service'
        $sharedDirectory=Join-Path $fixture 'scripts/probes/policy-service'
        $hostRoot=Join-Path $fixture 'host'
        foreach ($directory in @($entryDirectory,$sharedDirectory,(Join-Path $hostRoot 'admin/gateway'))) {
            $null=New-Item -ItemType Directory -Path $directory -Force
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Set-UpCompanionGateway.ps1') -Destination $entryDirectory
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
            [IO.File]::WriteAllText((Join-Path $sharedDirectory ($name+'.ps1')),'')
        }
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway')) {
            [IO.File]::WriteAllText((Join-Path $entryDirectory ($name+'.ps1')),'')
        }
        # Invoke the actual entry file with substituted host boundaries. No VM,
        # certificate, service, firewall or registry operation is available here.
        $helpers=@'
function Read-CompanionInstalledIdentity { @{root='FIXTURE';ids=@{app='fixture-app'}} }
function Read-CompanionInstalledOwner { @{root='FIXTURE'} }
function Read-CompanionGatewayEnrollment { @{} }
function Assert-PilotPath {}
function Assert-PilotSingleFile {}
function Assert-PilotDescriptor {}
function Read-CompanionGatewayStatus { @{operation='status'} }
function Start-CompanionGateway { @{operation='start'} }
function Disable-CompanionGateway { @{operation='disable';verified=$true} }
function Read-PilotBackendEnrollment { 'fixture certificate' }
function Add-CompanionGatewayClient($Owner,$Gateway,[string]$ClientAddress) {
    @{operation='add';client=$ClientAddress;certificate=$Owner.backendCertificate}
}
function Set-CompanionGatewayStaffNetworks($Owner,$Gateway,[string[]]$StaffNetworks) {
    @{operation='networks';networks=@($StaffNetworks|Where-Object {$_});certificate=$Owner.backendCertificate}
}
function Set-CompanionGatewayCapacity($Owner,$Gateway,$Target) { @{operation='capacity';target=$Target} }
'@.Replace('FIXTURE',$hostRoot.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $entryDirectory 'HostGatewayLifecycle.ps1'),$helpers)
        $entry=Join-Path $entryDirectory 'Set-UpCompanionGateway.ps1'
        $lockPath=Join-Path $hostRoot 'admin/gateway/operation.lock'
    }
    foreach ($mode in @('Start','start','Disable','disable','Status','status')) {
        It "routes accepted $mode exactly and locks only mutations" {
            $result=(& $entry -Mode $mode -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64)) | ConvertFrom-Json
            $result.operation | Should Be $mode.ToLowerInvariant()
            (Test-Path -LiteralPath $lockPath) | Should Be ($mode -ine 'status')
            if ($mode -ine 'status') {
                $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
                $handle.Dispose()
            }
        }
    }
    It 'routes both capacity operations through the existing exclusive lock' {
        foreach ($mode in 'ApplyGatewayCapacity','RestoreGatewayCapacity') {
            $result=(& $entry -Mode $mode -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64)) | ConvertFrom-Json
            $result.operation | Should Be 'capacity'
            $expected=if ($mode -eq 'ApplyGatewayCapacity') { '48-32' } else { '16-10' }
            $result.target | Should Be $expected
            $handle=[IO.File]::Open($lockPath,'Open','ReadWrite','None')
            try { { & $entry -Mode $mode -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) } | Should Throw }
            finally { $handle.Dispose() }
        }
    }
    It 'uses the existing gateway lock when adding a workstation' {
        $result=(& $entry -Mode AddWorkstation -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) -ClientAddress '192.0.2.41') | ConvertFrom-Json
        $result.operation | Should Be 'add'
        $result.client | Should Be '192.0.2.41'
        $result.certificate | Should Be 'fixture certificate'
        (Test-Path -LiteralPath $lockPath) | Should Be $true
    }
    It 'requires explicit staff scope, holds the lock, and allows restoring exact-client admission' {
        { & $entry -Mode SetStaffNetworks -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) } | Should Throw 'Provide the confirmed'
        { & $entry -Mode ClearStaffNetworks -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) -StaffNetworks '10.0.5.0/24' } | Should Throw
        $result=(& $entry -Mode SetStaffNetworks -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) -StaffNetworks @('10.0.5.0/24','10.0.7.0/24'))|ConvertFrom-Json
        ($result.networks -join ',')|Should Be '10.0.5.0/24,10.0.7.0/24'
        $result.certificate|Should Be 'fixture certificate'
        (Test-Path -LiteralPath $lockPath)|Should Be $true
        $cleared=(& $entry -Mode ClearStaffNetworks -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64))|ConvertFrom-Json
        $cleared.networks.Count|Should Be 0
    }
    It 'rejects an omitted workstation or a workstation passed to another mode' {
        { & $entry -Mode AddWorkstation -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) } | Should Throw 'Provide ClientAddress'
        { & $entry -Mode Status -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) -ClientAddress '192.0.2.41' } | Should Throw 'Provide ClientAddress'
        (Test-Path -LiteralPath $lockPath) | Should Be $false
    }
    It 'refuses a competing mutation before executing a service operation' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { & $entry -Mode Start -ExpectedAddress '192.0.2.98' -ManifestSha256 ('A'*64) } | Should Throw }
        finally { $handle.Dispose() }
    }
}

Describe 'Companion gateway independent shutdown' {
    BeforeEach {
        $script:owner=@{root=$TestDrive;ids=@{};state=@{preparations=@{database='c'*32}}}
        $script:gateway=@{phase='ready';preparations=@{app='a'*32}}
        $script:events=@();$script:failure='';$script:attempts=$null
        Mock Save-OwnedHostState { if ($script:failure -ceq 'state') { throw 'State write failed' } }
        Mock Disable-PilotIis {
            $script:events+='withdraw'
            if ($script:failure -ceq 'IIS') { throw 'IIS owner failed' }
            @()
        }
        Mock Disable-CompanionRuntime {
            $script:events+='runtime'
            $script:attempts=$PreparationRequests
            if ($script:failure -ceq 'runtime') { throw 'Runtime failed' }
            @{verified=$true}
        }
        Mock Read-PilotIisState {
            if ($script:failure -ceq 'readback') { throw 'Readback failed' }
            @{stopped=$true;publicWithdrawn=$true;blockEffective=$true}
        }
    }
    It 'withdraws ingress then stops runtime and retains exact prepared-unused references' {
        $result=Disable-CompanionGateway $script:owner $script:gateway
        $result.verified | Should Be $true
        $script:events | Should Be @('withdraw','runtime')
        $script:attempts.app | Should Be ('a'*32)
        $script:attempts.database | Should Be ('c'*32)
        $script:gateway.phase | Should Be 'disabled'
    }
    foreach ($failure in @('state','IIS','runtime','readback')) {
        It "attempts both boundaries despite $failure error and never reports success" {
            $script:failure=$failure
            $result=Disable-CompanionGateway $script:owner $script:gateway
            $result.verified | Should Be $false
            $script:events | Should Be @('withdraw','runtime')
            $script:gateway.phase | Should Be 'failed'
        }
    }
}

Describe 'Companion gateway observed status' {
    BeforeEach {
        $script:owner=@{root=$TestDrive;ids=@{app='app-id';source='source-id'};state=@{preparations=@{}}}
        $script:gateway=@{phase='ready';address='192.0.2.98';publicSha256='A'*64;backendCertificate='B'*64;preparations=@{}}
        $script:running=$true
        Mock Assert-CompanionGatewayConfiguration {}
        Mock Read-PilotIisState {
            @{siteState='Started';poolState='Started';publicAdmitted=$true;blockEffective=$true;stopped=$false;publicWithdrawn=$false}
        }
        Mock Get-CompanionOwnedService { @{State=$(if ($script:running) { 'Running' } else { 'Stopped' })} }
        Mock Read-CompanionReady { @{bootToken='current';generation_id='c'*64} }
        Mock Read-CompanionStoppedState { @{kind='terminal'} }
        Mock Save-OwnedHostState { throw 'Status cannot write state' }
    }
    It 'requires both current service receipts and admitted IIS' {
        (Read-CompanionGatewayStatus $script:owner $script:gateway).readyVerified | Should Be $true
        Mock Read-CompanionReady { if ($Profile -ceq 'app') { throw 'Stale boot' };@{bootToken='current'} }
        $status=Read-CompanionGatewayStatus $script:owner $script:gateway
        $status.readyVerified | Should Be $false
        $status.errors.Count | Should Be 1
        $status.errors[0] | Should Be 'app-readiness'
        Assert-MockCalled Save-OwnedHostState -Scope It -Exactly 0
    }
    It 'reports only a bounded configuration category for <reason>' -TestCases @(
        @{reason='iis-layout';detail='Existing IIS configuration changed.'},
        @{reason='iis-tls-binding';detail='Pilot public TLS binding differs from enrollment.'},
        @{reason='iis-site-or-binding';detail='Pilot IIS ownership differs from enrollment.'},
        @{reason='iis-pool-ownership';detail='Pilot pool is shared with another site.'},
        @{reason='gateway-configuration';detail='synthetic private certificate content and path'}
    ) {
        param($reason,$detail)
        $script:untrustedGatewayDetail=$detail
        Mock Assert-CompanionGatewayConfiguration { throw $script:untrustedGatewayDetail }
        $status=Read-CompanionGatewayStatus $script:owner $script:gateway
        $status.readyVerified | Should Be $false
        $status.errors.Count | Should Be 1
        $status.errors[0] | Should Be $reason
    }
    It 'retains independent sanitized IIS and database failure categories' {
        Mock Read-PilotIisState { throw 'Pilot firewall ownership differs from enrollment.' }
        Mock Read-CompanionReady { if ($Profile -ceq 'database') { throw 'private DSN' }; @{bootToken='current'} }
        $status=Read-CompanionGatewayStatus $script:owner $script:gateway
        $status.readyVerified | Should Be $false
        ($status.errors -join ',') | Should Be 'firewall-policy,database-readiness'
    }
    It 'cannot promote old ready files when Windows services are stopped' {
        $script:running=$false
        $status=Read-CompanionGatewayStatus $script:owner $script:gateway
        $status.readyVerified | Should Be $false
        $status.disabledVerified | Should Be $false
        Assert-MockCalled Read-CompanionReady -Scope It -Exactly 0
    }
    It 'requires verified containment and configuration to report disabled' {
        $script:running=$false
        Mock Read-PilotIisState { @{stopped=$true;publicWithdrawn=$true;blockEffective=$true} }
        (Read-CompanionGatewayStatus $script:owner $script:gateway).disabledVerified | Should Be $true
        Mock Assert-CompanionGatewayConfiguration { throw 'Certificate expired' }
        $status=Read-CompanionGatewayStatus $script:owner $script:gateway
        $status.disabledVerified | Should Be $false
        $status.stopped.Count | Should Be 2
        Assert-MockCalled Save-OwnedHostState -Scope It -Exactly 0
    }
}
