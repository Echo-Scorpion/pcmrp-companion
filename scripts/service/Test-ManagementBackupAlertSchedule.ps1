# Observe Task Scheduler resolving a missed daily boundary without changing the backup service.
#requires -Version 5.1
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$registration = Join-Path $PSScriptRoot 'Register-ManagementBackupAlerts.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($registration,[ref]$tokens,[ref]$errors)
$definition = @($ast.FindAll({param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'New-ManagementBackupAlertTriggers'
},$false))
if ($errors.Count -or $definition.Count -ne 1) { throw 'Could not load the registered schedule.' }
. ([scriptblock]::Create($definition[0].Extent.Text))
$triggers = @(New-ManagementBackupAlertTriggers)
$boot = @($triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' })
$daily = @($triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskDailyTrigger' })
if ($boot.Count -ne 1 -or $daily.Count -ne 1 -or !$boot[0].Enabled -or $daily[0].Repetition.Duration -ne 'P1D' -or
    $daily[0].Repetition.Interval -ne 'PT1M' -or $daily[0].DaysInterval -ne 1) { throw 'Unexpected startup or recurring trigger.' }
# Simulate a task that was installed days before the scheduler came back online.
$daily[0].StartBoundary = [DateTime]::UtcNow.Date.AddDays(-2).ToString('yyyy-MM-ddTHH:mm:ssZ',[Globalization.CultureInfo]::InvariantCulture)
$taskName = 'PCMRP-Backup-Alert-Schedule-Fixture-' + [guid]::NewGuid().ToString('N')
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$windowsPrincipal = [Security.Principal.WindowsPrincipal]::new($identity)
$principal = if ($windowsPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount
} else {
    New-ScheduledTaskPrincipal -UserId $identity.User.Value -LogonType Interactive -RunLevel Limited
}
$engine = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $engine -Argument '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "exit 0"'
$opts = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$null = Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $daily[0] -Principal $principal -Settings $opts
try {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $initial = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\'
    if ($initial.NextRunTime -lt (Get-Date).AddSeconds(-2) -or $initial.NextRunTime -gt (Get-Date).AddSeconds(65)) {
        throw 'The missed calendar boundary did not resolve to an upcoming minute.'
    }
    $first = $null
    do {
        Start-Sleep -Seconds 2
        $info = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\'
        if ($info.LastTaskResult -eq 0 -and $info.LastRunTime -ge $initial.NextRunTime.AddSeconds(-2)) {
            if ($first -and $info.LastRunTime -gt $first) {
                $gap = ($info.LastRunTime - $first).TotalSeconds
                if ($gap -lt 50 -or $gap -gt 70) { throw 'The second calendar run did not follow the first in one minute.' }
                Write-Output "Task Scheduler ran the missed-boundary fixture twice, $gap seconds apart."
                return
            }
            $first = $info.LastRunTime
        }
    } while ($clock.Elapsed.TotalSeconds -lt 145)
    throw 'The expected minute runs did not finish.'
} finally {
    Unregister-ScheduledTask -TaskName $taskName -TaskPath '\' -Confirm:$false
}
