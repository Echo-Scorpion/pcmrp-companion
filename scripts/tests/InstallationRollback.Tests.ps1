#requires -Version 5.1
# Exercise the decisions with plain objects. Never dot-source a setup script.
# No Windows tasks, services, permissions, users or real data are involved.
$ErrorActionPreference = 'Stop'

function Read-InstallationExample([string]$File) {
    $tokens=$null; $errors=$null
    $path=Join-Path $PSScriptRoot ('../probes/' + $File)
    $ast=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw $errors[0] }
    $ast
}

# Only allow the reviewed functions. Every host command in the example
# must resolve to a stand-in. Reject a new dependency before evaluation.
function Select-InstallationDecision($Ast,[string]$Name,[string[]]$Operations) {
    $functions=@($Ast.FindAll({param($n)
        $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $Name
    },$true))
    if ($functions.Count -ne 1) { throw "Expected one $Name" }
    $body=$functions[0]
    $source=$body.Extent.Text
    $calls=$body.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true)
    # Use separate names so these calls cannot fall through to Windows
    # cmdlets or accidentally replace unrelated commands during a test.
    foreach ($command in @($calls | Sort-Object { $_.Extent.StartOffset } -Descending)) {
        $op=$command.GetCommandName()
        if (!$op) {
            if ($Name -ceq 'Invoke-OwnedDatabaseInitialization' -and $command.Extent.Text -ceq '& $Initialize') { continue }
            throw "Unexpected dynamic command in $Name"
        }
        if ($op -ceq 'Out-Null') { continue }
        if ($Name -ceq 'Complete-SourceTaskEnrollment' -and $op -ceq 'Stop-SourceTaskVerified') { continue }
        if ($op -cnotin $Operations) { throw "Unexpected call to $op in $Name" }
        $start=$command.CommandElements[0].Extent.StartOffset-$body.Extent.StartOffset
        if ($source.Substring($start,$op.Length) -cne $op) { throw 'Unexpected call form' }
        $source=$source.Insert($start,'Example-')
    }
    [scriptblock]::Create($source)
}

$reader=Read-InstallationExample 'source-reader/Set-UpSourceReader.ps1'
$bridge=Read-InstallationExample 'service-bridge/Set-UpBridge.ps1'
$pilot=Read-InstallationExample 'policy-service/HostSecurity.ps1'
. (Select-InstallationDecision $reader 'Stop-SourceTaskVerified' @('Start-Sleep'))
. (Select-InstallationDecision $reader 'Complete-SourceTaskEnrollment' @('Assert-SourceTask'))
. (Select-InstallationDecision $pilot 'Invoke-OwnedDatabaseInitialization' @(
    'Get-PilotSetupUserSid','Get-PilotInitializationPlan','Join-Path','Write-PilotNewJson',
    'Set-PilotTreeAccess','Restore-PilotInitializationAccess'))
. (Select-InstallationDecision $bridge 'Disable-Bridge' @(
    'Assert-OwnedRule','Disable-NetFirewallRule','New-BridgeManager','Assert-OwnedIis',
    'Get-OwnedService','Get-Service','Set-Service'))

function Example-Start-Sleep { throw 'No test task should ever have a running process.' }
function Example-Assert-SourceTask($Task,$Configuration,[bool]$CheckAcl=$true) {
    $step = if (!$CheckAcl) { 'initial' } elseif (!$Task.Enabled) { 'check' } else { 'final' }
    $Task.Events.Add($step)
    if ($step -eq 'final' -and $Task.Fail -eq $step) { $Task.Active=1 }
    if ($Task.Fail -eq $step) { throw "Interrupted at $step" }
}

