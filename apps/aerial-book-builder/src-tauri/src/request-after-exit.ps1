# Runs in the closing user's context, only for an already downloaded update.
$ErrorActionPreference = 'Stop'
function Request-CompanionTask($Cache, $Exe, $Installation, $Employee, $HostHash, $WorkerHash) {
    if ($HostHash -cnotmatch '^[0-9A-F]{64}$' -or $WorkerHash -cnotmatch '^[0-9A-F]{64}$') { return }
    $name = 'PCMRP Companion updates '+$Employee
    $task = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
    # The previous check may still be finishing its final status write.
    for ($attempt=0; $task -and $task.State -eq 'Running' -and $attempt -lt 6; $attempt++) {
        Start-Sleep -Milliseconds 400
        $task = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
    }
    if (!$task -or $task.State -ne 'Ready' -or !$task.Settings.Enabled -or
        [int]$task.Settings.MultipleInstances -ne 2 -or $task.Actions.Count -ne 1 -or
        [int]$task.Principal.RunLevel -ne 0 -or [int]$task.Principal.LogonType -ne 3) { return }
    $owner = $task.Principal.UserId
    if ($owner -notlike 'S-1-*') { $owner = ([Security.Principal.NTAccount]$owner).Translate([Security.Principal.SecurityIdentifier]).Value }
    $action = $task.Actions[0]
    $worker = Join-Path ([IO.Path]::GetDirectoryName($Exe)) 'CompanionUpdate.ps1'
    $expected = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$worker+'" -Mode Check'
    if ($owner -ne $Employee -or $action.Arguments -cne $expected -or
        [IO.Path]::GetDirectoryName($action.Execute) -ine $Cache -or
        [IO.Path]::GetFileName($action.Execute) -cne ('TaskHost-'+$HostHash+'.exe')) { return }
    $registered = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion' -ErrorAction SilentlyContinue
    if (!$registered -or (Join-Path $registered.InstallLocation.Trim('"') 'PCMRP-Companion.exe') -ine $Exe) { return }
    # Both expected hashes came from the closing signed application's build.
    try {
        if ((Get-FileHash -LiteralPath $action.Execute -Algorithm SHA256 -ErrorAction Stop).Hash -cne $HostHash -or
            (Get-FileHash -LiteralPath $worker -Algorithm SHA256 -ErrorAction Stop).Hash -cne $WorkerHash) { return }
    } catch { return }
    # Probe only. The normal updater must still acquire its own exclusive lock
    # after verifying the current signed channel, even if another window reopens.
    try { $guard = [IO.File]::Open((Join-Path $Cache 'activity.lock'),'Open','ReadWrite','None') }
    catch [IO.IOException] { return }
    try {
        if ([IO.File]::ReadAllText((Join-Path $Cache 'installation.id')) -cne $Installation) { return }
    } finally { $guard.Dispose() }
    Start-ScheduledTask -InputObject $task
}

$closing = $null
try {
    try { $closing = [Diagnostics.Process]::GetProcessById([int]$env:PCMRP_EXIT_PID) }
    catch [ArgumentException] { $closing = $null }
    if ($closing -and !$closing.WaitForExit(20000)) { exit 0 }
} finally { if ($closing) { $closing.Dispose() } }

Import-Module "$PSHOME\Modules\ScheduledTasks\ScheduledTasks.psd1"
$cache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\Updates'
$employee = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
Request-CompanionTask $cache $env:PCMRP_EXIT_EXE $env:PCMRP_EXIT_INSTALLATION $employee $env:PCMRP_EXIT_HOST_HASH $env:PCMRP_EXIT_WORKER_HASH
