#requires -Version 5.1
# Source structure only. The sole input is the repository's setup source.
# Both scripts/tests and tmp/static-setup-126 are two levels below the root.
$setupSourceFile = [IO.Path]::GetFullPath(
    [IO.Path]::Combine($PSScriptRoot, '..\..\scripts\Set-PilotRemoteAccess.ps1'))
$setupTokens = $null
$setupErrors = $null
$setupSourceTree = [Management.Automation.Language.Parser]::ParseFile(
    $setupSourceFile, [ref]$setupTokens, [ref]$setupErrors)
if ($setupErrors.Count -or !$setupSourceTree) { throw 'Cannot parse the setup source.' }
$setupTop = $setupSourceTree.EndBlock

# Inspect direct statements only. A comment, a string or an unreachable nested
# call must not satisfy an assertion about a call in the surrounding block.
function Get-SetupSourceNode($Block, [string]$Kind, [string]$Name = '') {
    $nodes = @(foreach ($item in $Block.Statements) {
        if ($item.GetType().Name -cne $Kind) { continue }
        if (!$Name) { $item; continue }
        $label = switch ($Kind) {
            'FunctionDefinitionAst' { $item.Name }
            'AssignmentStatementAst' { $item.Left.Extent.Text }
            'ForEachStatementAst' { $item.Variable.VariablePath.UserPath }
            'PipelineAst' {
                $element = $item.PipelineElements[0]
                if ($element -is [Management.Automation.Language.CommandAst]) {
                    $element.GetCommandName()
                }
            }
        }
        if ($label -ceq $Name) { $item }
    })
    if ($nodes.Count -ne 1) { throw "Expected one direct $Kind $Name, found $($nodes.Count)." }
    return $nodes[0]
}

function Get-SetupSourceBody([string]$Name) {
    $definition = Get-SetupSourceNode $setupTop 'FunctionDefinitionAst' $Name
    return $definition.Body.EndBlock
}

# Require whole alternatives of a top-level OR expression. For example, a
# comparison hidden in an unrelated AND expression does not qualify.
function Get-SetupSourceGuard($Block, [string[]]$Terms, [switch]$Returns) {
    $guards = @(foreach ($item in $Block.Statements) {
        if ($item -isnot [Management.Automation.Language.IfStatementAst] -or
            $item.Clauses.Count -ne 1 -or $item.ElseClause) { continue }
        $condition = $item.Clauses[0].Item1
        if ($condition.PipelineElements.Count -ne 1) { continue }
        $expression = $condition.PipelineElements[0].Expression
        if (!$expression) { continue }
        $parts = @()
        while ($expression -is [Management.Automation.Language.BinaryExpressionAst] -and
            $expression.Operator -eq [Management.Automation.Language.TokenKind]::Or) {
            $parts += ($expression.Right.Extent.Text -replace '\s+', ' ')
            $expression = $expression.Left
        }
        $parts += ($expression.Extent.Text -replace '\s+', ' ')
        $present = $true
        foreach ($term in $Terms) {
            if ($term -cnotin $parts) { $present = $false }
        }
        if ($present) { $item }
    })
    if ($guards.Count -ne 1) { throw "Expected a unique guard for $Terms." }
    $branch = $guards[0].Clauses[0].Item2.Statements
    if ($Returns) {
        if ($branch[-1] -isnot [Management.Automation.Language.ReturnStatementAst]) {
            throw "Expected a final return for $Terms."
        }
    } elseif ($branch.Count -ne 1 -or $branch[0] -isnot [Management.Automation.Language.ThrowStatementAst]) {
        throw "Expected an immediate throw for $Terms."
    }
    return $guards[0]
}

