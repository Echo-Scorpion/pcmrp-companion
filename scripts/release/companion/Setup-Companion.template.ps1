#requires -Version 5.1
# NSIS supplies a private directory of embedded files. The password prompt belongs to Windows.
$ErrorActionPreference = 'Stop'
foreach ($module in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security')) {
    Import-Module "$PSHOME\Modules\$module\$module.psd1" -ErrorAction Stop
}
# @include-ReleaseManifest
# @include-ReleaseAuthenticode
# @include-SetupWindowsSignIn

function Invoke-SetupProgram([string]$Path, [string]$Arguments, [Diagnostics.ProcessWindowStyle]$WindowStyle) {
    $start = [Diagnostics.ProcessStartInfo]::new($Path, $Arguments)
    $start.UseShellExecute = $true
    $start.WindowStyle = $WindowStyle
    $start.WorkingDirectory = [Environment]::GetFolderPath('LocalApplicationData')
    $process = [Diagnostics.Process]::Start($start)
    try {
        # NSIS waits for its own prerequisites. Their long-lived descendants
        # can outlive installation, so wait for the process with the actual exit code.
        $process.WaitForExit()
        return $process.ExitCode
    } finally { $process.Dispose() }
}

function Test-SetupUpdateRegistration([string]$Directory, [string]$TaskName, [string]$Marker) {
    if (-not [IO.File]::Exists($Marker) -or [IO.File]::ReadAllText($Marker) -cnotmatch '^[0-9a-f]{32}$') { return $false }
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task -or -not $task.Settings.Enabled -or $task.Actions.Count -ne 1 -or $task.Triggers.Count -ne 2) { return $false }
    $logon = @($task.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' })
    $timer = @($task.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and $_.Repetition.Interval -eq 'PT15M' })
    if ($logon.Count -ne 1 -or $timer.Count -ne 1) { return $false }
    $engine = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $updater = Join-Path $Directory 'CompanionUpdate.ps1'
    $arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$updater+'" -Mode Check'
    $packagedHost = Join-Path $Directory 'CompanionTask.b64'
    if ([IO.File]::Exists($packagedHost)) {
        $digest = Get-CompanionTaskHostDigest $updater
        $engine = Join-Path (Split-Path -Parent $Marker) ('TaskHost-'+$digest+'.exe')
        if (![IO.File]::Exists($engine) -or (Get-FileHash -LiteralPath $engine).Hash -cne $digest) { return $false }
    }
    return $task.Actions[0].Execute -ieq $engine -and $task.Actions[0].Arguments -ceq $arguments
}

