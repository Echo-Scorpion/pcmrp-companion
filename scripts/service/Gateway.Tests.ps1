# Synthetic local installation records; all privileged boundaries substituted.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }

Describe 'Companion retained private owner admission' {
    BeforeEach {
        $script:fixedRoot=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path $script:fixedRoot
        $script:ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        $script:windowsIds=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'}
        $record=@{schema='companion-private-install-1';phase='private-installed';root=$script:fixedRoot;address='192.0.2.98';packageIdentity='F'*64;
            baselineSha256='a'*64;generationId='b'*64;token=[guid]::NewGuid().ToString('N');sourceInstanceId=$script:ids.source;enrollment=$script:ids;identities=$script:windowsIds}
        Write-PilotNewJson (Join-Path $script:fixedRoot 'ownership.json') $record
        Mock Assert-PilotAdministrator {}
        Mock Assert-PilotAssignedAddress {}
        Mock Get-CompanionInstallationRoot { $script:fixedRoot }
        Mock Assert-PilotDescriptor {}
        Mock Assert-CompanionIdentities {}
        Mock Get-CompanionRuntimeIdentities { $script:windowsIds }
        Mock Assert-PilotTreeAccess {}
        Mock Read-CompanionPayload { @{files=@()} }
        Mock Read-PilotBackendEnrollment { 'C'*64 }
    }
    It 'reads nested protected ownership through the bounded general reader' {
        $owner=Read-CompanionInstalledOwner '192.0.2.98' ('F'*64)
        $owner.ids.source | Should Be $script:ids.source
        $owner.backendCertificate | Should Be ('C'*64)
        Assert-MockCalled Assert-CompanionIdentities -Scope It -Exactly 2
        Assert-MockCalled Read-PilotBackendEnrollment -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' -and $Instance -ceq $script:ids.app }
    }
    It 'refuses a failed installation or a changed selected package before payload admission' {
        { Read-CompanionInstalledOwner '192.0.2.98' ('E'*64) } | Should Throw 'installation differs'
        $record.phase='failed'
        [IO.File]::WriteAllText((Join-Path $script:fixedRoot 'ownership.json'),($record | ConvertTo-Json -Depth 8))
        { Read-CompanionInstalledOwner '192.0.2.98' ('F'*64) } | Should Throw 'installation differs'
        Assert-MockCalled Read-CompanionPayload -Scope It -Exactly 0
    }
    It 'refuses a changed Windows service identity before accepting access or payload' {
        $script:windowsIds=@{app='S-1-5-80-9-2-3-4-5';database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'}
        { Read-CompanionInstalledOwner '192.0.2.98' ('F'*64) } | Should Throw 'Windows identity differs'
        Assert-MockCalled Assert-PilotTreeAccess -Scope It -Exactly 0
    }
}

Describe 'Companion disabled gateway installation' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($name in @('admin','site')) { $null=New-Item -ItemType Directory -Path (Join-Path $root $name) -Force }
        $script:owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')};plan=@{};backendCertificate='D'*64;
            state=@{token=[guid]::NewGuid().ToString('N');address='192.0.2.98';signingSha256='A'*64;signingCertificate='A'*40;identities=@{pool='S-1-5-82-1-2-3-4-5'}}}
        $script:events=@();$script:failure='';$script:states=@()
        Mock Assert-PilotHostPrerequisites {}
        Mock Read-CompanionInstalledOwner { if ($script:failure -eq 'owner') { throw 'Wrong owner' };$script:owner }
        Mock Assert-CompanionServicesStopped { $script:events+='stopped' }
        Mock Assert-CompanionGatewayFree { if (Test-Path -LiteralPath (Join-Path $Owner.root 'admin/gateway')) { throw 'Retained gateway' };$script:events+='free' }
        Mock Read-PilotHostCertificate { @{keyPath='fixture-key';sha256='A'*64} }
        Mock Assert-PilotDescriptor {}
        Mock Get-Acl { $null }
        Mock New-PilotDirectory { $null=New-Item -ItemType Directory -Path $Path }
        Mock Save-OwnedHostState { $script:states+=$Enrollment.phase;if ($script:failure -eq 'state') { throw 'State write failed' } }
        Mock New-OwnedHostCertificate { $script:events+='certificate';@{thumbprint='B'*40;keyPath='fixture-tls';sha256='C'*64;public=[byte[]]@(1,2,3)} }
        Mock Set-PilotTreeAccess { $script:events+='permissions' }
        Mock Grant-PilotSigningKey { $script:events+='key';if ($script:failure -eq 'key') { throw 'Key grant failed' } }
        Mock New-PilotIisSite {
            if ($Enrollment.capacityProfile -cne '48-32') { throw 'Expected new Companion capacity enrollment.' }
            $script:events+='site';if ($script:failure -eq 'site') { throw 'Site commit failed' }
        }
        Mock New-PilotFirewall { $script:events+='firewall';if ($script:failure -eq 'firewall') { throw 'Firewall commit failed' } }
        Mock Assert-CompanionGatewayConfiguration { $script:events+='configuration';if ($script:failure -eq 'configuration') { throw 'Changed configuration' } }
        Mock Read-PilotIisState { @{stopped=$true;publicWithdrawn=($script:failure -ne 'public');blockEffective=$true} }
        Mock Disable-PilotIis { $script:events+='iis-stop';if ($script:failure -eq 'iis-cleanup') { throw 'IIS inspection failed' };@() }
        Mock Disable-CompanionRuntime { $script:events+='runtime-stop';@{verified=$true} }
        Mock Start-CompanionPrivateService { throw 'Gateway installation must not start services' }
        Mock Start-PilotIis { throw 'Gateway installation must not expose ingress' }
    }
    It 'installs only stopped scoped ingress and keeps the private enrollment unchanged' {
        $gateway=Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64)
        $gateway.phase | Should Be 'disabled'
        $gateway.instanceId | Should Be $script:owner.ids.app
        $gateway.poolSid | Should Be $script:owner.state.identities.pool
        ($script:events -join ',') | Should Be 'stopped,free,certificate,permissions,key,site,firewall,configuration,stopped'
        $script:states | Should Be @('installing','installing','disabled')
        [xml]$config=Get-Content -LiteralPath (Join-Path $root 'site/web.config') -Raw
        $config.configuration.'system.webServer'.handlers.add.type | Should Be 'Pcmrp.CompanionBridge.ServiceHandler, Pcmrp.BridgeProof'
        Assert-MockCalled New-PilotIisSite -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' }
        Assert-MockCalled New-PilotFirewall -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' }
        Assert-MockCalled Start-CompanionPrivateService -Scope It -Exactly 0
        Assert-MockCalled Start-PilotIis -Scope It -Exactly 0
        Test-Path -LiteralPath (Join-Path $root 'ownership.json') | Should Be $false
    }
    It 'preserves the matching service audience created by private acceptance' {
        $audience='urn:pcmrp:companion:'+([guid]$script:owner.ids.app).ToString('N')
        $path=Join-Path $root 'site/audience.txt'
        [IO.File]::WriteAllText($path,$audience)
        $before=(Get-FileHash -LiteralPath $path).Hash
        $null=Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64)
        (Get-FileHash -LiteralPath $path).Hash | Should Be $before
    }
    foreach ($failure in @('state','key','site','firewall','configuration','public')) {
        It "retains $failure failure and independently withdraws IIS and stops services" {
            $script:failure=$failure
            { Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64) } | Should Throw 'gateway installation failed'
            $script:events[-2..-1] | Should Be @('iis-stop','runtime-stop')
            $script:states[-1] | Should Be 'failed'
            Test-Path -LiteralPath (Join-Path $root 'admin/gateway') | Should Be $true
        }
    }
    It 'still stops private services when IIS cleanup unexpectedly throws' {
        $script:failure='iis-cleanup'
        Mock Assert-CompanionGatewayConfiguration { throw 'Synthetic configuration failure' }
        { Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64) } | Should Throw
        Assert-MockCalled Disable-CompanionRuntime -Scope It -Exactly 1
        $script:states[-1] | Should Be 'failed'
    }
    It 'rejects foreign private enrollment or a VM-local client before creating resources' {
        $script:failure='owner'
        { Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64) } | Should Throw 'Wrong owner'
        { Install-CompanionGateway '192.0.2.98' '192.0.2.98' ('F'*64) } | Should Throw 'separate workstation'
        Assert-MockCalled New-OwnedHostCertificate -Scope It -Exactly 0
        Test-Path -LiteralPath (Join-Path $root 'admin/gateway') | Should Be $false
    }
    It 'retains a conflicting audience and refuses reinstallation after an attempt' {
        [IO.File]::WriteAllText((Join-Path $root 'site/audience.txt'),'different')
        { Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64) } | Should Throw 'audience'
        Get-Content -LiteralPath (Join-Path $root 'site/audience.txt') -Raw | Should Be 'different'
        { Install-CompanionGateway '192.0.2.98' '192.0.2.20' ('F'*64) } | Should Throw 'Retained gateway'
        Assert-MockCalled New-PilotIisSite -Scope It -Exactly 0
    }
}
