# ACL application is mocked; filesystem enumeration and link checks use only
# new TestDrive fixtures. No existing or system permission is changed.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot access syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}

Describe 'Installed pilot permission transitions' {
    BeforeEach {
        $identities=@{app='S-1-5-80-1-2-3-4-5'; database='S-1-5-80-1-2-3-4-6'; pool='S-1-5-82-1-2-3-4-7'}
        $plan=Get-PilotAccessPlan $identities
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($name in @('admin','backend','database/data','database/logs','runtime/reports','site')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($name in @('admin/secret','backend/instance.id','database/data/fixture','database/logs/startup.log','runtime/reports/capture.json','runtime/boot.id','runtime/deadline.txt','site/audience.txt')) {
            Set-Content -LiteralPath (Join-Path $root $name) -Value 'retained'
        }
        $script:access=@{}
        foreach ($item in @((Get-Item -LiteralPath $root)) + @(Get-ChildItem -LiteralPath $root -Recurse -Force)) {
            $script:access[$item.FullName]=New-PilotDescriptor $item.PSIsContainer
        }
        $script:writes=0
        Mock Get-Acl { $script:access[@($LiteralPath)[0]] }
        Mock Set-Acl { $script:access[@($LiteralPath)[0]]=$AclObject; $script:writes++ }
    }
    It 'applies and reads back distinct inherited groups and read-only boot files' {
        & { Set-StrictMode -Version Latest; Set-PilotTreeAccess $root '' $plan }
        Assert-PilotTreeAccess $root '' $plan
        $boot=Get-PilotPathAccess 'runtime/boot.id' $plan
        $boot.grants[$identities.app] | Should Be 'Read'
        (Get-PilotPathAccess 'runtime/deadline.txt' $plan).grants[$identities.app] | Should Be 'Read'
        (Get-PilotPathAccess 'runtime/reports/capture.json' $plan).grants[$identities.app] | Should Be 'Modify'
        (Get-PilotPathAccess 'ownership.json' $plan).grants.Count | Should Be 0
        $script:writes | Should Be $script:access.Count
    }
    It 'requires protected permission boundaries during installed verification' {
        Set-PilotTreeAccess $root '' $plan
        $script:access[$root].SetAccessRuleProtection($false,$false)
        { Assert-PilotTreeAccess $root '' $plan } | Should Throw 'inherits'
    }
    It 'verifies the tree while the database log has an active <Sharing> handle' -TestCases @(
        @{Sharing=[IO.FileShare]::ReadWrite}, @{Sharing=[IO.FileShare]::None}
    ) {
        param($Sharing)
        Set-PilotTreeAccess $root '' $plan
        $before=$script:writes
        $path=Join-Path $root 'database/logs/startup.log'
        $log=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,$Sharing)
        try {
            Assert-PilotTreeAccess $root '' $plan
            $script:writes | Should Be $before
            $log.Position=0
            $log.ReadByte() | Should Be ([int][char]'r')
            $log.Seek(0,[IO.SeekOrigin]::End) | Out-Null
            $log.WriteByte([byte][char]'!')
            $log.Flush()
        } finally { $log.Dispose() }
        ([IO.File]::ReadAllText($path)).EndsWith('!') | Should Be $true
    }
    It 'checks the entire selected tree before changing any descriptor' {
        $path=Join-Path $root 'site/audience.txt'
        $script:access[$path].AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),'Read','Allow'))
        { Set-PilotTreeAccess $root '' $plan } | Should Throw 'Unexpected existing'
        $script:writes | Should Be 0
    }
    It 'can protect a newly written boot file after its parent already grants service Modify' {
        $path=Join-Path $root 'runtime/boot.id'
        $script:access[$path]=New-PilotDescriptor $false @{$identities.app='Modify'}
        Set-PilotTreeAccess $root 'runtime/boot.id' $plan
        Assert-PilotDescriptor $script:access[$path] $false @{$identities.app='Read'} $false
        $script:writes | Should Be 1
    }
    It 'refuses a service-owned immutable file instead of taking it over' {
        $path=Join-Path $root 'runtime/boot.id'
        $script:access[$path]=New-PilotDescriptor $false @{$identities.app='Modify'}
        $script:access[$path].SetOwner([Security.Principal.SecurityIdentifier]::new($identities.app))
        { Set-PilotTreeAccess $root 'runtime/boot.id' $plan } | Should Throw 'Unexpected existing'
        $script:writes | Should Be 0
    }
    It 'rejects a hard-linked file before any permission change' {
        $source=Join-Path $root 'runtime/reports/capture.json'
        $alias=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType HardLink -Path $alias -Target $source | Out-Null
        { Set-PilotTreeAccess $root '' $plan } | Should Throw 'unaliased'
        $script:writes | Should Be 0
        (Get-Content -LiteralPath $source) | Should Be 'retained'
    }
    It 'still rejects an aliased database log while it is open exclusively' {
        Set-PilotTreeAccess $root '' $plan
        $before=$script:writes
        $source=Join-Path $root 'database/logs/startup.log'
        $alias=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType HardLink -Path $alias -Target $source | Out-Null
        $log=[IO.FileStream]::new($source,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { Assert-PilotTreeAccess $root '' $plan } | Should Throw 'unaliased' }
        finally { $log.Dispose() }
        $script:writes | Should Be $before
        (Get-Content -LiteralPath $source) | Should Be 'retained'
    }
    It 'reports readback mismatch without claiming completed permissions' {
        Mock Set-Acl { $script:writes++ }
        { Set-PilotTreeAccess $root 'backend' $plan } | Should Throw 'access differs'
    }
    It 'rejects absolute paths and traversal before mutation' {
        foreach ($relative in @('../outside','runtime/../admin','runtime\boot.id','C:/outside','runtime/boot.id:alias')) {
            { Set-PilotTreeAccess $root $relative $plan } | Should Throw
        }
        $script:writes | Should Be 0
    }
}
