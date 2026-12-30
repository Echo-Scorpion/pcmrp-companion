# Install the release laptop's reconciliation tools independently of transient build checkouts.
[CmdletBinding()]
param([string]$SetupConfigurationPath=(Join-Path $env:LOCALAPPDATA 'PCMRPCompanion/ReleasePublishing/stable-workstation.json'))
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'CompanionPublication.ps1')
. (Join-Path $PSScriptRoot 'Get-CompanionScheduledTaskEngine.ps1')
$config=Get-CompanionPublicationConfiguration $SetupConfigurationPath
if (!$config.FeedBase) { throw 'Configure the company stable feed before registering automatic recovery.' }
$settings=(Get-Item -LiteralPath $SetupConfigurationPath).FullName
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$files=@('CompanionPublication.ps1','StableWorkstationSetup.ps1','Wait-CompanionSetupSync.ps1','Sync-CompanionStableSetup.ps1',
    'ReleaseManifest.ps1','ReleaseFeedTls.ps1','ReleaseAuthenticode.ps1','New-CompanionWorkstationKit.ps1','New-CompanionSetup.ps1',
    'Setup-Companion.template.ps1','SetupWindowsSignIn.ps1','WorkstationSetup.nsi') | ForEach-Object { 'scripts/release/companion/'+$_ }
$files+= 'apps/aerial-book-builder/src-tauri/icons/icon.ico'
$manifest=($files | ForEach-Object { $_+' '+(Get-FileHash -LiteralPath (Join-Path $root $_)).Hash }) -join "`n"
$sha=[Security.Cryptography.SHA256]::Create()
try { $key=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($manifest))).Replace('-','') }
finally { $sha.Dispose() }
$runtime=[IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $settings) ('tools/'+$key)))
foreach ($path in $files) {
    $source=Join-Path $root $path
    $copy=Join-Path $runtime $path
    $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($copy))
    if (![IO.File]::Exists($copy)) { [IO.File]::Copy($source,$copy) }
    Assert-CompanionReleaseFile $copy (Get-FileHash -LiteralPath $source).Hash
}
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name='PCMRP Companion stable workstation delivery '+$user
$runner=[IO.Path]::GetFullPath((Join-Path $runtime 'scripts/release/companion/Sync-CompanionStableSetup.ps1'))
$arguments='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$runner+'" -SetupConfigurationPath "'+$settings+'"'
$engine=[IO.Path]::GetFullPath((Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'))
$taskEngine=Get-CompanionScheduledTaskEngine
$action=New-ScheduledTaskAction -Execute $taskEngine -Argument $arguments
$logon=New-ScheduledTaskTrigger -AtLogOn -User $user
$timer=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Minutes 15)
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$options=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$existing=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing -and ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -notin @($engine,$taskEngine) -or !$existing.Actions[0].Arguments.StartsWith('-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+(Split-Path -Parent $settings)+'\tools\',[StringComparison]::OrdinalIgnoreCase))) { throw 'The recovery task name is already used by a different command.' }
$null=Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon,$timer) -Principal $principal -Settings $options -Force
$registered=Get-ScheduledTask -TaskName $name -TaskPath '\'
if (!$registered.Settings.Enabled -or $registered.Actions[0].Arguments -cne $arguments -or 'PT15M' -notin @($registered.Triggers.Repetition.Interval)) { throw 'Recovery task registration did not verify.' }
[pscustomobject]@{task=$name;configuration=$settings;runner=$runner;interval='PT15M'}