Describe 'Offline reader task status and partial enrollment' {
    It 'reports a configured run level without claiming to observe the running token' {
        $statement=$reader.EndBlock.Statements[-1]
        $table=@($statement.FindAll({param($n)
            $n -is [Management.Automation.Language.HashtableAst] -and $n.Extent.Text.StartsWith('@{taskRegistered=')
        },$true))
        $table.Count | Should Be 1
        # Only the fake task may be queried when evaluating the status record.
        if ($table[0].Find({param($n)
            $n -is [Management.Automation.Language.CommandAst] -or
            ($n -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
                $n.Extent.Text -cne '$task.GetInstances(0)')
        },$true)) { throw 'Unexpected operation in reader status' }
        $configuration=[pscustomobject]@{instanceId='example'}
        foreach ($n in 0,1) {
            $task=[pscustomobject]@{Enabled=$true;State=3;LastTaskResult=0;LastRunTime=$null;Active=$n}
            $task | Add-Member ScriptMethod GetInstances { [pscustomobject]@{Count=$this.Active} }
            $record=& ([scriptblock]::Create($table[0].Extent.Text))
            $record.running | Should Be $n
            $record.limitedRunLevelConfigured | Should Be $true
            (@($record.Keys | Where-Object { $_ -match 'token|elevated|limited|privilege' }) -join ',') | Should Be 'limitedRunLevelConfigured'
        }
    }

    It 'returns to stopped after a failed apply, readback or final check' {
        $configuration=[pscustomobject]@{instanceId='example'}
        $taskSddl='fixture'
        foreach ($point in 'initial','apply','check','final','success') {
            $task=[pscustomobject]@{
                Enabled=$false; Fail=$point; Events=[Collections.Generic.List[string]]::new()
                Active=0; StopVerified=$false
            }
            $task | Add-Member ScriptMethod SetSecurityDescriptor {
                $this.Events.Add('apply')
                if ($this.Fail -eq 'apply') { throw 'fixture apply failure' }
            }
            $task | Add-Member ScriptMethod Stop {
                if ($this.Enabled) { throw 'Must disable before stop' }
                $this.Events.Add('stop')
                $this.Active=0
            }
            $task | Add-Member ScriptMethod GetInstances {
                if ($this.Events.Contains('stop') -and !$this.Enabled -and !$this.Active) {
                    $this.StopVerified=$true
                }
                [pscustomobject]@{Count=$this.Active}
            }
            $failure=$null
            try { Complete-SourceTaskEnrollment $task $configuration } catch { $failure=$_.Exception.Message }
            $expected=@{
                initial='initial'; apply='initial,apply,stop'; check='initial,apply,check,stop'
                final='initial,apply,check,final,stop'; success='initial,apply,check,final'
            }
            ($task.Events -join ',') | Should Be ($expected[$point])
            $task.Enabled | Should Be ($point -eq 'success')
            $task.StopVerified | Should Be ($point -in 'apply','check','final')
            $task.Active | Should Be 0
            [bool]$failure | Should Be ($point -ne 'success')
            if ($point -eq 'apply') { $failure | Should Match 'fixture apply failure' }
            elseif ($point -ne 'success') { $failure | Should Match "Interrupted at $point" }
        }
    }
}

function Example-Get-PilotSetupUserSid { 'synthetic' }
function Example-Get-PilotInitializationPlan($Sid) { return @{owner=$Sid} }
function Example-Join-Path($Root,$Child) { "$Root/$Child" }
function Example-Write-PilotNewJson($Path,$Record) {
    if ($Record.sid -cne 'synthetic' -or $Record.instanceId -cne 'example') {
        throw 'Wrong initialization owner'
    }
    if ($Path -ceq 'fixture/admin/initialization-access.complete.json') {
        if ($Record.restored -ne $true) { throw 'Missing restoration' }
        if ($mask -band 16) { throw 'completion write failed' }
        $observed.Add('complete')
    } elseif ($Path -ceq 'fixture/admin/initialization-access.json') {
        if ($Record.ContainsKey('restored')) { throw 'Premature restoration claim' }
        $observed.Add('begin')
        if ($mask -band 1) { throw 'intent failure' }
    } else { throw 'Unexpected initialization record' }
}
function Example-Set-PilotTreeAccess {
    $observed.Add('temporary')
    if ($mask -band 2) { throw 'partial grant' }
}
function Example-Restore-PilotInitializationAccess {
    $observed.Add('restore')
    if ($mask -band 8) { throw 'partial restoration' }
}

