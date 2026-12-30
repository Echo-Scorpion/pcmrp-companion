# Function-only orchestration tests; no VM, service, credentials or trust changes.
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Test-BridgeRecovery.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Recovery helper does not parse.' }
foreach ($function in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}

Describe 'Installed bridge recovery orchestration' {
    BeforeEach {
        $script:steps=@(); $script:startCount=0; $script:readCount=0; $script:failStep=''; $script:cleanupFails=$false; $script:staleAudience=$false; $script:staleReceipt=$false
        Mock Invoke-RecoverySetup {
            $script:steps+=$Mode
            if ($Mode -eq 'Start') { $script:startCount++ }
            if ($Mode -eq $script:failStep -or ($Mode -eq 'Start' -and $script:failStep -eq 'SecondStart' -and $script:startCount -eq 2)) { throw ('fixture ' + $script:failStep) }
            if ($Mode -eq 'Disable' -and $script:cleanupFails) { throw 'fixture cleanup failed' }
            if ($Mode -eq 'Start') { return [pscustomobject]@{status='ready-for-client-verification';endpoint='https://192.168.1.2:18445';certificateSha256=('C'*64);allowedSid='S-1-5-21-1-2-3-1001'} }
            $token=if ($script:staleReceipt) { 'old' } else { 'first' }
            return [pscustomobject]@{disabledVerified=$true;existingLayoutUnchanged=$true;processCleanupVerified=$true;serviceState='Stopped';supervisor=[pscustomobject]@{phase='stopped';jobEmpty=$true;forcedStop=$false;bootToken=$token}}
        }
        Mock Read-RecoveryBoot {
            $script:readCount++
            if ($script:readCount -eq 1) { return @{token='first';audience='first-audience'} }
            return @{token='second';audience=$(if ($script:staleAudience) { 'first-audience' } else { 'second-audience' })}
        }
        Mock Request-ControlledWorkerExit { $script:steps+='Exit'; if ($script:failStep -eq 'Exit') { throw 'fixture exit request failed' } }
        Mock Wait-ControlledWorkerExit { $script:steps+='Wait'; if ($script:failStep -eq 'Wait') { throw 'fixture deadline' } }
        Mock Assert-RecoveryWorkerGone { if ($script:failStep -eq 'Readiness') { throw 'fixture readiness remains' } }
    }
    It 'observes worker loss before disabling and preparing one fresh boot' {
        $result=Invoke-BridgeRecovery
        $result.status | Should Be 'ready-for-recovery-client-verification'
        $result.controlledWorkerExitObserved | Should Be $true
        $result.priorJobEmpty | Should Be $true
        $result.freshBootAndAudience | Should Be $true
        ($script:steps -join ',') | Should Be 'Status,Start,Exit,Wait,Status,Disable,Start'
    }
    It 'does not mutate resources after failed initial status' {
        $script:failStep='Status'
        (Invoke-BridgeRecovery).status | Should Be 'failed'
        ($script:steps -join ',') | Should Be 'Status'
    }
    It 'contains a partial first start failure' {
        $script:failStep='Start'
        $result=Invoke-BridgeRecovery
        $result.error | Should Match 'Start'
        $result.cleanup.disabledVerified | Should Be $true
        ($script:steps -join ',') | Should Be 'Status,Start,Disable'
    }
    It 'contains failed exit requests, deadlines and stale publication' {
        foreach ($failure in @('Exit','Wait','Readiness')) {
            $script:steps=@(); $script:startCount=0; $script:readCount=0
            $script:failStep=$failure
            $result=Invoke-BridgeRecovery
            $result.status | Should Be 'failed'
            $result.cleanup.disabledVerified | Should Be $true
            $script:steps[-1] | Should Be 'Disable'
        }
    }
    It 'rejects an old supervisor receipt even if it says the Job is empty' {
        $script:staleReceipt=$true
        $result=Invoke-BridgeRecovery
        $result.error | Should Match 'Current-boot'
        $script:startCount | Should Be 1
        $script:steps[-1] | Should Be 'Disable'
    }
    It 'contains a failed second start' {
        $script:failStep='SecondStart'
        $result=Invoke-BridgeRecovery
        $result.error | Should Match 'SecondStart'
        $result.cleanup.disabledVerified | Should Be $true
        $script:steps[-1] | Should Be 'Disable'
    }
    It 'requires a new audience rather than accepting a restarted process alone' {
        $script:staleAudience=$true
        $result=Invoke-BridgeRecovery
        $result.error | Should Match 'Fresh proof boot'
        $script:steps[-1] | Should Be 'Disable'
    }
    It 'retains cleanup failure separately from the original failure' {
        $script:failStep='Exit'; $script:cleanupFails=$true
        $result=Invoke-BridgeRecovery
        $result.error | Should Match 'exit request'
        $result.cleanupError | Should Match 'cleanup failed'
        $result.status | Should Be 'failed'
    }
    It 'rejects truthy containment receipts' {
        $status=[pscustomobject]@{disabledVerified='false';existingLayoutUnchanged=$true;processCleanupVerified=$true}
        { Assert-RecoveryContained $status } | Should Throw 'unverified'
    }
}

Describe 'Recovery runtime boundary' {
    BeforeEach {
        $runtime=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path $runtime
        $audience='urn:pcmrp:python-bridge-proof:' + ('a'*32)
        [IO.File]::WriteAllText((Join-Path $runtime 'boot.id'),('b'*32))
        [IO.File]::WriteAllText((Join-Path $runtime 'audience.txt'),$audience)
        @{synthetic=$true;endpoint='https://127.0.0.1:18444/';audience=$audience} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runtime 'ready.json')
    }
    It 'reads only consistent bounded boot metadata' {
        (Read-RecoveryBoot).audience | Should Be $audience
        [IO.File]::WriteAllText((Join-Path $runtime 'audience.txt'),'changed')
        { Read-RecoveryBoot } | Should Throw 'Unexpected proof boot'
    }
    It 'creates the exact stop marker without replacing an existing file' {
        Request-ControlledWorkerExit
        (Get-Item -LiteralPath (Join-Path $runtime 'stop.request')).Length | Should Be 0
        { Request-ControlledWorkerExit } | Should Throw
    }
    It 'has a bounded wait when the service never observes exit' {
        Mock Get-RecoveryServiceState { 'Running' }
        Mock Start-Sleep { }
        { Wait-ControlledWorkerExit 10 } | Should Throw 'deadline'
    }
    It 'returns after an observed service stop' {
        Mock Get-RecoveryServiceState { 'Stopped' }
        { Wait-ControlledWorkerExit 1000 } | Should Not Throw
    }
}
