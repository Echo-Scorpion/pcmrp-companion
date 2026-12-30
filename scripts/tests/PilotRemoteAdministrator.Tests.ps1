# Windows PowerShell 5.1 / Pester 3+. Every account mutation is mocked.
$source = Join-Path $PSScriptRoot '..\Set-PilotRemoteAdministrator.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $source), [ref]$tokens, [ref]$parseErrors)
foreach ($function in $ast.FindAll({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst]
}, $false)) { . ([scriptblock]::Create($function.Extent.Text)) }
$administratorsSid = 'S-1-5-32-544'
$testUser = [pscustomobject]@{Name='pcmrp-agent'; SID=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-111-222-333-1001')}

Describe 'Existing SSH administrator enrollment' {
    It 'parses on Windows PowerShell' { @($parseErrors).Count | Should Be 0 }
    It 'accepts the existing completed enrollment only' {
        $state = [pscustomobject]@{owner='PCMRP-Pilot-SSH-v1'; machineGuid='fixture-vm'; expectedAddress='192.0.2.1'; completed=$true; accountSid=$testUser.SID.Value}
        { Assert-EnrollmentIdentity $state $testUser 'fixture-vm' '192.0.2.1' } | Should Not Throw
        { Assert-EnrollmentIdentity $state $testUser 'other-vm' '192.0.2.1' } | Should Throw
        { Assert-EnrollmentIdentity $state $testUser 'fixture-vm' '192.0.2.2' } | Should Throw
        $state.accountSid = 'S-1-5-21-111-222-333-9999'
        { Assert-EnrollmentIdentity $state $testUser 'fixture-vm' '192.0.2.1' } | Should Throw
    }
    It 'rejects incomplete enrollment' {
        $state = [pscustomobject]@{owner='PCMRP-Pilot-SSH-v1'; machineGuid='fixture-vm'; expectedAddress='192.0.2.1'; completed=$false; accountSid=$testUser.SID.Value}
        { Assert-EnrollmentIdentity $state $testUser 'fixture-vm' '192.0.2.1' } | Should Throw
    }
    It 'requires source restriction and the dedicated key even after group matching changes' {
        $lines = @('authenticationmethods publickey', 'passwordauthentication no', 'pubkeyauthentication yes',
            'allowusers pcmrp-agent@192.0.2.2', 'authorizedkeysfile C:/fixture/authorized_keys',
            'permittty no', 'allowtcpforwarding no', 'allowagentforwarding no')
        { Assert-EffectiveRestrictions $lines '192.0.2.2' 'C:/fixture/authorized_keys' } | Should Not Throw
        foreach ($line in $lines) {
            { Assert-EffectiveRestrictions @($lines | Where-Object { $_ -ne $line }) '192.0.2.2' 'C:/fixture/authorized_keys' } | Should Throw
        }
        { Assert-EffectiveRestrictions $lines '192.0.2.3' 'C:/fixture/authorized_keys' } | Should Throw
    }
}

Describe 'Retained SSH directory permissions' {
    Mock Get-Item { [pscustomobject]@{PSIsContainer=$true; Attributes=[IO.FileAttributes]::Directory} }
    Mock Get-Acl { $script:directoryAcl }
    BeforeEach {
        $script:directoryAcl = [Security.AccessControl.DirectorySecurity]::new()
        # Recorded VM directory ACL: Authenticated Users read/execute, SYSTEM/admin full.
        $script:directoryAcl.SetSecurityDescriptorSddlForm('O:BAG:SYD:PAI(A;OICI;0x1200a9;;;AU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
    }
    It 'accepts the original directory read-only grant without changing its ACL' {
        { Assert-EnrollmentFile 'fixture-ssh' $true '' -AllowOtherReaders } | Should Not Throw
    }
    It 'does not extend that exception to protected enrollment paths' {
        { Assert-EnrollmentFile 'fixture-enrollment' $true '' } | Should Throw 'unexpected writer or reader'
    }
    It 'still rejects an unrelated writer on the SSH directory' {
        $script:directoryAcl.SetSecurityDescriptorSddlForm('O:BAG:SYD:PAI(A;OICI;FA;;;AU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
        { Assert-EnrollmentFile 'fixture-ssh' $true '' -AllowOtherReaders } | Should Throw 'unexpected writer or reader'
    }
}

Describe 'Administrator membership transitions' {
    Mock Get-LocalGroupMember {
        if ($script:memberPresent) { $testUser }
    }
    Mock Add-LocalGroupMember { $script:memberPresent = $true }
    Mock Remove-LocalGroupMember { $script:memberPresent = $false }
    Mock Assert-RemoteAccessRestrictions {}
    BeforeEach {
        $script:memberPresent = $false
        $script:restrictionChecks = 0
        Mock Add-LocalGroupMember { $script:memberPresent = $true }
        Mock Remove-LocalGroupMember { $script:memberPresent = $false }
        Mock Assert-RemoteAccessRestrictions {}
    }
    It 'adds only the enrolled user and rechecks effective SSH configuration' {
        Set-AdministratorMembership $testUser $true | Should Be $true
        $script:memberPresent | Should Be $true
        Assert-MockCalled Add-LocalGroupMember -Times 1 -Exactly -Scope It -ParameterFilter {
            $SID -eq 'S-1-5-32-544' -and $Member.SID.Value -eq $testUser.SID.Value
        }
        Assert-MockCalled Assert-RemoteAccessRestrictions -Times 2 -Exactly -Scope It
    }
    It 'does not change membership when preflight fails' {
        Mock Assert-RemoteAccessRestrictions { throw 'Preflight rejected' }
        { Set-AdministratorMembership $testUser $true } | Should Throw 'Preflight rejected'
        Assert-MockCalled Add-LocalGroupMember -Times 0 -Exactly -Scope It
        Assert-MockCalled Remove-LocalGroupMember -Times 0 -Exactly -Scope It
    }
    It 'rolls back new membership if administrator group matching changes SSH access' {
        Mock Assert-RemoteAccessRestrictions {
            $script:restrictionChecks++
            if ($script:restrictionChecks -eq 2) { throw 'Administrator key path changed' }
        }
        { Set-AdministratorMembership $testUser $true } | Should Throw 'Administrator key path changed'
        $script:memberPresent | Should Be $false
        Assert-MockCalled Remove-LocalGroupMember -Times 1 -Exactly -Scope It
    }
    It 'rolls back when addition committed but reported an error' {
        Mock Add-LocalGroupMember { $script:memberPresent = $true; throw 'Uncertain add response' }
        { Set-AdministratorMembership $testUser $true } | Should Throw 'Uncertain add response'
        $script:memberPresent | Should Be $false
    }
    It 'reports rollback failure without claiming success' {
        Mock Add-LocalGroupMember { $script:memberPresent = $true; throw 'Uncertain add response' }
        Mock Remove-LocalGroupMember { throw 'Removal failed' }
        { Set-AdministratorMembership $testUser $true } | Should Throw 'Rollback also failed'
    }
    It 'does not remove preexisting administrator membership after a failed check' {
        $script:memberPresent = $true
        Mock Assert-RemoteAccessRestrictions { throw 'Unexpected configuration' }
        { Set-AdministratorMembership $testUser $true } | Should Throw 'Unexpected configuration'
        Assert-MockCalled Add-LocalGroupMember -Times 0 -Exactly -Scope It
        Assert-MockCalled Remove-LocalGroupMember -Times 0 -Exactly -Scope It
    }
    It 'is idempotent for an already enrolled administrator' {
        $script:memberPresent = $true
        Set-AdministratorMembership $testUser $true | Should Be $false
        Assert-MockCalled Add-LocalGroupMember -Times 0 -Exactly -Scope It
    }
    It 'demotes despite changed SSH settings and does not reenable privileges on failure' {
        $script:memberPresent = $true
        Set-AdministratorMembership $testUser $false | Should Be $true
        $script:memberPresent | Should Be $false
        Assert-MockCalled Assert-RemoteAccessRestrictions -Times 0 -Exactly -Scope It
        Assert-MockCalled Add-LocalGroupMember -Times 0 -Exactly -Scope It
    }
    It 'reports a removal that did not take effect' {
        $script:memberPresent = $true
        Mock Remove-LocalGroupMember {}
        { Set-AdministratorMembership $testUser $false } | Should Throw 'removal could not be verified'
    }
}
