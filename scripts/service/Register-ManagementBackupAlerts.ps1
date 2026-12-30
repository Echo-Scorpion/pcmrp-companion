# Enroll or update independent alert delivery under the existing backup host's protected directory.
#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]
param([Security.SecureString]$WorkflowUrl,[switch]$RotateEndpoint)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ManagementBackupAlerts.ps1')

function New-ManagementBackupAlertTriggers {
    # Recalculate the minute schedule every UTC day. A past, missed installation-time
    # trigger must not be the host's only source of future ticks after a reboot.
    $midnight = [DateTime]::UtcNow.Date
    $daily = New-ScheduledTaskTrigger -Daily -At $midnight
    $daily.StartBoundary = $midnight.ToString('yyyy-MM-ddTHH:mm:ssZ',[Globalization.CultureInfo]::InvariantCulture)
    $daily.Repetition = (New-ScheduledTaskTrigger -Once -At $midnight -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 1)).Repetition
    New-ScheduledTaskTrigger -AtStartup
    $daily
}

function Assert-BackupAlertPath([string]$Path,[switch]$Private) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'A backup alert path is a link.' }
    $acl = Get-Acl -LiteralPath $item.FullName
    $trusted = @('S-1-5-18','S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw 'Unexpected backup alert path owner.' }
    foreach ($entry in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($entry.AccessControlType -eq 'Allow' -and $entry.IdentityReference.Value -notin $trusted -and
            ($Private -or (([int]$entry.FileSystemRights -band 0x500D0156) -ne 0))) { throw 'Unexpected access to backup alert path.' }
    }
}
$base = Join-Path $env:ProgramData 'PCMRPCompanionBackup'
Assert-BackupAlertPath $base
foreach ($path in 'jobs','work','jobs\Test-ManagementBackupStatus.ps1','work\profile.json') {
    Assert-BackupAlertPath (Join-Path $base $path) -Private
}
$alerts = Join-Path $base 'Alerts'
if (!(Test-Path -LiteralPath $alerts)) {
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in 'S-1-5-18','S-1-5-32-544') {
        $identity = [Security.Principal.SecurityIdentifier]::new($sid)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    $null = [IO.Directory]::CreateDirectory($alerts,$acl)
}
Assert-BackupAlertPath $alerts -Private
if (!(Get-Item -LiteralPath $alerts).PSIsContainer) { throw 'The backup Alerts directory is unavailable.' }
$endpoint = Join-Path $alerts 'endpoint.dpapi'
if (Test-Path -LiteralPath $endpoint) {
    Assert-BackupAlertPath $endpoint -Private
    if ($WorkflowUrl -and !$RotateEndpoint) { throw 'Use -RotateEndpoint to change an existing Teams Workflow.' }
}
$names = @('ManagementBackupAlerts.ps1','Send-ManagementBackupAlert.ps1')
$fingerprints = @($names | ForEach-Object { (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $_)).Hash })
$sha = [Security.Cryptography.SHA256]::Create()
try { $version = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes(($fingerprints -join ':')))).Replace('-','') }
finally { $sha.Dispose() }
$dir = [IO.Directory]::CreateDirectory((Join-Path $alerts $version)).FullName
Assert-BackupAlertPath $dir -Private
foreach ($name in $names) {
    $src = Join-Path $PSScriptRoot $name
    $dest = Join-Path $dir $name
    if (![IO.File]::Exists($dest)) { [IO.File]::Copy($src,$dest,$false) }
    Assert-BackupAlertPath $dest -Private
    if ((Get-FileHash -LiteralPath $dest).Hash -cne (Get-FileHash -LiteralPath $src).Hash) { throw 'The alert script copy does not match the reviewed source.' }
}
$engine = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskName = 'PCMRP-Management-Backup-Teams-Alerts'
$existing = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
$optionsPrefix = '-NoLogo -NoProfile -NonInteractive'
$prefix = $optionsPrefix+' -ExecutionPolicy RemoteSigned -File "'
$runnerName = 'Send-ManagementBackupAlert.ps1'
if ($existing) {
    $pattern = '^'+[regex]::Escape($optionsPrefix)+'(?: -ExecutionPolicy RemoteSigned)?'+[regex]::Escape(' -File "'+$alerts+'\')+'[A-F0-9]{64}\\'+[regex]::Escape($runnerName+'"')+'$'
    if ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ine $engine -or $existing.Actions[0].Arguments -notmatch $pattern -or
        $existing.Principal.UserId -notin @('SYSTEM','NT AUTHORITY\SYSTEM','S-1-5-18')) { throw 'A different scheduled task uses the backup alert task name.' }
}
if (!(Test-Path -LiteralPath $endpoint) -or $RotateEndpoint) {
    if (!$WorkflowUrl) { $WorkflowUrl = Read-Host -Prompt 'Teams Workflow callback URL' -AsSecureString }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($WorkflowUrl)
    try {
        $plain = [Runtime.InteropServices.Marshal]::PtrToStringUni($pointer)
        $null = Confirm-BackupWorkflowUri $plain
        Add-Type -AssemblyName System.Security
        $bytes = [Text.Encoding]::UTF8.GetBytes($plain)
        try { Write-BackupAlertFile $endpoint ([Security.Cryptography.ProtectedData]::Protect($bytes,$null,'LocalMachine')) }
        finally { [Array]::Clear($bytes,0,$bytes.Length) }
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($pointer); $plain=$null }
}
Assert-BackupAlertPath $endpoint -Private
$runner = Join-Path $dir $runnerName
$action = New-ScheduledTaskAction -Execute $engine -Argument ($prefix+$runner+'"')
$triggers = @(New-ManagementBackupAlertTriggers)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$options = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
$null = Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $triggers -Principal $principal -Settings $options -Force
$registered = Get-ScheduledTask -TaskName $taskName -TaskPath '\'
$boot = @($registered.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' -and $_.Enabled })
$daily = @($registered.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskDailyTrigger' -and $_.Enabled -and
    $_.DaysInterval -eq 1 -and $_.Repetition.Interval -eq 'PT1M' -and $_.Repetition.Duration -eq 'P1D' })
if (!$registered.Settings.Enabled -or $registered.Actions[0].Arguments -cne $action.Arguments -or $boot.Count -ne 1 -or $daily.Count -ne 1) {
    throw 'The backup alert task registration did not verify.'
}
[pscustomobject]@{task=$taskName;runner=$runner;interval='PT1M'}