Describe 'Installer source guards' {
    It 'rejects existing entries and rechecks the original folder before returning without changes' {
        $preflight = Get-SetupSourceBody 'Assert-NewSshSetup'
        $preflight.Statements[-1].Extent.Text | Should Be 'return (Read-EmptySshDirectory)'
        $read = Get-SetupSourceBody 'Read-EmptySshDirectory'
        $ordinary = Get-SetupSourceGuard $read @(
            '-not $directory.PSIsContainer', '($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)')
        $empty = Get-SetupSourceGuard $read '@(Get-ChildItem -LiteralPath $sshRoot -Force).Count'
        $ordinary.Extent.StartOffset | Should BeLessThan $empty.Extent.StartOffset
        $empty.Extent.StartOffset | Should BeLessThan $read.Statements[-1].Extent.StartOffset
        $read.Statements[-1].GetType().Name | Should Be 'ReturnStatementAst'
        $init = Get-SetupSourceBody 'Initialize-SshDirectory'
        $again = Get-SetupSourceNode $init 'AssignmentStatementAst' '$current'
        $again.Right.Extent.Text | Should Be 'Read-EmptySshDirectory'
        $prior = Get-SetupSourceGuard $init '$sshDirectory.Exists' -Returns
        $branch = $prior.Clauses[0].Item2
        $branch.Statements.Count | Should Be 2
        $null = Get-SetupSourceGuard $branch @('-not $current.Exists', '$current.Sddl -ne $sshDirectory.Sddl')
        $branch.Statements[-1].Extent.Text | Should Be 'return'
        $init.Statements[0].Extent.StartOffset | Should Be $again.Extent.StartOffset
        $init.Statements[1].Extent.StartOffset | Should Be $prior.Extent.StartOffset
        $change = Get-SetupSourceNode $init 'PipelineAst' 'Set-ProtectedAcl'
        $prior.Extent.EndOffset | Should BeLessThan $change.Extent.StartOffset
    }

    It 'rejects unexpected entries, mismatched ownership and completed records before either recovery return' {
        $resume = Get-SetupSourceBody 'Read-ResumableSshSetup'
        $entries = Get-SetupSourceGuard $resume @(
            '$entries.Count -ne $expectedEntries.Count',
            '@($entries | Where-Object Name -notin $expectedEntries).Count')
        $read = Get-SetupSourceNode $resume 'AssignmentStatementAst' '$saved'
        $owner = Get-SetupSourceGuard $resume @(
            '$saved.owner -ne ''PCMRP-Pilot-SSH-v1''', '$saved.machineGuid -ne $machineGuid')
        $checkpoint = Get-SetupSourceGuard $resume @(
            '-not $saved.serviceCreated', '-not $saved.defaultRuleCreated', '$saved.completed')
        $configured = Get-SetupSourceGuard $resume '$Configured' -Returns
        $inside = $configured.Clauses[0].Item2
        $inside.Statements.Count | Should Be 2
        $null = Get-SetupSourceNode $inside 'PipelineAst' 'Assert-ConfiguredRecovery'
        $inside.Statements[-1].Extent.Text | Should Be 'return $saved'
        $finish = Get-SetupSourceNode $resume 'ReturnStatementAst'
        $finish.Extent.Text | Should Be 'return $saved'
        $finish.Extent.StartOffset | Should Be $resume.Statements[-1].Extent.StartOffset
        $entries.Extent.EndOffset | Should BeLessThan $read.Extent.StartOffset
        $read.Extent.EndOffset | Should BeLessThan $owner.Extent.StartOffset
        $owner.Extent.EndOffset | Should BeLessThan $checkpoint.Extent.StartOffset
        $checkpoint.Extent.EndOffset | Should BeLessThan $configured.Extent.StartOffset
        $configured.Extent.EndOffset | Should BeLessThan $finish.Extent.StartOffset
    }

    It 'checks permissions and file identity before completion and rethrows the original failure after cleanup' {
        $writer = Get-SetupSourceBody 'Set-ProtectedAcl'
        $write = Get-SetupSourceNode $writer 'PipelineAst' 'Set-Acl'
        $write.Extent.StartOffset | Should Be $writer.Statements[-1].Extent.StartOffset
        $write.PipelineElements.Count | Should Be 1
        $parts = @(foreach ($part in $write.PipelineElements[0].CommandElements) { $part.Extent.Text })
        ($parts -join ',') | Should Be 'Set-Acl,-LiteralPath,$Path,-AclObject,$acl'
        $write.PipelineElements[0].Redirections.Count | Should Be 0
        $protect = Get-SetupSourceBody 'Protect-HostPrivateKeys'
        $capture = Get-SetupSourceNode $protect 'AssignmentStatementAst' '$keys'
        $capture.Right.Extent.Text | Should Be '@(Get-HostPrivateKeyFiles)'
        $loop = Get-SetupSourceNode $protect 'ForEachStatementAst' 'key'
        $loop.Condition.Extent.Text | Should Be '$keys'
        $capture.Extent.EndOffset | Should BeLessThan $loop.Extent.StartOffset
        $apply = Get-SetupSourceNode $loop.Body 'PipelineAst' 'Set-ProtectedAcl'
        $apply.PipelineElements[0].CommandElements[1].Extent.Text | Should Be '$key.Path'
        $readback = Get-SetupSourceNode $loop.Body 'AssignmentStatementAst' '$acl'
        $readback.Right.Extent.Text | Should Be 'Get-Acl -LiteralPath $key.Path'
        $permissions = Get-SetupSourceGuard $loop.Body @(
            '$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $administratorSid.Value',
            '-not $acl.AreAccessRulesProtected', '$rules.Count -ne 2')
        $unchanged = Get-SetupSourceGuard $loop.Body '(Get-FileHash -LiteralPath $key.Path -Algorithm SHA256).Hash -ne $key.Hash'
        $apply.Extent.EndOffset | Should BeLessThan $readback.Extent.StartOffset
        $readback.Extent.EndOffset | Should BeLessThan $permissions.Extent.StartOffset
        $permissions.Extent.EndOffset | Should BeLessThan $unchanged.Extent.StartOffset

        $stop = Get-SetupSourceNode $setupTop 'AssignmentStatementAst' '$ErrorActionPreference'
        $stop.Right.Extent.Text | Should Be "'Stop'"
        $operation = Get-SetupSourceNode $setupTop 'TryStatementAst'
        $stop.Extent.EndOffset | Should BeLessThan $operation.Extent.StartOffset
        $verify = Get-SetupSourceNode $operation.Body 'PipelineAst' 'Protect-HostPrivateKeys'
        $done = Get-SetupSourceNode $operation.Body 'AssignmentStatementAst' '$state.completed'
        $done.Right.Extent.Text | Should Be '$true'
        $verify.Extent.EndOffset | Should BeLessThan $done.Extent.StartOffset
        $operation.CatchClauses.Count | Should Be 1
        $catch = $operation.CatchClauses[0]
        $catch.CatchTypes.Count | Should Be 0
        $catch.Body.Statements[0].Extent.Text | Should Be '$setupError = $_'
        $cleanup = Get-SetupSourceNode $catch.Body 'TryStatementAst'
        $null = Get-SetupSourceNode $cleanup.Body 'PipelineAst' 'Disable-OwnedAccess'
        $catch.Body.Statements[-1].GetType().Name | Should Be 'ThrowStatementAst'
        $catch.Body.Statements[-1].Extent.Text | Should Be 'throw $setupError'
    }
}
