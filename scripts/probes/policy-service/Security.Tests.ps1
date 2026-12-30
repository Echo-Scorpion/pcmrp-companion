# In-memory checks and a new self-owned TestDrive directory. No existing ACL,
# service, account, IIS or machine configuration is changed.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Host security syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}

Describe 'Pilot identity access separation' {
    BeforeEach {
        $identities=@{app='S-1-5-80-1-2-3-4-5'; database='S-1-5-80-1-2-3-4-6'; pool='S-1-5-82-1-2-3-4-7'}
    }
    It 'keeps bootstrap secrets and database data outside the app and IIS identities' {
        $plan=Get-PilotAccessPlan $identities
        $plan.admin.grants.Count | Should Be 0
        $plan.backend.grants.Keys | Should Be $identities.app
        $plan['database/data'].grants.Keys | Should Be $identities.database
        $plan['runtime/reports'].grants.Keys | Should Be $identities.app
        $plan.site.grants.Keys | Should Be $identities.pool
        $plan[''].inherit | Should Be $false
    }
    It 'protects the root while keeping service traversal grants off its children' {
        $plan=Get-PilotAccessPlan $identities
        $acl=New-PilotDescriptor $true $plan[''].grants $false
        $acl.AreAccessRulesProtected | Should Be $true
        $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value | Should Be 'S-1-5-32-544'
        $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
        $rules.Count | Should Be 5
        foreach ($rule in $rules) {
            if ($rule.IdentityReference.Value -in $identities.Values) {
                [int]$rule.InheritanceFlags | Should Be 0
                ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write) | Should Be 0
            } else { [int]$rule.InheritanceFlags | Should Be 3 }
        }
    }
    It 'requires exact access grants rather than only rejecting known broad permissions' {
        $grants=@{$identities.app='ReadAndExecute'}
        $acl=New-PilotDescriptor $false $grants
        { Assert-PilotDescriptor $acl $false $grants } | Should Not Throw
        $extra=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($extra,'Read','Allow'))
        { Assert-PilotDescriptor $acl $false $grants } | Should Throw 'access differs'
    }
    It 'accepts identical explicit and inherited grants without accepting any different rights' {
        $acl=[Security.AccessControl.FileSecurity]::new()
        # Replay the reported NTFS descriptor: two explicit and two inherited
        # entries, granting exactly Administrator/System FullControl.
        $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:AI(A;;FA;;;SY)(A;;FA;;;BA)(A;ID;FA;;;SY)(A;ID;FA;;;BA)')
        { Assert-PilotDescriptor $acl $false @{} $true $true } | Should Not Throw
        { Assert-PilotDescriptor $acl $false } | Should Throw 'inherits'
        $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:AI(A;;FA;;;SY)(A;;FA;;;BA)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FR;;;BU)')
        { Assert-PilotDescriptor $acl $false @{} $true $true } | Should Throw 'access differs'
        $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:AI(D;;FW;;;BU)(A;;FA;;;SY)(A;;FA;;;BA)(A;ID;FA;;;SY)(A;ID;FA;;;BA)')
        { Assert-PilotDescriptor $acl $false @{} $true $true } | Should Throw 'access differs'
        $acl.SetSecurityDescriptorSddlForm('O:BAG:SYD:AI(A;;FA;;;SY)(A;ID;FA;;;SY)')
        { Assert-PilotDescriptor $acl $false @{} $true $true } | Should Throw 'access differs'
    }
    It 'rejects a missing administrator grant, added write access and changed inheritance' {
        $grants=@{$identities.app='ReadAndExecute'}
        $acl=New-PilotDescriptor $true $grants
        $adminRule=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-32-544' })[0]
        $acl.RemoveAccessRuleSpecific($adminRule)
        { Assert-PilotDescriptor $acl $true $grants } | Should Throw 'access differs'
        $acl=New-PilotDescriptor $true @{$identities.app='Modify'}
        { Assert-PilotDescriptor $acl $true $grants } | Should Throw 'access differs'
        $acl=New-PilotDescriptor $true $grants
        { Assert-PilotDescriptor $acl $true $grants $false } | Should Throw 'access differs'
        $acl.SetAccessRuleProtection($false,$false)
        { Assert-PilotDescriptor $acl $true $grants } | Should Throw 'inherits'
    }
    It 'allows a service owner only for its declared mutable data' {
        $acl=New-PilotDescriptor $false @{$identities.app='Modify'}
        $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($identities.app))
        { Assert-PilotDescriptor $acl $false @{$identities.app='Modify'} } | Should Throw 'owner differs'
        { Assert-PilotDescriptor $acl $false @{$identities.app='Modify'} $true $true $true } | Should Not Throw
        $readOnly=New-PilotDescriptor $false @{$identities.app='ReadAndExecute'}
        $readOnly.SetOwner([Security.Principal.SecurityIdentifier]::new($identities.app))
        { Assert-PilotDescriptor $readOnly $false @{$identities.app='ReadAndExecute'} $true $true $true } | Should Throw 'owner differs'
    }
    It 'rejects reused or non-virtual identities' {
        $identities.database=$identities.app
        { Get-PilotAccessPlan $identities } | Should Throw 'distinct'
        $identities.database='S-1-5-32-544'
        { Get-PilotAccessPlan $identities } | Should Throw 'distinct'
    }
    It 'rejects two spellings of the same Windows service identity' {
        $identities.database='S-1-5-80-01-2-3-4-5'
        { Get-PilotAccessPlan $identities } | Should Throw 'canonical'
    }
    It 'gives IIS a read-only enrolled audience without exposing app runtime' {
        $plan=Get-PilotAccessPlan $identities
        $plan['site/audience.txt'].grants[$identities.pool] | Should Be 'Read'
        $plan['site/audience.txt'].inherit | Should Be $false
        $plan.runtime.grants.ContainsKey($identities.pool) | Should Be $false
        $plan['runtime/reports'].grants.ContainsKey($identities.pool) | Should Be $false
        $plan.backend.grants.ContainsKey($identities.pool) | Should Be $false
    }
}

