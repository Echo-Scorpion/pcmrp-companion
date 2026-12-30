# Enrolled principal operations use inert process/SCM/IIS fixtures only.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot principal syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Fixed principal arguments' {
    It 'requires all change inputs with a canonical positive incrementable revision' {
        foreach ($revision in @('','0','01','-1','1.0','1; whoami','9223372036854775807','9223372036854775808')) {
            { Assert-PilotPrincipalArguments 'ChangePrincipal' $revision 'Operator' 'true' } | Should Throw
        }
        { Assert-PilotPrincipalArguments 'ChangePrincipal' '1' 'administrator' 'true' } | Should Throw
        { Assert-PilotPrincipalArguments 'ChangePrincipal' '1' 'Operator' 'True' } | Should Throw
        { Assert-PilotPrincipalArguments 'ReadPrincipal' '1' 'Operator' 'true' } | Should Throw
        { Assert-PilotPrincipalArguments 'Disable' '' 'Operator' '' } | Should Throw
        Assert-PilotPrincipalArguments 'ChangePrincipal' '1' 'Operator' 'false'
        Assert-PilotPrincipalArguments 'ChangePrincipal' '9223372036854775806' 'Administrator' 'true'
        Assert-PilotPrincipalArguments 'ReadPrincipal' '' '' ''
    }
}

Describe 'Principal lifetime admission' {
    BeforeEach {
        $script:principalLifetime=@()
        Mock Read-PilotReady { $script:principalLifetime+=($Profile+':'+$CertificateSha256) }
        Mock Read-PilotBoot { 'a'*32 }
        Mock Read-PilotAppDeadline { $script:principalLifetime+=('reserve:'+ $StartupMilliseconds) }
        Mock Get-PilotOwnedService { throw 'No stopped-service path for live principal maintenance.' }
    }
    It 'requires both ready services and eighty seconds before app drain' {
        Assert-PilotSetupState $TestDrive 'ChangePrincipal' ([guid]::NewGuid().ToString('D')) ('B'*64)
        $script:principalLifetime | Should Be @('database:',('app:'+('B'*64)),'reserve:80000')
    }
    It 'rejects an expiring session or lost service before process creation' {
        Mock Read-PilotAppDeadline { throw 'finite lifetime exhausted' }
        { Assert-PilotSetupState $TestDrive 'ReadPrincipal' ([guid]::NewGuid().ToString('D')) ('B'*64) } | Should Throw 'finite lifetime'
        Mock Read-PilotReady { throw 'not running' }
        { Assert-PilotSetupState $TestDrive 'ChangePrincipal' ([guid]::NewGuid().ToString('D')) ('B'*64) } | Should Throw 'not running'
    }
}

