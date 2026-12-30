# No live host operations. The public command boundary is exercised with mocks.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot admission syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Installed operation admission' {
    BeforeEach {
        $root=Join-Path $TestDrive 'synthetic-root'
        $script:admission=@(); $script:admissionFailure=''; $script:cleanupOkay=$true
        $script:enrolled=@{phase='disabled';identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'}}
        Mock Assert-PilotAdministrator {}
        Mock Read-PilotHostState { $script:enrolled }
        Mock Assert-PilotHostPrerequisites { $script:admission+='prerequisites' }
        Mock Assert-PilotDisabledHost { $script:admission+='stopped' }
        Mock Read-PilotPayload { $script:admission+='payload'; if ($script:admissionFailure -eq 'payload') { throw 'damaged payload' }; @{files=@(@{path='setup-host/Pcmrp.PilotSetup.exe';sha256=('A'*64)})} }
        Mock Assert-PilotHostEnrollment { $script:admission+='enrollment'; if ($script:admissionFailure -eq 'configuration') { throw 'changed configuration' } }
        Mock Save-PilotHostState { $script:admission+=('save-'+$Enrollment.phase); if ($script:admissionFailure -eq ('save-'+$Enrollment.phase)) { throw 'state save failed' } }
        Mock Start-PilotHost { $script:admission+='start'; @{ready=(-not $RecoveryOnly);cleanup=@{verified=$true};error=$null} }
        Mock Disable-PilotHost { $script:admission+='contain'; @{verified=$script:cleanupOkay} }
        Mock Read-PilotHostStatus { @{phase=$Enrollment.phase;readyVerified=($Enrollment.phase -ceq 'ready' -and $script:admissionFailure -ne 'lost-ready');disabledVerified=($Enrollment.phase -ceq 'disabled')} }
    }
    It 'verifies the full installed inputs before saving intent and starting' {
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98'
        $result.operationSucceeded | Should Be $true
        $script:admission | Should Be @('prerequisites','stopped','payload','enrollment','save-starting','start','save-ready')
    }
    It 'allows Disable with damaged payload without consulting activation prerequisites' {
        $script:admissionFailure='payload'
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Disable' '10.211.89.98'
        $result.operationSucceeded | Should Be $true
        $script:admission | Should Be @('contain','save-disabled')
    }
    It 'keeps Status read-only even when the complete installed payload would fail' {
        $script:admissionFailure='payload'
        $null=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Status' '10.211.89.98'
        $script:admission.Count | Should Be 0
    }
    It 'blocks activation on damaged immutable bytes or configuration' {
        $script:admissionFailure='payload'
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98' } | Should Throw 'damaged payload'
        $script:admissionFailure='configuration'
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98' } | Should Throw 'changed configuration'
        Assert-MockCalled Start-PilotHost -Scope It -Exactly 0
    }
    It 'contains a successful startup if final ownership persistence fails' {
        $script:admissionFailure='save-ready'
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98'
        $result.operationSucceeded | Should Be $false
        $result.operationError | Should Be 'state save failed'
        $script:admission[-3..-1] | Should Be @('save-ready','contain','save-failed')
    }
    It 'preserves the original activation error and first cleanup when containment is retried' {
        Mock Start-PilotHost {
            @{ready=$false;error='synthetic original IIS startup failure';recovery=@{reconciled=$true};
                cleanup=@{verified=$false;errors=@('synthetic first cleanup failure')}}
        }
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98'
        $result.operationSucceeded | Should Be $false
        $result.operationError | Should Match 'synthetic original IIS startup failure'
        $result.operation.error | Should Be 'synthetic original IIS startup failure'
        $result.operation.cleanup.errors | Should Be @('synthetic first cleanup failure')
        $result.operation.recovery.reconciled | Should Be $true
        $result.failureCleanup.verified | Should Be $true
        $script:admission[-2..-1] | Should Be @('contain','save-failed')
    }
    It 'contains before reporting failure when activation intent cannot be saved' {
        $script:admissionFailure='save-starting'
        (Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98').operationSucceeded | Should Be $false
        Assert-MockCalled Start-PilotHost -Scope It -Exactly 0
        $script:admission[-2..-1] | Should Be @('contain','save-failed')
    }
    It 'withdraws the endpoint if final status loses readiness after successful startup' {
        $script:admissionFailure='lost-ready'
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98'
        $result.operationSucceeded | Should Be $false
        $result.phase | Should Be 'failed'
        $script:admission[-2..-1] | Should Be @('contain','save-failed')
    }
    It 'runs explicit recovery and returns to disabled state' {
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'RecoverReport' '10.211.89.98'
        $result.operationSucceeded | Should Be $true
        Assert-MockCalled Start-PilotHost -Scope It -Exactly 1 -ParameterFilter { $RecoveryOnly }
        $script:admission[-1] | Should Be 'save-disabled'
    }
    It 'retains failure when Disable cannot establish containment' {
        $script:cleanupOkay=$false
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Disable' '10.211.89.98'
        $result.operationSucceeded | Should Be $false
        $result.phase | Should Be 'failed'
    }
    It 'does not accept a new client/person outside installation or retry incomplete state' {
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98' '10.211.89.40' } | Should Throw 'initial installation'
        $script:enrolled.phase='failed'
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'Start' '10.211.89.98' } | Should Throw 'retained disabled ownership'
        $script:admission.Count | Should Be 0
    }
}