Describe 'Offline initialization handback' {
    It 'publishes completion only after both initialization and permission restoration succeed' {
        # Bits 1 through 8 cover every combination before completion.
        # Only the otherwise successful path can reach a failed final write.
        foreach ($mask in 0..16) {
            $observed=[Collections.Generic.List[string]]::new()
            $intent=@{instanceId='example'}
            $failure=$null
            $result=$null
            try {
                $result=Invoke-OwnedDatabaseInitialization 'fixture' $intent {
                    $observed.Add('initialize')
                    if ($mask -band 4) { throw 'initialize failed' }
                    'initialized'
                }
            } catch { $failure=$_.Exception.Message }
            $expected = if ($mask -band 1) { 'begin' }
                elseif ($mask -band 2) { 'begin,temporary,restore' }
                elseif ($mask) { 'begin,temporary,initialize,restore' }
                else { 'begin,temporary,initialize,restore,complete' }
            ($observed -join ',') | Should Be $expected
            [bool]$failure | Should Be ($mask -ne 0)
            $intent.Count | Should Be 1
            if (!$mask) { $result | Should Be 'initialized' }
            else { ($null -eq $result) | Should Be $true }
            if ($mask -band 1) { $failure | Should Match 'intent failure' }
            else {
                if ($mask -band 2) { $failure | Should Match 'partial grant' }
                elseif ($mask -band 4) { $failure | Should Match 'initialize failed' }
                if ($mask -band 8) { $failure | Should Match 'partial restoration' }
                if ($mask -band 16) { $failure | Should Match 'completion write failed' }
            }
        }
    }
}

function Add-ExampleBridgeStep($Trace,[int]$Flag,[string]$Step) {
    $Trace.Seen.Add($Step)
    if ($Trace.Faults -band $Flag) { throw "Interrupted $Step" }
}
function Example-Assert-OwnedRule { return $true }
function Example-Disable-NetFirewallRule($Name,$PolicyStore) {
    if ($Name -cne 'example-rule' -or $PolicyStore -cne 'PersistentStore') { throw 'Unexpected rule' }
    Add-ExampleBridgeStep $trace 1 'rule'
}
function Example-New-BridgeManager { return $managerFixture }
function Example-Assert-OwnedIis {}
function Example-Get-OwnedService { return 'fake' }
function Example-Set-Service($Name,$StartupType) {
    if ($Name -cne 'example-service' -or $StartupType -cne 'Disabled') { throw 'Unexpected startup change' }
    Add-ExampleBridgeStep $trace 16 'startup'
}
function Example-Get-Service($Name) {
    if ($Name -cne 'example-service') { throw 'Unexpected service' }
    return $serviceFixture
}

Describe 'Offline bridge shutdown' {
    It 'attempts every independent cleanup even when disabling automatic start fails' {
        $state=[pscustomobject]@{client='example'}
        $allowName='example-rule'
        $serviceName='example-service'
        $siteName='example'
        $trace=[pscustomobject]@{Seen=[Collections.Generic.List[string]]::new();Faults=0}
        $site=[pscustomobject]@{ServerAutoStart=$true;State='Started';Trace=$trace}
        $site | Add-Member ScriptMethod Stop { Add-ExampleBridgeStep $this.Trace 4 'site' }
        $pool=[pscustomobject]@{State='Started';Trace=$trace}
        $pool | Add-Member ScriptMethod Stop { Add-ExampleBridgeStep $this.Trace 8 'pool' }
        $managerFixture=[pscustomobject]@{Sites=@{example=$site};ApplicationPools=@{example=$pool};Trace=$trace}
        $managerFixture | Add-Member ScriptMethod CommitChanges { Add-ExampleBridgeStep $this.Trace 2 'commit' }
        $managerFixture | Add-Member ScriptMethod Dispose { $this.Trace.Seen.Add('dispose') }
        $serviceFixture=[pscustomobject]@{Status='Running';Trace=$trace;Waited=$false}
        $serviceFixture | Add-Member ScriptMethod Stop { Add-ExampleBridgeStep $this.Trace 32 'service' }
        $serviceFixture | Add-Member ScriptMethod WaitForStatus { $this.Waited=($args[0] -eq 'Stopped') }
        $reasons=@(
            'allow rule containment','site automatic start','site stop','pool stop',
            'service startup disable','service stop'
        )
        foreach ($mask in 0..63) {
            $trace.Seen.Clear()
            $trace.Faults=$mask
            $site.ServerAutoStart=$true
            $serviceFixture.Waited=$false
            $failure=''
            try { Disable-Bridge } catch { $failure=$_.Exception.Message }
            ($trace.Seen -join ',') | Should Be 'rule,commit,site,pool,dispose,startup,service'
            $site.ServerAutoStart | Should Be $false
            $serviceFixture.Waited | Should Be (($mask -band 32) -eq 0)
            $expected=@(for ($i=0;$i -lt $reasons.Count;$i++) {
                if ($mask -band (1 -shl $i)) { $reasons[$i] }
            })
            if (!$mask) { $failure | Should Be '' }
            else { $failure | Should Be ('Containment needs inspection: '+($expected -join ', ')) }
        }
    }
}
