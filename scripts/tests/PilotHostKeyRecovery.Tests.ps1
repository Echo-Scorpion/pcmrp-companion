# Windows PowerShell 5.1 / Pester 3+. No service, account or firewall mutations.
$sourcePath = Join-Path $PSScriptRoot '..\Set-PilotRemoteAccess.ps1'
$tokens = $null
$parseErrors = $null
$sourceAst = [Management.Automation.Language.Parser]::ParseFile(
    (Resolve-Path $sourcePath), [ref]$tokens, [ref]$parseErrors)

foreach ($functionAst in $sourceAst.FindAll({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst]
}, $true)) {
    . ([scriptblock]::Create($functionAst.Extent.Text))
}

Describe 'Generated host private key protection' {
    BeforeEach {
        $sshRoot = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $sshRoot | Out-Null
        $administratorSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
        $systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
        $script:keyAcls = @{}
        foreach ($name in @('ssh_host_rsa_key', 'ssh_host_ecdsa_key', 'ssh_host_ed25519_key')) {
            $path = Join-Path $sshRoot $name
            Set-Content -LiteralPath $path -Value ('Fixture bytes for ' + $name)
            $acl = [Security.AccessControl.FileSecurity]::new()
            # Same ownership/access pattern as the VM, with a synthetic machine SID.
            $acl.SetSecurityDescriptorSddlForm('O:S-1-5-21-111-222-333-1003G:SYD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1301bf;;;S-1-5-21-111-222-333-1003)')
            $script:keyAcls[$path] = $acl
        }
        Mock Get-Acl { $script:keyAcls[$LiteralPath] }
        Mock Set-Acl { foreach ($itemPath in $LiteralPath) { $script:keyAcls[$itemPath] = $AclObject } }
    }
    It 'removes the generating user ownership/access while preserving all key bytes' {
        $before = @(Get-HostPrivateKeyFiles)
        Protect-HostPrivateKeys
        foreach ($key in $before) {
            (Get-FileHash -LiteralPath $key.Path).Hash | Should Be $key.Hash
            $acl = Get-Acl -LiteralPath $key.Path
            $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value | Should Be 'S-1-5-32-544'
            $acl.AreAccessRulesProtected | Should Be $true
            $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
            $rules.Count | Should Be 2
            @($rules | Where-Object { $_.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544') }).Count | Should Be 0
        }
    }
    It 'does not alter any permissions when one key is missing' {
        Remove-Item -LiteralPath (Join-Path $sshRoot 'ssh_host_ecdsa_key')
        { Protect-HostPrivateKeys } | Should Throw
        Assert-MockCalled Set-Acl -Times 0 -Exactly -Scope It
    }
    It 'stops when Windows rejects a key permission change' {
        Mock Set-Acl { throw 'ACL update failed' }
        { Protect-HostPrivateKeys } | Should Throw 'ACL update failed'
    }
}

# Pipeline adapters retain the cmdlets' selection shape but accept test fixtures, not CIM objects.
foreach ($name in @('Get-NetFirewallPortFilter','Get-NetFirewallAddressFilter','Get-NetFirewallApplicationFilter',
    'Get-NetFirewallServiceFilter','Get-NetFirewallInterfaceFilter','Get-NetFirewallInterfaceTypeFilter','Get-NetFirewallSecurityFilter')) {
    Set-Item -Path "Function:$name" -Value { param([Parameter(ValueFromPipeline)]$InputObject) process {} }
}

Describe 'Configured host-key recovery' {
    BeforeEach {
        $accountName = 'pcmrp-agent'
        $ruleName = 'PCMRP-Pilot-SSH'
        $blockRuleName = 'PCMRP-Pilot-SSH-OtherAddresses'
        $capabilityName = 'OpenSSH.Server~~~~0.0.1.0'
        $Mode = 'RepairHostKeys'
        $machineGuid = 'test-machine'
        $ExpectedAddress = [ipaddress]'192.0.2.1'
        $ClientAddress = [ipaddress]'192.0.2.2'
        $PreviousClientAddress = $null
        $sshBin = Join-Path $env:WINDIR 'System32\OpenSSH'
        $expectedBinary = Join-Path $sshBin 'sshd.exe'
        $sshRoot = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $accessRoot = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $sshRoot,$accessRoot | Out-Null
        $configPath = Join-Path $sshRoot 'sshd_config'
        $statePath = Join-Path $accessRoot 'ownership.json'
        $publicPath = Join-Path $sshRoot 'ssh_host_ed25519_key.pub'
        $PublicKey = 'ssh-ed25519 AAAA fixture-client'
        Set-Content -LiteralPath $publicPath -Value 'ssh-ed25519 AAAA fixture-host'
        Mock Get-Content { [IO.File]::ReadAllText($LiteralPath) } -ParameterFilter { $LiteralPath -eq $publicPath }
        Set-Content -LiteralPath $configPath -Value '# Fixture config'
        Set-Content -LiteralPath (Join-Path $accessRoot 'authorized_keys') -Value $PublicKey
        foreach ($name in @('ssh_host_rsa_key','ssh_host_ecdsa_key','ssh_host_ed25519_key')) {
            Set-Content -LiteralPath (Join-Path $sshRoot $name) -Value 'Fixture private bytes'
        }
        $identity = [pscustomobject]@{User=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1003')}
        $fixtureUser = [pscustomobject]@{SID=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1005'); Enabled=$false}
        $fixtureAcl = [Security.AccessControl.FileSecurity]::new()
        $fixtureAcl.SetSecurityDescriptorSddlForm('O:BAG:SYD:P(A;;FA;;;SY)(A;;FA;;;BA)')
        $state = [pscustomobject]@{
            owner='PCMRP-Pilot-SSH-v1'; machineGuid=$machineGuid
            expectedAddress='192.0.2.1'; clientAddress='192.0.2.2'
            serviceCreated=$true; defaultRuleCreated=$true; allowRuleCreated=$true; blockRuleCreated=$true
            completed=$false; accountSid=$fixtureUser.SID.Value; configSha256=(Get-FileHash -LiteralPath $configPath).Hash
            sshDirectoryExisted=$true; sshDirectoryOriginalSddl=$fixtureAcl.Sddl
        }
        $state | ConvertTo-Json | Set-Content -LiteralPath $statePath
        Mock Get-Acl { $fixtureAcl }
        Mock Get-WindowsCapability { [pscustomobject]@{State='Installed'} }
        Mock Get-CimInstance { [pscustomobject]@{State='Stopped'; StartMode='Disabled'; StartName='LocalSystem'; PathName=$expectedBinary} }
        Mock Test-Path { $true } -ParameterFilter { $LiteralPath -eq $expectedBinary }
        Mock Get-LocalUser { $fixtureUser }
        Mock Get-LocalGroupMember {}
        Mock Get-NetFirewallRule {
            if (-not $Name) { return [pscustomobject]@{Name='OpenSSH-Server-In-TCP';Enabled='False'} }
            [pscustomobject]@{Name=$Name;Enabled='False';Action=if($Name -eq $ruleName){'Allow'}else{'Block'};Direction='Inbound';Profile='Any'}
        }
        Mock Get-NetFirewallPortFilter { [pscustomobject]@{Protocol='TCP';LocalPort='22';RemotePort='Any'} }
        Mock Get-NetFirewallAddressFilter {
            [pscustomobject]@{LocalAddress='192.0.2.1';RemoteAddress=if($InputObject.Name -eq $ruleName){@('192.0.2.2')}else{@(Get-OtherIPv4Ranges $ClientAddress)}}
        }
        Mock Get-NetFirewallApplicationFilter { [pscustomobject]@{Program=$expectedBinary;Package='Any'} }
        Mock Get-NetFirewallServiceFilter { [pscustomobject]@{Service='Any'} }
        Mock Get-NetFirewallInterfaceFilter { [pscustomobject]@{InterfaceAlias='Any'} }
        Mock Get-NetFirewallInterfaceTypeFilter { [pscustomobject]@{InterfaceType='Any'} }
        Mock Get-NetFirewallSecurityFilter { [pscustomobject]@{Authentication='NotRequired';Encryption='NotRequired';OverrideBlockRules='False';LocalUser='Any';RemoteUser='Any';RemoteMachine='Any'} }
        Mock Set-Acl { throw 'Preflight must not alter permissions' }
        Mock Start-Service { throw 'Preflight must not start services' }
        Mock Enable-LocalUser { throw 'Preflight must not enable accounts' }
        Mock Add-WindowsCapability { throw 'Repair must not reinstall' }
        Mock New-LocalUser { throw 'Repair must not recreate the account' }
        Mock New-NetFirewallRule { throw 'Repair must not recreate rules' }
        Mock Save-SetupState { $state | ConvertTo-Json | Set-Content -LiteralPath $statePath }
        $mainTry = $sourceAst.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] } | Select-Object -Last 1
    }
    It 'accepts the owned disabled configured checkpoint without mutations' {
        $saved = Read-ResumableSshSetup -Configured
        $saved.accountSid | Should Be $state.accountSid
        Assert-MockCalled Set-Acl -Times 0 -Exactly -Scope It
        Assert-MockCalled Start-Service -Times 0 -Exactly -Scope It
    }
    It 'rejects completed enrollment and a replaced or enabled account' {
        $state.completed = $true
        $state | ConvertTo-Json | Set-Content -LiteralPath $statePath
        { Read-ResumableSshSetup -Configured } | Should Throw
        $state.completed = $false
        $state | ConvertTo-Json | Set-Content -LiteralPath $statePath
        $fixtureUser.Enabled = $true
        { Read-ResumableSshSetup -Configured } | Should Throw 'disabled account'
        $fixtureUser.Enabled = $false
        $fixtureUser.SID = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1999')
        { Read-ResumableSshSetup -Configured } | Should Throw 'disabled account'
    }
    It 'rejects changed configuration bytes or enrolled public key' {
        Set-Content -LiteralPath $configPath -Value '# changed'
        { Read-ResumableSshSetup -Configured } | Should Throw 'public key changed'
        Set-Content -LiteralPath $configPath -Value '# Fixture config'
        Set-Content -LiteralPath (Join-Path $accessRoot 'authorized_keys') -Value 'ssh-ed25519 BBBB'
        { Read-ResumableSshSetup -Configured } | Should Throw 'public key changed'
    }
    It 'rejects changed firewall addresses' {
        Mock Get-NetFirewallAddressFilter { [pscustomobject]@{LocalAddress='192.0.2.1';RemoteAddress='Any'} }
        { Read-ResumableSshSetup -Configured } | Should Throw 'rule filters changed'
    }
    It 'rejects interface restrictions that would narrow the block rule' {
        Mock Get-NetFirewallInterfaceFilter { [pscustomobject]@{InterfaceAlias='Other adapter'} }
        { Read-ResumableSshSetup -Configured } | Should Throw 'rule filters changed'
    }
    It 'rejects firewall security restrictions that would narrow the block rule' {
        Mock Get-NetFirewallSecurityFilter { [pscustomobject]@{Authentication='Required';Encryption='NotRequired';OverrideBlockRules='False';LocalUser='Any';RemoteUser='Any';RemoteMachine='Any'} }
        { Read-ResumableSshSetup -Configured } | Should Throw 'rule filters changed'
    }
    It 'rejects a service running under another identity' {
        Mock Get-CimInstance { [pscustomobject]@{State='Stopped';StartMode='Disabled';StartName='Other';PathName=$expectedBinary} }
        { Read-ResumableSshSetup -Configured } | Should Throw 'SSH service must'
    }
    It 'rejects a missing host public key before any activation or completion' {
        Remove-Item -LiteralPath $publicPath
        { Read-ResumableSshSetup -Configured } | Should Throw
        $state.completed | Should Be $false
        Assert-MockCalled Start-Service -Times 0 -Exactly -Scope It
        Assert-MockCalled Enable-LocalUser -Times 0 -Exactly -Scope It
    }
    It 'rejects a host public key that becomes unreadable before activation' {
        Mock Get-Content { throw 'Public key unreadable' } -ParameterFilter { $LiteralPath -eq $publicPath }
        Mock Disable-OwnedAccess {}
        Mock Write-Warning {}
        { & ([scriptblock]::Create($mainTry.Extent.Text)) } | Should Throw 'Public key unreadable'
        $state.completed | Should Be $false
        Assert-MockCalled Start-Service -Times 0 -Exactly -Scope It
        Assert-MockCalled Enable-LocalUser -Times 0 -Exactly -Scope It
    }
    It 'repairs without reinstalling, recreating keys/accounts/rules, then enables the existing account' {
        Mock Protect-HostPrivateKeys {}
        Mock Assert-SshConfiguration {}
        Mock Enable-NetFirewallRule {}
        Mock Set-Service {}
        Mock Start-Service {}
        Mock Start-Sleep {}
        Mock Enable-LocalUser {}
        Mock Save-SetupState {}
        Mock Get-NetFirewallRule { [pscustomobject]@{Enabled='True'} }
        Mock Get-CimInstance { [pscustomobject]@{State='Running';ProcessId=1234} }
        Mock Get-NetTCPConnection { [pscustomobject]@{LocalPort=22;LocalAddress='192.0.2.1';OwningProcess=1234} }
        $result = & ([scriptblock]::Create($mainTry.Extent.Text)) | ConvertFrom-Json
        $result.hostPublicKey | Should Be 'ssh-ed25519 AAAA'
        $state.completed | Should Be $true
        Assert-MockCalled Protect-HostPrivateKeys -Times 1 -Exactly -Scope It
        Assert-MockCalled Enable-LocalUser -Times 1 -Exactly -Scope It
        Assert-MockCalled Enable-NetFirewallRule -Times 2 -Exactly -Scope It
        Assert-MockCalled Add-WindowsCapability -Times 0 -Exactly -Scope It
        Assert-MockCalled New-LocalUser -Times 0 -Exactly -Scope It
        Assert-MockCalled New-NetFirewallRule -Times 0 -Exactly -Scope It
    }
    It 'keeps the account disabled and runs cleanup if the restarted service dies' {
        Mock Protect-HostPrivateKeys {}
        Mock Assert-SshConfiguration {}
        Mock Enable-NetFirewallRule {}
        Mock Set-Service {}
        Mock Start-Service {}
        Mock Start-Sleep {}
        Mock Get-NetFirewallRule { [pscustomobject]@{Enabled='True'} }
        Mock Get-CimInstance { [pscustomobject]@{State='Stopped';ProcessId=0} }
        Mock Get-NetTCPConnection {}
        Mock Disable-OwnedAccess {}
        Mock Write-Warning {}
        { & ([scriptblock]::Create($mainTry.Extent.Text)) } | Should Throw 'did not remain running'
        $state.completed | Should Be $false
        Assert-MockCalled Enable-LocalUser -Times 0 -Exactly -Scope It
        Assert-MockCalled Disable-OwnedAccess -Times 1 -Exactly -Scope It
        Assert-MockCalled Enable-NetFirewallRule -Times 0 -Exactly -Scope It -ParameterFilter {$Name -eq $ruleName}
    }
    It 'requires an explicit previous address before accepting a changed workstation' {
        $ClientAddress = [ipaddress]'192.0.2.3'
        { Read-ResumableSshSetup -Configured } | Should Throw 'enrolled addresses'
        $PreviousClientAddress = [ipaddress]'192.0.2.2'
        # These are the original rules being inspected before the source update.
        Mock Get-NetFirewallAddressFilter {
            [pscustomobject]@{LocalAddress='192.0.2.1';RemoteAddress=if($InputObject.Name -eq $ruleName){@('192.0.2.2')}else{@(Get-OtherIPv4Ranges ([ipaddress]'192.0.2.2'))}}
        }
        { Read-ResumableSshSetup -Configured } | Should Not Throw
    }
    It 'updates only the AllowUsers source and the two owned disabled rule scopes' {
        $PreviousClientAddress = [ipaddress]'192.0.2.2'
        $ClientAddress = [ipaddress]'192.0.2.3'
        Set-Content -LiteralPath $configPath -Value "Port 22`nAllowUsers pcmrp-agent@192.0.2.2`nPasswordAuthentication no"
        $before = (Get-Content -LiteralPath $configPath -Raw)
        $beforeKey = (Get-FileHash -LiteralPath (Join-Path $sshRoot 'ssh_host_ed25519_key')).Hash
        $script:scopes = @{}
        Mock Set-NetFirewallRule { $script:scopes[[string]$Name] = @($RemoteAddress) }
        Mock Get-NetFirewallAddressFilter {
            [pscustomobject]@{LocalAddress='192.0.2.1';RemoteAddress=$script:scopes[[string]$InputObject.Name]}
        }
        Mock Save-SetupState {}
        Update-RecoveredClientAddress
        (Get-Content -LiteralPath $configPath -Raw) | Should Be ($before.Replace('pcmrp-agent@192.0.2.2','pcmrp-agent@192.0.2.3'))
        $state.clientAddress | Should Be '192.0.2.3'
        $state.configSha256 | Should Be (Get-FileHash -LiteralPath $configPath).Hash
        (Get-FileHash -LiteralPath (Join-Path $sshRoot 'ssh_host_ed25519_key')).Hash | Should Be $beforeKey
        Assert-MockCalled Set-NetFirewallRule -Times 2 -Exactly -Scope It
        Assert-MockCalled Set-NetFirewallRule -Times 1 -Exactly -Scope It -ParameterFilter {$Name -eq $ruleName -and [string]$RemoteAddress -eq '192.0.2.3'}
        Assert-MockCalled Start-Service -Times 0 -Exactly -Scope It
    }
    It 'restores original configuration, journal and rules after each write failure, allowing retry' {
        $PreviousClientAddress = [ipaddress]'192.0.2.2'
        $ClientAddress = [ipaddress]'192.0.2.3'
        $originalText = "Port 22`r`nAllowUsers pcmrp-agent@192.0.2.2`r`nPasswordAuthentication no`r`n"
        foreach ($failure in @('block','allow','config','journal')) {
            Set-Content -LiteralPath $configPath -Value $originalText -Encoding ASCII -NoNewline
            $state.clientAddress = '192.0.2.2'
            $state.configSha256 = (Get-FileHash -LiteralPath $configPath).Hash
            $state | ConvertTo-Json | Set-Content -LiteralPath $statePath
            $script:failStep = $failure
            $script:scopes = @{}
            $script:scopes[$ruleName] = @('192.0.2.2')
            $script:scopes[$blockRuleName] = @(Get-OtherIPv4Ranges ([ipaddress]'192.0.2.2'))
            Mock Set-NetFirewallRule {
                $step = if ($Name -eq $ruleName) {'allow'} else {'block'}
                if ($script:failStep -eq $step) { $script:failStep = ''; throw 'Injected source write failure' }
                $script:scopes[[string]$Name] = @($RemoteAddress)
            }
            Mock Get-NetFirewallAddressFilter {
                [pscustomobject]@{LocalAddress='192.0.2.1';RemoteAddress=$script:scopes[[string]$InputObject.Name]}
            }
            Mock Save-SetupState {
                if ($script:failStep -eq 'journal') { $script:failStep = ''; throw 'Injected source write failure' }
                $state | ConvertTo-Json | Set-Content -LiteralPath $statePath
            }
            Mock Set-Content {
                if ($script:failStep -eq 'config') { $script:failStep = ''; throw 'Injected source write failure' }
                [IO.File]::WriteAllText([string]$LiteralPath, [string]$Value, [Text.Encoding]::ASCII)
            } -ParameterFilter { $LiteralPath -eq $configPath }
            { Update-RecoveredClientAddress } | Should Throw 'Injected source write failure'
            (Get-Content -LiteralPath $configPath -Raw) | Should Be $originalText
            $state.clientAddress | Should Be '192.0.2.2'
            $state.configSha256 | Should Be (Get-FileHash -LiteralPath $configPath).Hash
            { Read-ResumableSshSetup -Configured } | Should Not Throw
            { Update-RecoveredClientAddress } | Should Not Throw
            $state.clientAddress | Should Be '192.0.2.3'
            Assert-MockCalled Start-Service -Times 0 -Exactly -Scope It
        }
    }
}