Describe 'Public host status evidence' {
    BeforeEach {
        $root=Join-Path $TestDrive 'status-root'
        $enrollment=@{phase='disabled';instanceId=([guid]::NewGuid().ToString('D'));address='10.211.89.98';existingLayoutSha256=('A'*64);publicSha256='';allowedSid='S-1-5-21-1-2-3-1001'}
        $script:readyStatus=$false; $script:missingTerminal=$false; $script:lostAdmission=$false
        Mock Read-PilotIisState { @{stopped=(-not $script:readyStatus);publicWithdrawn=(-not $script:readyStatus);publicAdmitted=($script:readyStatus -and -not $script:lostAdmission);blockEffective=$true;siteState=$(if ($script:readyStatus) {'Started'} else {'Stopped'});poolState=$(if ($script:readyStatus) {'Started'} else {'Stopped'})} }
        Mock Get-PilotOwnedService { @{State=$(if ($script:readyStatus) {'Running'} else {'Stopped'});StartMode=$(if ($script:readyStatus) {'Manual'} else {'Disabled'})} }
        Mock Read-PilotStoppedState { if ($script:missingTerminal -and $Profile -eq 'app') { throw 'terminal evidence missing' }; @{kind='terminal'} }
        Mock Read-PilotReady { @{synthetic=$true} }
        Mock Read-PilotOtherIisLayout { 'A'*64 }
        Mock Assert-PilotEnrolledPeople {}
    }
    It 'requires both service receipts in addition to stopped SCM and IIS' {
        (Read-PilotHostStatus $root $enrollment).disabledVerified | Should Be $true
        $script:missingTerminal=$true
        $status=Read-PilotHostStatus $root $enrollment
        $status.disabledVerified | Should Be $false
        ($status.errors -join ' ') | Should Match 'terminal evidence missing'
    }
    It 'retains observed service states when lifetime evidence cannot be verified' {
        Mock Read-PilotStoppedState { throw 'terminal evidence missing' }
        Mock Read-PilotReady { throw 'readiness evidence missing' }
        foreach ($running in @($false,$true)) {
            $script:readyStatus=$running
            $enrollment.phase=if ($running) { 'ready' } else { 'failed' }
            $status=Read-PilotHostStatus $root $enrollment
            $status.services.Count | Should Be 2
            foreach ($profile in @('app','database')) {
                $status.services[$profile].state | Should Be $(if ($running) { 'Running' } else { 'Stopped' })
                $status.services[$profile].startMode | Should Be $(if ($running) { 'Manual' } else { 'Disabled' })
                $status.services[$profile].evidence | Should Be 'unverified'
            }
            $status.readyVerified | Should Be $false
            $status.disabledVerified | Should Be $false
            $status.errors.Count | Should Be 2
        }
    }
    It 'does not confuse retained ready state with stopped services' {
        $enrollment.phase='ready'
        (Read-PilotHostStatus $root $enrollment).readyVerified | Should Be $false
        $script:readyStatus=$true
        $status=Read-PilotHostStatus $root $enrollment
        $status.readyVerified | Should Be $true
        $status.disabledVerified | Should Be $false
    }
    It 'requires positive firewall admission rather than lack of withdrawal' {
        $enrollment.phase='ready'; $script:readyStatus=$true; $script:lostAdmission=$true
        (Read-PilotHostStatus $root $enrollment).readyVerified | Should Be $false
    }
    It 'withholds readiness for a lost stockroom enrollment without obstructing shutdown evidence' {
        $enrollment.stockroomSid='S-1-5-21-1-2-3-1002'
        $enrollment.phase='ready'; $script:readyStatus=$true
        Mock Assert-PilotEnrolledPeople { throw 'unresolved Windows person' }
        (Read-PilotHostStatus $root $enrollment).readyVerified | Should Be $false
        $enrollment.phase='disabled'; $script:readyStatus=$false
        (Read-PilotHostStatus $root $enrollment).disabledVerified | Should Be $true
        Assert-MockCalled Assert-PilotEnrolledPeople -Scope It -Exactly 1
    }
}
