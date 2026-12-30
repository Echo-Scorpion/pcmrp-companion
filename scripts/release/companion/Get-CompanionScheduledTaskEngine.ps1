function Get-CompanionScheduledTaskEngine {
    $fallback = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $task = Get-ScheduledTask -TaskName ('PCMRP Companion updates '+$sid) -TaskPath '\' -ErrorAction SilentlyContinue
    if (!$task -or $task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ieq $fallback) {
        # Older desktops predate the windowless host. The newer installer
        # automatically migrates both optional release-laptop jobs.
        return $fallback
    }
    $hostPath = $task.Actions[0].Execute
    $cache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\Updates'
    if ([IO.Path]::GetDirectoryName($hostPath) -ine $cache -or [IO.Path]::GetFileName($hostPath) -cnotmatch '^TaskHost-([0-9A-F]{64})\.exe$') {
        throw 'The registered Companion scheduled-task program is unexpected.'
    }
    $digest = $Matches[1]
    if ((Get-FileHash -LiteralPath $hostPath).Hash -cne $digest) { throw 'The registered Companion scheduled-task program has changed.' }
    return $hostPath
}