Describe 'Atomic protected directory creation' {
    It 'reads actual ACL metadata while an ordinary file is held exclusively' {
        $path=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        [IO.File]::WriteAllText($path,'owned synthetic log')
        $before=(Get-Acl -LiteralPath $path).Sddl
        $log=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            Assert-PilotSingleFile $path
            (Get-Acl -LiteralPath $path).Sddl | Should Be $before
            $log.Position=0
            $log.ReadByte() | Should Be ([int][char]'o')
        } finally { $log.Dispose() }
        [IO.File]::ReadAllText($path) | Should Be 'owned synthetic log'
    }
    It 'does not follow a reparse point or admit a directory as an ordinary file' {
        $target=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $link=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $target | Out-Null
        New-Item -ItemType Junction -Path $link -Target $target | Out-Null
        { Assert-PilotSingleFile $target } | Should Throw
        { Assert-PilotSingleFile $link } | Should Throw 'reparse'
        Test-Path -LiteralPath $target -PathType Container | Should Be $true
    }
    It 'compares real Windows inherited duplicates and protects the child without changing its bytes' {
        $ErrorActionPreference='Stop'
        $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
        $parent=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $parentAcl=[Security.AccessControl.DirectorySecurity]::new()
        $parentAcl.SetOwner($sid); $parentAcl.SetAccessRuleProtection($true,$false)
        $parentAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        New-PilotDirectory $parent $parentAcl
        $path=Join-Path $parent 'retained.txt'
        [IO.File]::WriteAllText($path,'unchanged synthetic record')
        $expected=[Security.AccessControl.FileSecurity]::new()
        $expected.SetOwner($sid); $expected.SetAccessRuleProtection($true,$false)
        $expected.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
        $duplicate=Get-Acl -LiteralPath $path
        $duplicate.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
        Set-Acl -LiteralPath $path -AclObject $duplicate
        # Reapply the actual parent descriptor to exercise NTFS propagation.
        # Change only the access section of these self-owned fixtures; setting
        # owner/group sections would require an elevated token on this laptop.
        $accessSection=[Security.AccessControl.AccessControlSections]::Access
        $parentWrite=[Security.AccessControl.DirectorySecurity]::new()
        $parentWrite.SetSecurityDescriptorSddlForm($parentAcl.GetSecurityDescriptorSddlForm($accessSection),$accessSection)
        [IO.Directory]::SetAccessControl($parent,$parentWrite)
        $observed=Get-Acl -LiteralPath $path
        @($observed.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])).Count | Should Be 2
        $observed.AreAccessRulesProtected | Should Be $false
        (Get-PilotRuleSignature $observed) | Should Be (Get-PilotRuleSignature $expected)
        $childWrite=[Security.AccessControl.FileSecurity]::new()
        $childWrite.SetSecurityDescriptorSddlForm($expected.GetSecurityDescriptorSddlForm($accessSection),$accessSection)
        [IO.File]::SetAccessControl($path,$childWrite)
        $observed=Get-Acl -LiteralPath $path
        $observed.AreAccessRulesProtected | Should Be $true
        (Get-PilotRuleSignature $observed) | Should Be (Get-PilotRuleSignature $expected)
        [IO.File]::ReadAllText($path) | Should Be 'unchanged synthetic record'
    }
    It 'creates with its descriptor and never adopts an existing directory' {
        # This test uses only the current user's SID and a new TestDrive child;
        # it requires no elevation and grants no additional account access.
        $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl=[Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        $path=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-PilotDirectory $path $acl
        $observed=Get-Acl -LiteralPath $path
        $observed.AreAccessRulesProtected | Should Be $true
        $observed.GetOwner([Security.Principal.SecurityIdentifier]).Value | Should Be $sid.Value
        Set-Content -LiteralPath (Join-Path $path 'retained.txt') -Value 'keep'
        { New-PilotDirectory $path $acl } | Should Throw
        (Get-Content -LiteralPath (Join-Path $path 'retained.txt')) | Should Be 'keep'
    }
}
