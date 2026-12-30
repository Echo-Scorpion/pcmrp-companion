# Retained enrollment fixtures; Windows services/IIS/ACL mutation are mocked.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot finalization syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Retained enrollment finalization' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'admin/start-intents') -Force | Out-Null
        $instance=[guid]::NewGuid().ToString('D'); $boot=[guid]::NewGuid().ToString('N')
        $script:finalBoot=$boot
        $enrollment=@{phase='failed';instanceId=$instance;configurationFiles=@();address='10.211.89.98';identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'}}
        foreach ($operation in @('Initialize','Enroll')) {
            [IO.File]::WriteAllText((Join-Path $root ('admin/'+$operation.ToLowerInvariant()+'.launch')),$instance)
            Write-PilotNewJson (Join-Path $root ('admin/'+$operation.ToLowerInvariant()+'.result.json')) @{schema='pilot-setup-result-1';instanceId=$instance;operation=$operation;synthetic=$true;exitCode=0;jobEmpty=$true;forcedStop=$false;observedAtUtc='2026-10-01T20:11:58Z'}
        }
        Write-PilotNewJson (Join-Path $root 'admin/resume-initial-database.json') @{schema='pilot-initial-resume-1';instanceId=$instance;bootToken=$boot}
        Write-PilotNewJson (Join-Path $root ('admin/start-intents/database-'+$boot+'.json')) @{schema='pilot-start-intent-1';profile='database';instanceId=$instance;bootToken=$boot}
        $script:finalSteps=@(); $script:finalFailure=''; $script:finalPhase='failed'
        Mock Assert-PilotHostPrerequisites {}
        Mock Assert-PilotDisabledHost { if ($script:finalFailure -eq 'containment') { throw 'shutdown unverified' } }
        Mock Read-PilotStoppedState { @{kind='never-started'} }
        Mock Read-PilotCleanup { @{bootToken=$script:finalBoot} }
        Mock Get-PilotAccessEntries { @(@{relative='admin/retained';path='inert'}) }
        Mock Assert-PilotAccessTransition { if ($script:finalFailure -eq 'permissions') { throw 'different grant' } }
        Mock Assert-PilotHostConfiguration { if ($script:finalFailure -eq 'configuration') { throw 'changed certificate or IIS configuration' } }
        Mock Read-PilotStaticHashes { @(@{path='admin/cluster.id';sha256=('A'*64)}) }
        Mock Assert-PilotStaticHashes { if ($script:finalFailure -eq 'hashes') { throw 'static bytes changed' } }
        Mock Set-PilotTreeAccess { $script:finalSteps+='permissions'; if ($script:finalFailure -eq 'apply') { throw 'permission application failed' } }
        Mock Assert-PilotHostEnrollment {
            if ($script:finalFailure -eq 'final-verification') { throw 'final verification failed' }
            Assert-PilotStaticHashes $Root $Enrollment
        }
        Mock Save-PilotHostState { $script:finalPhase=$Enrollment.phase; $script:finalSteps+=('save-'+$Enrollment.phase) }
        Mock Read-PilotHostStatus { @{disabledVerified=($script:finalFailure -ne 'status');existingLayoutUnchanged=$true;phase=$Enrollment.phase} }
        Mock Disable-PilotHost { $script:finalSteps+='contain'; @{verified=$true} }
        Mock Invoke-PilotSetup { throw 'Finalization must never run enrollment or preparation.' }
        Mock Start-PilotPrivateService { throw 'Finalization must never start a service.' }
        Mock New-PilotHostCertificate { throw 'Finalization must never create another certificate.' }
    }
    It 'finishes the retained configuration without starting services or reenrolling' {
        $before=(Get-FileHash -LiteralPath (Join-Path $root ('admin/start-intents/database-'+$boot+'.json'))).Hash
        $status=Complete-PilotRetainedEnrollment $root $enrollment @{}
        $status.disabledVerified | Should Be $true
        $status.phase | Should Be 'disabled'
        $script:finalSteps | Should Be @('permissions','save-disabled')
        (Get-FileHash -LiteralPath (Join-Path $root ('admin/start-intents/database-'+$boot+'.json'))).Hash | Should Be $before
        $claim=Read-PilotJson (Join-Path $root 'admin/finalize-enrollment.json')
        $claim.instanceId | Should Be $instance
        $claim.configurationFiles[0].sha256 | Should Be ('A'*64)
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 0
        Assert-MockCalled Start-PilotPrivateService -Scope It -Exactly 0
        Assert-MockCalled New-PilotHostCertificate -Scope It -Exactly 0
    }
    It 'requires successful original enrollment and the same retained database boot' {
        [IO.File]::WriteAllText((Join-Path $root 'admin/enroll.launch'),[guid]::NewGuid().ToString('D'))
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'launch differs'
        [IO.File]::WriteAllText((Join-Path $root 'admin/enroll.launch'),$instance)
        $script:finalBoot=[guid]::NewGuid().ToString('N')
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'repair boot'
        $script:finalSteps.Count | Should Be 0
        Test-Path -LiteralPath (Join-Path $root 'admin/finalize-enrollment.json') | Should Be $false
    }
    It 'rejects incomplete shutdown, extra permissions and changed configuration before mutation' {
        foreach ($failure in @('containment','permissions','configuration')) {
            $script:finalFailure=$failure
            { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw
        }
        $script:finalSteps.Count | Should Be 0
        Test-Path -LiteralPath (Join-Path $root 'admin/finalize-enrollment.json') | Should Be $false
    }
    It 'refuses to finalize a previously started app or a completed installation' {
        Mock Read-PilotStoppedState { @{kind='terminal'} }
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'previously started'
        $enrollment.phase='disabled'
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'unfinished'
        $script:finalSteps.Count | Should Be 0
    }
    It 'retains a failed attempt and blocks retry while independently containing it' {
        $script:finalFailure='apply'
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'permission application failed'
        $script:finalPhase | Should Be 'failed'
        Test-Path -LiteralPath (Join-Path $root 'admin/finalize-enrollment.json') | Should Be $true
        $script:finalSteps | Should Be @('permissions','contain','save-failed')
        $script:finalFailure=''
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'unfinished'
        Assert-MockCalled Set-PilotTreeAccess -Scope It -Exactly 1
    }
    It 'keeps the pre-change configuration hashes through final verification' {
        $script:finalFailure='hashes'
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'static bytes changed'
        Assert-MockCalled Set-PilotTreeAccess -Scope It -Exactly 0
        $script:finalPhase | Should Be 'failed'
    }
    It 'contains final verification or shutdown readback failure rather than reporting completion' {
        $script:finalFailure='status'
        { Complete-PilotRetainedEnrollment $root $enrollment @{} } | Should Throw 'shutdown'
        $script:finalSteps[-2..-1] | Should Be @('contain','save-failed')
    }
    It 'requires installed payload verification before entering finalization from the launcher' {
        Mock Assert-PilotAdministrator {}
        Mock Read-PilotHostState { $enrollment }
        Mock Read-PilotPayload { throw 'damaged immutable payload' }
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'FinalizeEnrollment' '10.211.89.98' } | Should Throw 'damaged immutable payload'
        $script:finalSteps.Count | Should Be 0
    }
}
