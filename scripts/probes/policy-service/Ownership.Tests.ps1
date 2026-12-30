# Synthetic local files only; host prerequisites and permissions are mocked.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot ownership syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Retained host ownership' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $root | Out-Null
        $enrollment=@{schema='pilot-host-owner-1';synthetic=$true;root=$root;token=([guid]::NewGuid().ToString('N'));
            phase='installing';address='10.211.89.98';client='10.211.89.40';allowedSid='S-1-5-21-1-2-3-1001';
            packageIdentity=('A'*64);instanceId='';observedAtUtc='';identities=@{app='';database='';pool=''}}
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        $script:failStateCopy=$false
        Mock Get-Acl { if ($script:failStateCopy -and @($LiteralPath)[0] -like '*.next.json') { throw 'synthetic interrupted state copy' }; $null }
        Mock Assert-PilotDescriptor {}
    }
    It 'retains each snapshot and atomically replaces the current ownership record' {
        Save-PilotHostState $root $enrollment
        $enrollment.phase='disabled'
        Save-PilotHostState $root $enrollment
        (Read-PilotHostState $root $enrollment.address ('A'*64)).phase | Should Be 'disabled'
        @(Get-ChildItem -LiteralPath (Join-Path $root 'host-history')).Count | Should Be 2
        @(Get-ChildItem -LiteralPath $root -Filter '*.next.json').Count | Should Be 0
    }
    It 'preserves current ownership and a history snapshot when the replacement copy fails' {
        Save-PilotHostState $root $enrollment
        $script:failStateCopy=$true
        $enrollment.phase='disabled'
        { Save-PilotHostState $root $enrollment } | Should Throw 'interrupted state copy'
        $script:failStateCopy=$false
        (Read-PilotHostState $root $enrollment.address ('A'*64)).phase | Should Be 'installing'
        @(Get-ChildItem -LiteralPath (Join-Path $root 'host-history')).Count | Should Be 2
    }
    It 'rejects a different package, host or root without updating state' {
        Save-PilotHostState $root $enrollment
        { Read-PilotHostState $root $enrollment.address ('B'*64) } | Should Throw 'ownership differs'
        { Read-PilotHostState $root '10.211.89.99' ('A'*64) } | Should Throw 'ownership differs'
        $enrollment.root=Join-Path $TestDrive 'another-root'
        Save-PilotHostState $root $enrollment
        { Read-PilotHostState $root $enrollment.address ('A'*64) } | Should Throw 'ownership differs'
    }
    It 'rejects noncanonical enrollment identities and a shared laptop/server address' {
        $enrollment.allowedSid='S-1-5-18'
        Save-PilotHostState $root $enrollment
        { Read-PilotHostState $root $enrollment.address ('A'*64) } | Should Throw 'Windows person'
        $enrollment.allowedSid='S-1-5-21-1-2-3-1001'; $enrollment.client=$enrollment.address
        Save-PilotHostState $root $enrollment
        { Read-PilotHostState $root $enrollment.address ('A'*64) } | Should Throw 'separate workstation'
    }
    It 'requires exact enrolled root traversal grants after administrator-only enrollment' {
        $enrollment.identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'}
        Save-PilotHostState $root $enrollment
        Mock Assert-PilotDescriptor { throw 'runtime grants present' } -ParameterFilter { $Directory -and $Grants.Count -eq 0 }
        (Read-PilotHostState $root $enrollment.address ('A'*64)).phase | Should Be 'installing'
        Assert-MockCalled Assert-PilotDescriptor -Scope It -Exactly 1 -ParameterFilter { $Directory -and $Grants.Count -eq 3 -and -not $Inherit }
        $enrollment.identities.pool='S-1-5-18'
        # Save performs its own directory validation; change only fixture bytes.
        [IO.File]::WriteAllText((Join-Path $root 'ownership.json'),($enrollment | ConvertTo-Json -Depth 8))
        { Read-PilotHostState $root $enrollment.address ('A'*64) } | Should Throw 'dedicated IIS pool'
    }
}

Describe 'Immutable enrolled configuration' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($relative in (Get-PilotStaticPaths)) {
            $path=Join-Path $root $relative
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'synthetic configuration '+$relative)
        }
        $enrollment=@{configurationFiles=(Read-PilotStaticHashes $root)}
    }
    It 'checks every static file and rejects changed administrator bootstrap bytes' {
        $enrollment.configurationFiles.Count | Should Be 18
        { Assert-PilotStaticHashes $root $enrollment } | Should Not Throw
        [IO.File]::AppendAllText((Join-Path $root 'admin/bootstrap.json'),'changed')
        { Assert-PilotStaticHashes $root $enrollment } | Should Throw 'changed after enrollment'
    }
    It 'rejects an incomplete or duplicate static inventory' {
        $enrollment.configurationFiles=$enrollment.configurationFiles[1..17]
        { Assert-PilotStaticHashes $root $enrollment } | Should Throw 'Incomplete'
        $enrollment.configurationFiles+=$enrollment.configurationFiles[0]
        { Assert-PilotStaticHashes $root $enrollment } | Should Throw 'Invalid'
    }
    It 'bounds static bytes and rejects absent configuration' {
        [IO.File]::WriteAllText((Join-Path $root 'admin/bootstrap.json'),('x'*16385))
        { Read-PilotStaticHashes $root } | Should Throw 'bound'
        Remove-Item -LiteralPath (Join-Path $root 'admin/bootstrap.json')
        { Read-PilotStaticHashes $root } | Should Throw
    }
}

Describe 'Read-only existing host prerequisites' {
    BeforeEach {
        Mock Assert-PilotAdministrator {}
        Mock Get-NetIPAddress { @{IPAddress='10.211.89.98'} }
        Mock Get-ItemPropertyValue { 533320 }
        Mock Get-WindowsOptionalFeature { @{State='Enabled'} }
        Mock Get-NetFirewallProfile {
            foreach ($name in @('Domain','Private','Public')) { @{Name=$name;Enabled='True';DefaultInboundAction='Block';AllowInboundRules='True';AllowLocalFirewallRules='True'} }
        }
    }
    It 'admits existing required features and effective firewall policy' {
        { Assert-PilotHostPrerequisites '10.211.89.98' } | Should Not Throw
        Assert-MockCalled Get-WindowsOptionalFeature -Scope It -Exactly 4
    }
    It 'rejects an unassigned host address before feature inspection' {
        { Assert-PilotHostPrerequisites '10.211.89.99' } | Should Throw 'not assigned'
        Assert-MockCalled Get-WindowsOptionalFeature -Scope It -Exactly 0
    }
    It 'rejects a missing runtime or IIS feature without installing it' {
        Mock Get-ItemPropertyValue { 533319 }
        { Assert-PilotHostPrerequisites '10.211.89.98' } | Should Throw 'Framework runtime'
        Mock Get-ItemPropertyValue { 533320 }
        Mock Get-WindowsOptionalFeature { @{State='Disabled'} }
        { Assert-PilotHostPrerequisites '10.211.89.98' } | Should Throw 'IIS feature'
    }
    It 'rejects ineffective inbound isolation' {
        Mock Get-NetFirewallProfile { foreach ($name in @('Domain','Private','Public')) { @{Name=$name;Enabled='False';DefaultInboundAction='Block';AllowInboundRules='True';AllowLocalFirewallRules='True'} } }
        { Assert-PilotHostPrerequisites '10.211.89.98' } | Should Throw 'Firewall policy'
    }
}
