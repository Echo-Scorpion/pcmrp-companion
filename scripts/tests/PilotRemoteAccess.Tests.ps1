# Windows PowerShell 5.1 / Pester 3+. No service, account or firewall mutations.
$sourcePath = Join-Path $PSScriptRoot '..\Set-PilotRemoteAccess.ps1'
$tokens = $null
$parseErrors = $null
$sourceAst = [Management.Automation.Language.Parser]::ParseFile(
    (Resolve-Path $sourcePath), [ref]$tokens, [ref]$parseErrors)

Describe 'Pilot remote access setup guards' {
    It 'parses with Windows PowerShell' {
        @($parseErrors).Count | Should Be 0
    }

    It 'binds the real local-account cmdlet parameters without creating an account' {
        $command = $sourceAst.Find({ param($node)
            $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -eq 'New-LocalUser'
        }, $true)
        $accountName = 'pcmrp-agent'
        $secret = ConvertTo-SecureString 'WhatIf-only-Aa1!' -AsPlainText -Force
        try {
            # Explicit WhatIf exercises Windows parameter validation, never account creation.
            { & ([scriptblock]::Create($command.Extent.Text + ' -WhatIf -ErrorAction Stop')) } | Should Not Throw
        } finally { $secret.Dispose() }
    }

    It 'refuses installation without an elevated local administrator' {
        $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
        if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            throw 'Run these tests unelevated: this check must exercise the real administrator guard.'
        }
        { & $sourcePath -ExpectedAddress '192.0.2.1' -ClientAddress '192.0.2.2' -PublicKey 'ssh-ed25519 AAAA' } |
            Should Throw 'as Administrator inside the VM'
    }
}

# Execute the production cleanup function in isolation; every OS mutation below is mocked.
$cleanupAst = $sourceAst.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Disable-OwnedAccess'
}, $true)
if (-not $cleanupAst) { throw 'Production cleanup function missing.' }
. ([scriptblock]::Create($cleanupAst.Extent.Text))
$ruleName = 'PCMRP-Pilot-SSH'
$blockRuleName = 'PCMRP-Pilot-SSH-OtherAddresses'
$accountName = 'pcmrp-agent'
$state = [ordered]@{
    accountSid = 'S-1-5-21-111-222-333-1001'
    serviceCreated = $true
    defaultRuleCreated = $true
    allowRuleCreated = $true
    blockRuleCreated = $true
}