function Start-WorkstationSetup {
    $publisher = '__PUBLISHER__'
    $kit = $PSScriptRoot
    $release = Read-CompanionSignedRelease ([IO.File]::ReadAllText((Join-Path $kit 'signed-release.json'))) $publisher 'stable'
    $approval = Read-CompanionSignedPayload ([IO.File]::ReadAllText((Join-Path $kit 'signed-enrollment.json'))) $publisher
    if ($approval.schema -cne 'pcmrp-companion-workstation-enrollment-1') { throw 'Invalid signed workstation enrollment.' }
    $packagePath = Join-Path $kit 'package.json'
    Assert-CompanionReleaseFile $packagePath $approval.connectionSha256
    $connection = Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json
    $server = [ipaddress]$connection.serverAddress
    if ($connection.schema -cne 'companion-desktop-1' -or $connection.synthetic -ne $false -or
        $connection.executable.file -cne 'PCMRP-Companion.exe' -or $connection.executable.sha256 -cne $release.executableSha256 -or
        $connection.certificate.file -cne 'server.cer' -or $server.IPAddressToString -cne $connection.serverAddress -or
        $server.AddressFamily -ne 'InterNetwork') { throw 'The connection and desktop release do not match.' }
    Assert-CompanionReleaseFile (Join-Path $kit 'server.cer') $connection.certificate.sha256

    $account = $env:PCMRP_SETUP_ALTERNATE_ACCOUNT
    if ($account) {
        if ($account -notmatch '\\') { $account = $connection.vmAccount.Split('\')[0]+'\'+$account }
        $parts = $account.Split('\')
        if ($parts.Count -ne 2 -or $account.Length -gt 256 -or $account.EndsWith('$') -or $account -match '[\p{C}/:@*?"<>|;]') {
            throw 'Enter your Windows username or SERVER\username.'
        }
        foreach ($part in $parts) {
            if (!$part -or $part -in @('.','..') -or $part -cne $part.Trim()) { throw 'Enter your Windows username or SERVER\username.' }
        }
    }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Open Setup.exe normally under the employee Windows account. It installs without administrator privileges.'
    }
    $cache = [IO.Directory]::CreateDirectory((Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\Updates')).FullName
    $marker = Join-Path $cache 'installation.id'
    $taskName = 'PCMRP Companion updates '+$identity.User.Value
    # The scheduled updater uses this same lock. The fresh installer takes its own activity lock
    # during Register, while the upgrade's RegisterUpdate expects its caller to hold activity.lock.
    try { $guard = [IO.File]::Open((Join-Path $cache 'check.lock'),'OpenOrCreate','ReadWrite','None') }
    catch [IO.IOException] { throw 'Another Companion setup or update is running. Try Setup.exe again when it finishes.' }
    try {
        $registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion'
        $prior = Get-ItemProperty -LiteralPath $registration -ErrorAction SilentlyContinue
        $activity = $null
        try {
            if ($prior) {
                $previous = [version]$prior.DisplayVersion
                if ($previous -gt [version]$release.version) { throw 'A newer Companion is already installed. Open it from Start or use the latest Setup.exe.' }
                $existing = Join-Path $prior.InstallLocation.Trim('"') 'PCMRP-Companion.exe'
                if (@(Get-Process -Name 'PCMRP-Companion' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $existing }).Count) {
                    throw 'Close Companion and run Setup.exe again. Your open work has been left in place.'
                }
                try { $activity = [IO.File]::Open((Join-Path $cache 'activity.lock'),'OpenOrCreate','ReadWrite','None') }
                catch [IO.IOException] { throw 'Close Companion and wait for its update to finish, then run Setup.exe again.' }
            }
            $install = -not $prior -or $previous -lt [version]$release.version
            if (-not $install) {
                # The inner installer writes DisplayVersion before its automatic-update
                # hook. A matching version alone cannot establish that it finished.
                $directory = $prior.InstallLocation.Trim('"')
                try {
                    Assert-CompanionReleaseFile $existing $release.executableSha256
                    $entry = Join-Path $directory 'workstation\Open-Companion.ps1'
                    Assert-CompanionAuthenticode $entry $publisher
                    $check = (& $entry -KitDirectory $kit -Mode CheckOnly | Out-String) | ConvertFrom-Json
                    Assert-CompanionAuthenticode (Join-Path $directory 'CompanionUpdate.ps1') $publisher
                    $install = -not $check.packageVerified -or -not (Test-SetupUpdateRegistration $directory $taskName $marker)
                } catch { $install = $true }
            }
            if ($install) {
                $installer = Join-Path $kit 'DesktopInstaller.exe'
                $image = [IO.File]::Open($installer,'Open','Read','Read')
                try {
                    Assert-CompanionReleaseFile $installer $release.installerSha256 $release.installerBytes
                    Assert-CompanionAuthenticode $installer $publisher
                    $flags = if ($prior) { '/S /UPDATE' } else { '/S' }
                    $exitCode = Invoke-SetupProgram $installer $flags Hidden
                    if ($exitCode -ne 0) { throw "Companion installation returned $exitCode. Run Setup.exe again to finish." }
                } finally { $image.Dispose() }
            }
            $current = Get-ItemProperty -LiteralPath $registration
            if ($current.DisplayVersion -cne $release.version) { throw 'Windows did not register the expected Companion version.' }
            $directory = $current.InstallLocation.Trim('"')
            $executable = Join-Path $directory 'PCMRP-Companion.exe'
            Assert-CompanionReleaseFile $executable $release.executableSha256
            if (-not (Test-SetupUpdateRegistration $directory $taskName $marker)) { throw 'Windows did not finish registering automatic Companion updates.' }
            $menuLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'PCMRP Companion.lnk'
            $shell = New-Object -ComObject WScript.Shell
            $link = $shell.CreateShortcut($menuLink)
            if (-not [IO.File]::Exists($menuLink)) {
                # The native /UPDATE flag preserves existing shortcuts and skips missing ones.
                $link.TargetPath = $executable
                $link.WorkingDirectory = $directory
                $link.Save()
            }
            if ($shell.CreateShortcut($menuLink).TargetPath -ine $executable) { throw 'The PCMRP Companion Start menu shortcut points to a different program.' }
            $entry = Join-Path $directory 'workstation\Open-Companion.ps1'
            $entryGuard = [IO.File]::Open($entry,'Open','Read','Read')
            try {
                Assert-CompanionAuthenticode $entry $publisher
                $check = (& $entry -KitDirectory $kit -Mode CheckOnly | Out-String) | ConvertFrom-Json
                if (!$check.packageVerified) { throw 'The installed Companion could not verify the company connection.' }
                if ($account) {
                    Save-SetupWindowsSignIn -Server $server.IPAddressToString -Account $account
                }
                if ($activity) { $activity.Dispose(); $activity=$null }
                # The GUI outlives this installer. Its current directory must survive NSIS temp cleanup.
                [Environment]::CurrentDirectory = $directory
                Set-Location -LiteralPath $directory
                $result = (& $entry -KitDirectory $kit -Mode Worker | Out-String) | ConvertFrom-Json
                if (!$result.enrollmentVerified -or $result.processId -le 0) { throw 'Companion did not finish enrollment and launch.' }
            } finally { $entryGuard.Dispose() }
        } finally { if ($activity) { $activity.Dispose() } }
    } finally { $guard.Dispose() }
}

try { Start-WorkstationSetup }
catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
exit 0
