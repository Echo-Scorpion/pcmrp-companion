# Isolated identity and receipt tests. Never translate a real Windows account.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot enrollment syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Protected stockroom enrollment' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'admin') -Force | Out-Null
        $instance=[guid]::NewGuid().ToString('D')
        $admin='S-1-5-21-1-2-3-1001'; $stockroom='S-1-5-21-1-2-3-1002'
        $path=Join-Path $root 'admin/bootstrap.json'
        $receipt=Join-Path $root 'admin/cluster.complete.json'
        $claim=Join-Path $root 'admin/prepare.launch'
        [IO.File]::WriteAllText($claim,'inert original claim')
        $bootstrap=@{schema='pilot-bootstrap-2';synthetic=$true;instance_id=$instance;administrator_sid=$admin;
            stockroom_sid=$stockroom;bootstrap_token=([guid]::NewGuid().ToString('D'));owner_conninfo='inert'}
        Write-PilotNewJson $path $bootstrap
        $cluster=@{schema='pilot-cluster-prepared-1';synthetic=$true;instance_id=$instance;
            port=18447;bootstrapRole='pcmrp_pilot_bootstrap';bootstrapSha256=(Get-FileHash -LiteralPath $path).Hash;
            claimSha256=(Get-FileHash -LiteralPath $claim).Hash}
        Write-PilotNewJson $receipt $cluster
        $owner=@{instanceId=$instance;allowedSid=$admin;stockroomSid=$stockroom;preparationSha256=(Get-FileHash -LiteralPath $receipt).Hash}
        $script:unavailable=$false
        Mock Assert-PilotPerson { if ($script:unavailable -and $Sid -ceq 'S-1-5-21-1-2-3-1002') { throw 'unresolved' } }
        Mock Assert-PilotSingleFile {}
    }
    It 'revalidates the same independent Windows identities against the protected preparation' {
        Assert-PilotEnrolledPeople $root ([pscustomobject]$owner)
        Assert-MockCalled Assert-PilotPerson -Scope It -Exactly 1 -ParameterFilter { $Sid -ceq $admin }
        Assert-MockCalled Assert-PilotPerson -Scope It -Exactly 1 -ParameterFilter { $Sid -ceq $stockroom }
        $script:unavailable=$true
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'unresolved'
    }
    It 'does not activate a changed, missing, malformed, identical or swapped pair' {
        foreach ($other in @('S-1-5-21-1-2-3-1003',$admin,'','S-1-5-18',$null)) {
            $changed=$owner.Clone(); $changed.stockroomSid=$other
            $message=if ($other -in @('S-1-5-21-1-2-3-1003',$admin)) { 'Stockroom identities differ' } else { 'canonical Windows person SID' }
            { Assert-PilotEnrolledPeople $root $changed } | Should Throw $message
        }
        $changed=$owner.Clone(); $changed.allowedSid=$stockroom; $changed.stockroomSid=$admin
        { Assert-PilotEnrolledPeople $root $changed } | Should Throw 'administrator differs'
        $changed=$owner.Clone(); $changed.Remove('stockroomSid'); $changed.Remove('preparationSha256')
        { Assert-PilotEnrolledPeople $root $changed } | Should Throw 'people differ'
        $changed=$owner.Clone(); $changed.Remove('preparationSha256')
        { Assert-PilotEnrolledPeople $root $changed } | Should Throw 'Stockroom identities differ'
        $changed=$owner.Clone(); $changed.instanceId=[guid]::NewGuid().ToString('D')
        { Assert-PilotEnrolledPeople $root $changed } | Should Throw 'administrator differs'
    }
    It 'rejects changed protected inputs even if the substituted pair agrees with ownership' {
        $bootstrap.stockroom_sid=$owner.stockroomSid='S-1-5-21-1-2-3-1003'
        [IO.File]::WriteAllText($path,($bootstrap | ConvertTo-Json -Compress))
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'preparation'
        $cluster.bootstrapSha256=(Get-FileHash -LiteralPath $path).Hash
        [IO.File]::WriteAllText($receipt,($cluster | ConvertTo-Json -Compress))
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'preparation'
    }
    It 'checks the pair before initial recovery and before activation can use the host' {
        Mock Assert-PilotHostPrerequisites {}
        Mock Get-PilotRuntimeIdentities { throw 'unexpected runtime lookup' }
        $owner.phase='failed'; $owner.configurationFiles=@(); $owner.stockroomSid=$admin
        { Assert-PilotInitialResume $root $owner @{} } | Should Throw 'preparation'
        { Assert-PilotHostConfiguration $root $owner } | Should Throw 'preparation'
        Assert-MockCalled Get-PilotRuntimeIdentities -Scope It -Exactly 0
    }
    It 'does not include protected bootstrap contents in a parsing failure' {
        [IO.File]::WriteAllText($path,'{"owner_conninfo": "private-fixture-marker",')
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'Cannot read protected pilot preparation'
    }
    It 'refuses a replaced or missing preparation claim before resolving the pair' {
        [IO.File]::WriteAllText($claim,'replacement')
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'preparation receipt'
        [IO.File]::Move($claim,($claim+'.retained'))
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'prepare.launch'
        Assert-MockCalled Assert-PilotPerson -Scope It -Exactly 0
    }
    It 'distinguishes a retained policy-only enrollment from a stripped two-person record' {
        $owner.Remove('stockroomSid'); $owner.Remove('preparationSha256')
        $bootstrap.Remove('stockroom_sid'); $bootstrap.schema='pilot-bootstrap-1'
        [IO.File]::WriteAllText($path,($bootstrap | ConvertTo-Json -Compress))
        { Assert-PilotEnrolledPeople $root $owner } | Should Throw 'preparation'
        $cluster.Remove('bootstrapSha256'); $cluster.Remove('claimSha256')
        [IO.File]::WriteAllText($receipt,($cluster | ConvertTo-Json -Compress))
        Assert-PilotEnrolledPeople $root ([pscustomobject]$owner)
        Assert-MockCalled Assert-PilotPerson -Scope It -Exactly 0
    }
}
