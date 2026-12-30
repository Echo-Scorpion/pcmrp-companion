# Parse the installer as text only. Do not enrol a task, start a process or contact a workflow.
function Get-BackupPlanSyntax([string]$Name) {
    $tokens = $null
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $Name),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw "Unexpected syntax in $Name" }
    return $ast
}

Describe 'Offline management backup alert plan' {
    It 'restores a daily UTC minute schedule alongside the startup signal' {
        $ast = Get-BackupPlanSyntax 'Register-ManagementBackupAlerts.ps1'
        $plan = @($ast.FindAll({param($node)
            $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'New-ManagementBackupAlertTriggers'
        },$false))
        $plan.Count | Should Be 1
        $commands = $plan[0].FindAll({param($node) $node -is [Management.Automation.Language.CommandAst]},$true)
        foreach ($command in $commands) {
            @('New-ScheduledTaskTrigger','New-TimeSpan') -ccontains $command.GetCommandName() | Should Be $true
        }

        # A local constructor returns inert objects even on machines with Task Scheduler.
        function New-ScheduledTaskTrigger {
            param([switch]$Daily,[switch]$AtStartup,[switch]$Once,[datetime]$At,
                [timespan]$RepetitionInterval,[timespan]$RepetitionDuration,[int]$DaysInterval=1)
            if ($AtStartup) { return [pscustomobject]@{Kind='Boot'} }
            if ($Once) {
                return [pscustomobject]@{Kind='Once';Repetition=@{Interval=$RepetitionInterval;Duration=$RepetitionDuration;Start=$At}}
            }
            if (!$Daily) { throw 'Expected a daily trigger' }
            return [pscustomobject]@{Kind='Daily';StartBoundary='';At=$At;Days=$DaysInterval;Repetition=$null}
        }
        . ([scriptblock]::Create($plan[0].Extent.Text))
        $first = [datetime]::UtcNow.Date
        $triggers = @(New-ManagementBackupAlertTriggers)
        $last = [datetime]::UtcNow.Date
        $triggers.Count | Should Be 2
        @($triggers | Where-Object Kind -eq 'Boot').Count | Should Be 1
        $daily = @($triggers | Where-Object Kind -eq 'Daily')
        $daily.Count | Should Be 1
        $d = $daily[0]
        $d.At.Kind.ToString() | Should BeExactly 'Utc'
        @($first,$last) -contains $d.At | Should Be $true
        $d.StartBoundary | Should BeExactly ($d.At.ToString('yyyy-MM-ddTHH:mm:ssZ',[Globalization.CultureInfo]::InvariantCulture))
        $d.Days | Should Be 1
        $d.Repetition.Start | Should Be $d.At
        $d.Repetition.Interval.TotalSeconds | Should Be 60
        $d.Repetition.Duration.TotalMinutes | Should Be 1440
    }

    It 'sets the process policy before the script path in both backup commands' {
        $register = Get-BackupPlanSyntax 'Register-ManagementBackupAlerts.ps1'
        $health = Get-BackupPlanSyntax 'ManagementBackupAlerts.ps1'
        # Read only the three constant string fragments. Never execute the setup body.
        $strings = @{}
        foreach ($statement in $register.EndBlock.Statements) {
            if ($statement -isnot [Management.Automation.Language.AssignmentStatementAst]) { continue }
            $name = $statement.Left.Extent.Text
            if ($name -cin '$optionsPrefix','$runnerName') {
                $strings[$name] = $statement.Right.Expression.SafeGetValue()
            } elseif ($name -ceq '$prefix') {
                $statement.Right.Expression.Left.Extent.Text | Should BeExactly '$optionsPrefix'
                $statement.Right.Expression.Operator.ToString() | Should BeExactly 'Plus'
                $strings[$name] = $statement.Right.Expression.Right.SafeGetValue()
            }
        }
        $strings['$runnerName'] | Should BeExactly 'Send-ManagementBackupAlert.ps1'
        $prefix = $strings['$optionsPrefix'] + $strings['$prefix']
        $prefix | Should BeExactly '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'
        $actions = @($register.FindAll({param($node)
            $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -ceq 'New-ScheduledTaskAction'
        },$true))
        $actions.Count | Should Be 1
        $argsShown = @($actions[0].CommandElements | ForEach-Object { $_.Extent.Text -replace '\s+','' })
        ($argsShown -join ' ') | Should BeExactly 'New-ScheduledTaskAction -Execute $engine -Argument ($prefix+$runner+''"'')'

        $reader = $health.Find({param($node)
            $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Read-ManagementBackupHealth'
        },$false)
        $calls = @($reader.FindAll({param($node)
            $node -is [Management.Automation.Language.CommandAst] -and $node.CommandElements[0].Extent.Text -ceq '$engine'
        },$true))
        $calls.Count | Should Be 1
        $argsShown = @($calls[0].CommandElements | ForEach-Object { $_.Extent.Text })
        ($argsShown -join ' ') | Should BeExactly '$engine -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $Rule -Profile $Profile'
    }
}