Describe 'Pilot access failure cleanup' {
    Mock Get-NetFirewallRule { [pscustomobject]@{Name=$Name} }
    Mock Get-LocalUser { [pscustomobject]@{Name='pcmrp-agent'; SID=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1001')} }
    Mock Get-Service { [pscustomobject]@{Name='sshd'} }
    Mock Disable-NetFirewallRule {}
    Mock Disable-LocalUser {}
    Mock Stop-Service {}
    Mock Set-Service {}
    BeforeEach {
        Mock Disable-NetFirewallRule {} -ParameterFilter { $Name -eq 'PCMRP-Pilot-SSH' }
        Mock Stop-Service {}
        Mock Get-LocalUser { [pscustomobject]@{Name='pcmrp-agent'; SID=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1001')} }
    }

    It 'disables all owned firewall rules, the account, and SSH startup' {
        Disable-OwnedAccess
        Assert-MockCalled Disable-NetFirewallRule -Times 3 -Exactly -Scope It
        Assert-MockCalled Disable-LocalUser -Times 1 -Exactly -Scope It
        Assert-MockCalled Stop-Service -Times 1 -Exactly -Scope It
        Assert-MockCalled Set-Service -Times 1 -Exactly -Scope It -ParameterFilter { $StartupType -eq 'Disabled' }
    }

    It 'still disables the account and service when the firewall operation fails' {
        Mock Disable-NetFirewallRule { throw 'Firewall unavailable' } -ParameterFilter { $Name -eq 'PCMRP-Pilot-SSH' }
        { Disable-OwnedAccess } | Should Throw 'Firewall unavailable'
        Assert-MockCalled Disable-LocalUser -Times 1 -Exactly -Scope It
        Assert-MockCalled Stop-Service -Times 1 -Exactly -Scope It
        Assert-MockCalled Set-Service -Times 1 -Exactly -Scope It
        Assert-MockCalled Disable-NetFirewallRule -Times 1 -Exactly -Scope It -ParameterFilter { $Name -eq 'OpenSSH-Server-In-TCP' }
    }

    It 'disables startup and the default rule even when stopping the service fails' {
        Mock Stop-Service { throw 'Stop failed' }
        { Disable-OwnedAccess } | Should Throw 'Stop failed'
        Assert-MockCalled Set-Service -Times 1 -Exactly -Scope It -ParameterFilter { $StartupType -eq 'Disabled' }
        Assert-MockCalled Disable-NetFirewallRule -Times 1 -Exactly -Scope It -ParameterFilter { $Name -eq 'OpenSSH-Server-In-TCP' }
    }

    It 'does not disable a colliding account that this attempt never created' {
        $state.accountSid = $null
        try {
            Disable-OwnedAccess
            Assert-MockCalled Disable-LocalUser -Times 0 -Exactly -Scope It
        } finally { $state.accountSid = 'S-1-5-21-111-222-333-1001' }
    }

    It 'does not disable a colliding firewall rule that this attempt never created' {
        $state.allowRuleCreated = $false
        try {
            Disable-OwnedAccess
            Assert-MockCalled Disable-NetFirewallRule -Times 0 -Exactly -Scope It -ParameterFilter { $Name -eq 'PCMRP-Pilot-SSH' }
        } finally { $state.allowRuleCreated = $true }
    }

    It 'preserves a replacement account with a different SID' {
        Mock Get-LocalUser { [pscustomobject]@{Name='pcmrp-agent'; SID=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1002')} }
        { Disable-OwnedAccess } | Should Throw 'Account identity changed'
        Assert-MockCalled Disable-LocalUser -Times 0 -Exactly -Scope It
        Assert-MockCalled Stop-Service -Times 1 -Exactly -Scope It
    }
}

$installAst = $sourceAst.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Install-DisabledSshFeature'
}, $true)
. ([scriptblock]::Create($installAst.Extent.Text))
function Save-SetupState {}
$capabilityName = 'OpenSSH.Server~~~~0.0.1.0'
Describe 'Early feature-install failure' {
    Mock Add-WindowsCapability { [pscustomobject]@{RestartNeeded=$false} }
    Mock Save-SetupState { throw 'Journal unavailable' }
    Mock Get-NetFirewallRule { [pscustomobject]@{Name=$Name; Enabled='False'} }
    Mock Get-Service { [pscustomobject]@{Name='sshd'} }
    Mock Disable-NetFirewallRule {}
    Mock Disable-LocalUser {}
    Mock Stop-Service {}
    Mock Set-Service {}
    It 'revokes both installer resources even when the first journal write fails' {
        $state.accountSid = $null
        $state.serviceCreated = $false
        $state.defaultRuleCreated = $false
        $state.allowRuleCreated = $false
        $state.blockRuleCreated = $false
        try {
            { Install-DisabledSshFeature } | Should Throw 'Journal unavailable'
            Disable-OwnedAccess
            Assert-MockCalled Stop-Service -Times 1 -Exactly -Scope It
            Assert-MockCalled Set-Service -Times 1 -Exactly -Scope It
            Assert-MockCalled Disable-NetFirewallRule -Times 1 -Exactly -Scope It -ParameterFilter { $Name -eq 'OpenSSH-Server-In-TCP' }
            Assert-MockCalled Disable-LocalUser -Times 0 -Exactly -Scope It
        } finally {
            $state.accountSid = 'S-1-5-21-111-222-333-1001'
            $state.serviceCreated = $true
            $state.defaultRuleCreated = $true
            $state.allowRuleCreated = $true
            $state.blockRuleCreated = $true
        }
    }
}

$rangeAst = $sourceAst.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-OtherIPv4Ranges'
}, $true)
. ([scriptblock]::Create($rangeAst.Extent.Text))
Describe 'Firewall source exclusion' {
    It 'blocks all other addresses without including the enrolled workstation' {
        $ranges = @(Get-OtherIPv4Ranges '192.0.2.17')
        $ranges.Count | Should Be 2
        $ranges[0] | Should Be '0.0.0.0-192.0.2.16'
        $ranges[1] | Should Be '192.0.2.18-255.255.255.255'
    }
    It 'carries correctly across an octet boundary' {
        $ranges = @(Get-OtherIPv4Ranges '192.0.2.0')
        $ranges[0] | Should Be '0.0.0.0-192.0.1.255'
        $ranges[1] | Should Be '192.0.2.1-255.255.255.255'
    }
}

$preflightAst = $sourceAst.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-NewSshSetup'
}, $true)
. ([scriptblock]::Create($preflightAst.Extent.Text))
foreach ($functionName in @('Read-EmptySshDirectory', 'Initialize-SshDirectory')) {
    $functionAst = $sourceAst.Find({ param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName
    }, $true)
    . ([scriptblock]::Create($functionAst.Extent.Text))
}
function Set-ProtectedAcl {}
Describe 'Existing empty SSH directory' {
    Mock Get-WindowsCapability { [pscustomobject]@{State='NotPresent'} }
    Mock Get-Service {}
    Mock Get-LocalUser {}
    Mock Get-NetFirewallRule {}
    Mock Set-ProtectedAcl {}
    BeforeEach {
        Mock Get-WindowsCapability { [pscustomobject]@{State='NotPresent'} }
        Mock Get-Acl {
            $acl = [Security.AccessControl.DirectorySecurity]::new()
            $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:PAI(A;OICI;0x1200a9;;;AU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
            return $acl
        }
    }
    It 'accepts an existing empty directory when no server or enrollment exists' {
        $sshRoot = Join-Path $TestDrive 'empty-ssh'
        $accessRoot = Join-Path $TestDrive 'absent-enrollment'
        New-Item -ItemType Directory -Path $sshRoot | Out-Null
        { Assert-NewSshSetup } | Should Not Throw
        $sshDirectory = Assert-NewSshSetup
        Initialize-SshDirectory
        Assert-MockCalled Set-ProtectedAcl -Times 0 -Exactly -Scope It
        @(Get-ChildItem -LiteralPath $sshRoot -Force).Count | Should Be 0
    }
    It 'preserves and rejects an existing configuration file' {
        $sshRoot = Join-Path $TestDrive 'configured-ssh'
        $accessRoot = Join-Path $TestDrive 'absent-enrollment'
        New-Item -ItemType Directory -Path $sshRoot | Out-Null
        $existingConfig = Join-Path $sshRoot 'sshd_config'
        Set-Content -LiteralPath $existingConfig -Value '# Existing configuration'
        $before = (Get-FileHash -LiteralPath $existingConfig).Hash
        { Assert-NewSshSetup } | Should Throw
        (Get-FileHash -LiteralPath $existingConfig).Hash | Should Be $before
    }
    It 'continues to reject an installed server even with an empty directory' {
        Mock Get-WindowsCapability { [pscustomobject]@{State='Installed'} }
        $sshRoot = Join-Path $TestDrive 'missing-ssh'
        $accessRoot = Join-Path $TestDrive 'absent-enrollment'
        { Assert-NewSshSetup } | Should Throw 'Existing SSH installation'
    }
    It 'rejects a folder writable by ordinary users without changing its permissions' {
        $sshRoot = Join-Path $TestDrive 'writable-ssh'
        $accessRoot = Join-Path $TestDrive 'absent-enrollment'
        New-Item -ItemType Directory -Path $sshRoot | Out-Null
        Mock Get-Acl {
            $acl = [Security.AccessControl.DirectorySecurity]::new()
            $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:PAI(A;OICI;FA;;;BU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
            return $acl
        }
        { Assert-NewSshSetup } | Should Throw 'permits access beyond ordinary reads'
        Assert-MockCalled Set-ProtectedAcl -Times 0 -Exactly -Scope It
    }
    It 'rejects new files appearing between preflight and directory initialization' {
        $sshRoot = Join-Path $TestDrive 'changed-ssh'
        $accessRoot = Join-Path $TestDrive 'absent-enrollment'
        New-Item -ItemType Directory -Path $sshRoot | Out-Null
        $sshDirectory = Assert-NewSshSetup
        $newFile = Join-Path $sshRoot 'ssh_config'
        Set-Content -LiteralPath $newFile -Value '# Concurrent client configuration'
        { Initialize-SshDirectory } | Should Throw 'contains existing files'
        (Get-Content -LiteralPath $newFile -Raw).Trim() | Should Be '# Concurrent client configuration'
        Assert-MockCalled Set-ProtectedAcl -Times 0 -Exactly -Scope It
    }
    It 'rejects an empty folder replaced with a junction' {
        $sshRoot = Join-Path $TestDrive 'redirected-ssh'
        $accessRoot = Join-Path $TestDrive 'absent-enrollment'
        New-Item -ItemType Directory -Path $sshRoot | Out-Null
        Mock Get-Item { [pscustomobject]@{PSIsContainer=$true; Attributes=[IO.FileAttributes]::ReparsePoint} }
        { Assert-NewSshSetup } | Should Throw 'not an ordinary directory'
        Assert-MockCalled Set-ProtectedAcl -Times 0 -Exactly -Scope It
    }
}

foreach ($functionName in @('Assert-EnrollmentAcl','Read-ResumableSshSetup')) {
    $resumeAst = $sourceAst.Find({ param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName
    }, $true)
    . ([scriptblock]::Create($resumeAst.Extent.Text))
}

Describe 'Owned pre-account recovery' {
    BeforeEach {
        $accessRoot = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $sshRoot = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $accessRoot, $sshRoot | Out-Null
        $statePath = Join-Path $accessRoot 'ownership.json'
        $sshBin = Join-Path $env:WINDIR 'System32\OpenSSH'
        $expectedBinary = Join-Path $sshBin 'sshd.exe'
        $machineGuid = 'test-machine-only'
        $ExpectedAddress = [ipaddress]'192.0.2.1'
        $ClientAddress = [ipaddress]'192.0.2.2'
        $PreviousClientAddress = $null
        $protectedSddl = 'O:BAG:SYD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'
        $resumeRecord = [ordered]@{
            owner='PCMRP-Pilot-SSH-v1'; machineGuid=$machineGuid
            expectedAddress='192.0.2.1'; clientAddress='192.0.2.2'
            serviceCreated=$true; defaultRuleCreated=$true
            allowRuleCreated=$false; blockRuleCreated=$false; completed=$false
            accountSid=$null; configSha256=$null
            sshDirectoryExisted=$true; sshDirectoryOriginalSddl=$protectedSddl
        }
        $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
        Mock Get-Item { [pscustomobject]@{PSIsContainer=$false; Attributes=[IO.FileAttributes]::Normal} } -ParameterFilter { $LiteralPath -eq $statePath }
        Mock Get-Acl {
            $acl = [Security.AccessControl.DirectorySecurity]::new()
            $acl.SetSecurityDescriptorSddlForm($protectedSddl)
            return $acl
        }
        Mock Test-Path { $true } -ParameterFilter { $LiteralPath -eq $expectedBinary }
        Mock Get-WindowsCapability { [pscustomobject]@{State='Installed'} }
        Mock Get-CimInstance { [pscustomobject]@{State='Stopped'; StartMode='Disabled'; PathName='"' + $expectedBinary + '"'} }
        Mock Get-LocalUser {}
        Mock Get-NetFirewallRule { [pscustomobject]@{Name='OpenSSH-Server-In-TCP'; Enabled='False'} }
        Mock Add-WindowsCapability { throw 'Unexpected reinstall' }
        Mock New-LocalUser { throw 'Unexpected account creation' }
        Mock Set-Service { throw 'Unexpected service mutation' }
        Mock Disable-NetFirewallRule { throw 'Unexpected rule mutation' }
    }

    It 'reads the original journal without mutations for the exact reported checkpoint' {
        $hash = (Get-FileHash -LiteralPath $statePath).Hash
        $saved = Read-ResumableSshSetup
        $saved.serviceCreated | Should Be $true
        $saved.accountSid | Should Be $null
        (Get-FileHash -LiteralPath $statePath).Hash | Should Be $hash
        Assert-MockCalled Add-WindowsCapability -Times 0 -Exactly -Scope It
        Assert-MockCalled New-LocalUser -Times 0 -Exactly -Scope It
        Assert-MockCalled Set-Service -Times 0 -Exactly -Scope It
        Assert-MockCalled Disable-NetFirewallRule -Times 0 -Exactly -Scope It
    }
    It 'rejects another machine or changed enrollment addresses' {
        foreach ($field in @('machineGuid', 'expectedAddress', 'clientAddress', 'owner')) {
            $original = $resumeRecord[$field]
            $resumeRecord[$field] = 'different'
            $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
            { Read-ResumableSshSetup } | Should Throw 'ownership or enrolled addresses'
            $resumeRecord[$field] = $original
        }
    }
    It 'rejects any later checkpoint and malformed or missing flags' {
        foreach ($field in @('allowRuleCreated', 'blockRuleCreated', 'completed', 'serviceCreated', 'defaultRuleCreated')) {
            $original = $resumeRecord[$field]
            $resumeRecord[$field] = -not $original
            $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
            { Read-ResumableSshSetup } | Should Throw 'pre-account checkpoint'
            $resumeRecord[$field] = $original
        }
        $resumeRecord.completed = 'false'
        $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
        { Read-ResumableSshSetup } | Should Throw 'invalid setup state flags'
        $resumeRecord.Remove('completed')
        $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
        { Read-ResumableSshSetup } | Should Throw 'missing completed'
    }
    It 'rejects a recorded account or configuration even if files are absent' {
        foreach ($field in @('accountSid', 'configSha256')) {
            $resumeRecord[$field] = 'already-created'
            $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
            { Read-ResumableSshSetup } | Should Throw 'pre-account checkpoint'
            $resumeRecord[$field] = $null
        }
    }
    It 'rejects an account that was created before journaling' {
        Mock Get-LocalUser { [pscustomobject]@{Name='pcmrp-agent'} }
        { Read-ResumableSshSetup } | Should Throw 'account already exists'
    }
    It 'rejects running, automatic, or replaced SSH services' {
        Mock Get-CimInstance { [pscustomobject]@{State='Running'; StartMode='Disabled'; PathName=$expectedBinary} }
        { Read-ResumableSshSetup } | Should Throw 'stopped and disabled'
        Mock Get-CimInstance { [pscustomobject]@{State='Stopped'; StartMode='Auto'; PathName=$expectedBinary} }
        { Read-ResumableSshSetup } | Should Throw 'stopped and disabled'
        Mock Get-CimInstance { [pscustomobject]@{State='Stopped'; StartMode='Disabled'; PathName=$expectedBinary + ' -f alternate_config'} }
        { Read-ResumableSshSetup } | Should Throw 'stopped and disabled'
    }
    It 'rejects an incomplete feature installation' {
        Mock Get-WindowsCapability { [pscustomobject]@{State='InstallPending'} }
        { Read-ResumableSshSetup } | Should Throw 'not fully installed'
    }
    It 'rejects an enabled default rule, an existing scoped rule, and failed enumeration' {
        Mock Get-NetFirewallRule { [pscustomobject]@{Name='OpenSSH-Server-In-TCP'; Enabled='True'} }
        { Read-ResumableSshSetup } | Should Throw 'default SSH rule is enabled'
        Mock Get-NetFirewallRule { [pscustomobject]@{Name='PCMRP-Pilot-SSH'; Enabled='False'} }
        { Read-ResumableSshSetup } | Should Throw 'enrollment rules exist'
        Mock Get-NetFirewallRule { throw 'Policy unavailable' }
        { Read-ResumableSshSetup } | Should Throw 'Policy unavailable'
    }
    It 'checks effective policy as well as local policy' {
        Mock Get-NetFirewallRule {
            [pscustomobject]@{Name='OpenSSH-Server-In-TCP'; Enabled=if ($PolicyStore -eq 'ActiveStore') {'True'} else {'False'}}
        }
        { Read-ResumableSshSetup } | Should Throw 'default SSH rule is enabled'
    }
    It 'preserves unexpected enrollment and SSH files' {
        $extra = Join-Path $accessRoot 'authorized_keys'
        Set-Content -LiteralPath $extra -Value 'existing'
        { Read-ResumableSshSetup } | Should Throw 'unexpected enrollment files'
        (Get-Content -LiteralPath $extra) | Should Be 'existing'
    }
    It 'rejects SSH configuration left by any later work' {
        $extra = Join-Path $sshRoot 'sshd_config'
        Set-Content -LiteralPath $extra -Value '# existing'
        { Read-ResumableSshSetup } | Should Throw 'contains existing files'
        (Get-Content -LiteralPath $extra) | Should Be '# existing'
    }
    It 'rejects a journal readable by another identity' {
        Mock Get-Acl {
            $acl = [Security.AccessControl.DirectorySecurity]::new()
            $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:PAI(A;OICI;FR;;;BU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
            return $acl
        }
        { Read-ResumableSshSetup } | Should Throw 'administrator-only'
    }
    It 'rejects a redirected journal without reading or changing its target' {
        Mock Get-Item { [pscustomobject]@{PSIsContainer=$false; Attributes=[IO.FileAttributes]::ReparsePoint} } -ParameterFilter { $LiteralPath -eq $statePath }
        { Read-ResumableSshSetup } | Should Throw 'not ordinary files/directories'
    }
    It 'rejects changed original SSH folder permissions' {
        $resumeRecord.sshDirectoryOriginalSddl = 'different'
        $resumeRecord | ConvertTo-Json | Set-Content -LiteralPath $statePath
        { Read-ResumableSshSetup } | Should Throw 'original permissions changed'
    }
    It 'continues after feature installation and keeps ownership for failure cleanup' {
        $state = Read-ResumableSshSetup
        $Mode = 'Resume'
        $mainTry = $sourceAst.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] } | Select-Object -Last 1
        Mock Initialize-SshDirectory {}
        Mock New-LocalUser { throw 'Reached account step' }
        Mock Disable-OwnedAccess {}
        Mock Write-Warning {}
        { & ([scriptblock]::Create($mainTry.Extent.Text)) } | Should Throw 'Reached account step'
        Assert-MockCalled Add-WindowsCapability -Times 0 -Exactly -Scope It
        Assert-MockCalled New-LocalUser -Times 1 -Exactly -Scope It
        Assert-MockCalled Disable-OwnedAccess -Times 1 -Exactly -Scope It
        $state.serviceCreated | Should Be $true
        $state.defaultRuleCreated | Should Be $true
    }
}