Describe 'Protected existing tester maintenance' {
    BeforeEach {
        $root=Join-Path $TestDrive 'enrolled'
        $script:principalEvents=@(); $script:principalFailure=''; $script:principalReady=$true
        $script:principalEnrollment=@{phase='ready';instanceId=([guid]::NewGuid().ToString('D'));allowedSid='S-1-5-21-1-2-3-1001';backendCertificate=('B'*64);
            identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'}}
        Mock Assert-PilotAdministrator {}
        Mock Read-PilotHostState { $script:principalEnrollment }
        Mock Assert-PilotHostPrerequisites { $script:principalEvents+='prerequisites' }
        Mock Read-PilotPayload { $script:principalEvents+='payload'; if ($script:principalFailure -eq 'payload') { throw 'changed bytes' }; @{files=@(@{path='setup-host/Pcmrp.PilotSetup.exe';sha256=('A'*64)})} }
        Mock Assert-PilotHostEnrollment { $script:principalEvents+='enrollment'; if ($script:principalFailure -eq 'enrollment') { throw 'changed enrollment' } }
        Mock Read-PilotHostStatus { @{readyVerified=$script:principalReady} }
        Mock Invoke-PilotSetup {
            $script:principalEvents+='command'
            if ($script:principalFailure -eq 'command') { throw 'uncertain principal command' }
            if ($script:principalFailure -eq 'expired-after-commit') { $script:principalReady=$false }
            @{requestId=('c'*32);jobEmpty=$true;exitCode=0}
        }
        Mock Read-PilotRuntimeJson { [pscustomobject]@{sid=$(if ($script:principalFailure -eq 'person') {'S-1-5-21-1-2-3-1002'} else {$script:principalEnrollment.allowedSid});instanceId=$script:principalEnrollment.instanceId;revision=2;role='Operator';enabled=$true} }
        Mock Disable-PilotHost { throw 'Principal maintenance does not hide failure behind implicit lifecycle changes.' }
        Mock Start-PilotHost { throw 'Principal maintenance never starts the pilot.' }
        Mock Save-PilotHostState { throw 'Principal maintenance does not rewrite enrollment.' }
    }
    It 'verifies protected payload and configuration before changing only the enrolled tester' {
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ChangePrincipal' '10.211.89.98' '' '' '1' 'Operator' 'true'
        $result.operationSucceeded | Should Be $true
        $result.principal.sid | Should Be $script:principalEnrollment.allowedSid
        $script:principalEvents | Should Be @('prerequisites','payload','enrollment','command')
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 1 -ParameterFilter {
            $Operation -ceq 'ChangePrincipal' -and $Revision -ceq '1' -and $Role -ceq 'Operator' -and $Enabled -ceq 'true' -and $AllowedSid -ceq '' -and $CertificateSha256 -ceq ('B'*64)
        }
    }
    It 'reads the enrolled mapping through the same verified command without a new person' {
        $null=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ReadPrincipal' '10.211.89.98'
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 1 -ParameterFilter { $Operation -ceq 'ReadPrincipal' -and -not $Revision -and -not $AllowedSid }
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ReadPrincipal' '10.211.89.98' '' 'S-1-5-21-1-2-3-1002' } | Should Throw 'initial installation'
    }
    It 'prevents the two-person administrator from becoming the stockroom recorder' {
        $script:principalEnrollment.stockroomSid='S-1-5-21-1-2-3-1002'
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ChangePrincipal' '10.211.89.98' '' '' '1' 'Operator' 'true' } | Should Throw 'fixed roles'
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 0
    }
    It 'rejects payload and enrollment changes without executing maintenance' {
        foreach ($failure in @('payload','enrollment')) {
            $script:principalFailure=$failure
            { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ReadPrincipal' '10.211.89.98' } | Should Throw 'changed'
        }
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 0
    }
    It 'does not start a stopped or expired pilot to perform maintenance' {
        $script:principalEnrollment.phase='disabled'
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ReadPrincipal' '10.211.89.98' } | Should Throw 'enrolled ready'
        $script:principalEnrollment.phase='ready'; $script:principalReady=$false
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ReadPrincipal' '10.211.89.98' } | Should Throw 'enrolled ready'
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 0
    }
    It 'retains uncertain failure without retrying or restoring a role' {
        $script:principalFailure='command'
        { Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ChangePrincipal' '10.211.89.98' '' '' '1' 'Operator' 'true' } | Should Throw 'uncertain'
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 1
    }
    It 'rejects a completed result for another person' {
        $script:principalFailure='person'
        $message=''
        try { $null=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ReadPrincipal' '10.211.89.98' }
        catch { $message=$_.Exception.Message }
        $message | Should Match ('c'*32)
        $message | Should Match 'read the current principal before any new change'
    }
    It 'distinguishes a verified committed change from readiness expiring afterwards' {
        $script:principalFailure='expired-after-commit'
        $result=Invoke-PilotHostOperation $root $TestDrive ('A'*64) 'ChangePrincipal' '10.211.89.98' '' '' '1' 'Operator' 'true'
        $result.operationSucceeded | Should Be $true
        $result.status.readyVerified | Should Be $false
        $result.principal.revision | Should Be 2
    }
}
