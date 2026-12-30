# Send the existing host health rule's transitions to the enrolled Teams Workflow.
#requires -Version 5.1
[CmdletBinding()]
param([switch]$DryRun,[guid]$TestEventId=[guid]::Empty)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ManagementBackupAlerts.ps1')
$base = Join-Path $env:ProgramData 'PCMRPCompanionBackup'
$alerts = Join-Path $base 'Alerts'
if ($TestEventId -ne [guid]::Empty -and !$DryRun) {
    Request-BackupAlertTest $alerts $TestEventId
    Start-ScheduledTask -TaskName 'PCMRP-Management-Backup-Teams-Alerts' -TaskPath '\'
    return
}
$health = Read-ManagementBackupHealth (Join-Path $base 'jobs\Test-ManagementBackupStatus.ps1') (Join-Path $base 'work\profile.json')
if ($DryRun) { $health | ConvertTo-Json -Compress; return }
$send = {
    param($event)
    Send-BackupWorkflowCard (Join-Path $alerts 'endpoint.dpapi') $event
}
Invoke-BackupAlertDelivery $alerts $health $send
Invoke-BackupAlertTests $alerts $send
