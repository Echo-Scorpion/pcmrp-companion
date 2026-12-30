# Exercise the actual Windows GUI host, including its child process and exit code.
[CmdletBinding()]
param([switch]$ThroughTaskScheduler)
$ErrorActionPreference = 'Stop'
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('Companion scheduled check '+[guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($fixture)
$hostExe = Join-Path $fixture 'CompanionTask.exe'
$result = Join-Path $fixture 'result.json'
$worker = @'
param([string]$Mode, [switch]$Refresh, [string]$SetupConfigurationPath)
Add-Type -Name ConsoleProbe -Namespace Fixture -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();'
@{attached=([Fixture.ConsoleProbe]::GetConsoleWindow() -ne [IntPtr]::Zero);mode=$Mode;refresh=$Refresh.IsPresent;config=$SetupConfigurationPath} |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json')
exit 37
'@
try {
    $source = Join-Path (Split-Path -Parent $PSScriptRoot) 'CompanionTask.cs'
    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ "/out:$hostExe" $source
    if ($LASTEXITCODE) { throw 'Test host compilation failed.' }
    $config = Join-Path $fixture 'fixture settings.json'
    [IO.File]::WriteAllText($config,'{}')
    $standard = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File '
    foreach ($test in @(
        @{file='CompanionUpdate.ps1';prefix=$standard;tail=' -Mode Check'},
        @{file='Sync-CompanionStableSetup.ps1';prefix=$standard;tail=(' -SetupConfigurationPath "'+$config+'"')},
        @{file='refresh.ps1';prefix='-NoProfile -NonInteractive -WindowStyle Hidden -File ';tail=' -Refresh'}
    )) {
        $script = Join-Path $fixture $test.file
        [IO.File]::WriteAllText($script,$worker)
        if ([IO.File]::Exists($result)) { [IO.File]::Delete($result) }
        $arguments = $test.prefix+'"'+$script+'"'+$test.tail
        if ($ThroughTaskScheduler) {
            $name = 'Companion windowless test '+[guid]::NewGuid().ToString('N')
            $action = New-ScheduledTaskAction -Execute $hostExe -Argument $arguments
            $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
            $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
            $null = Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings
            try {
                Start-ScheduledTask -TaskName $name
                $until = [DateTime]::UtcNow.AddSeconds(60)
                do {
                    Start-Sleep -Milliseconds 200
                    $info = Get-ScheduledTaskInfo -TaskName $name
                } while ($info.LastTaskResult -ne 37 -and [DateTime]::UtcNow -lt $until)
                if ($info.LastTaskResult -ne 37) { throw ('The scheduled worker returned '+$info.LastTaskResult) }
            } finally {
                if ((Get-ScheduledTask -TaskName $name).State -eq 'Running') {
                    Stop-ScheduledTask -TaskName $name
                }
                Unregister-ScheduledTask -TaskName $name -Confirm:$false
            }
        } else {
            $start = [Diagnostics.ProcessStartInfo]::new($hostExe,$arguments)
            $start.UseShellExecute = $false
            $process = [Diagnostics.Process]::Start($start)
            try {
                if (!$process.WaitForExit(60000) -or $process.ExitCode -ne 37) { throw ('Worker exit status was not preserved for '+$test.file) }
            } finally { $process.Dispose() }
        }
        $actual = Get-Content -Raw -LiteralPath $result | ConvertFrom-Json
        if ($actual.attached -ne $false -or
            ($test.file -eq 'CompanionUpdate.ps1' -and $actual.mode -cne 'Check') -or
            ($test.file -eq 'Sync-CompanionStableSetup.ps1' -and $actual.config -cne $config) -or
            ($test.file -eq 'refresh.ps1' -and !$actual.refresh)) { throw ('Unexpected console or worker arguments for '+$test.file) }
    }
    'All three Companion scheduled workers ran without a console and returned their real exit status.'
} finally {
    # A timed-out task can be withdrawn before Windows releases its fixture image.
    Get-Process -Name 'CompanionTask' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $hostExe } | ForEach-Object {
        if (!$_.HasExited) { $_.Kill(); $_.WaitForExit() }
    }
    # Delete only files created in this uniquely named fixture directory.
    foreach ($file in 'result.json','CompanionUpdate.ps1','Sync-CompanionStableSetup.ps1','refresh.ps1','fixture settings.json','CompanionTask.exe') {
        [IO.File]::Delete((Join-Path $fixture $file))
    }
    [IO.Directory]::Delete($fixture)
}
