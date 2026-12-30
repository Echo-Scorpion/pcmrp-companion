#requires -Version 5.1
[CmdletBinding()]
param([ValidateSet('Register', 'RegisterUpdate', 'Remove', 'Check')][string]$Mode = 'Check')
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -eq 'Desktop') {
    foreach ($module in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security','ScheduledTasks')) {
        Import-Module "$PSHOME\Modules\$module\$module.psd1" -ErrorAction Stop
    }
}
# The release build embeds these values and the shared verifier into this installer resource.
$publisher = '__PUBLISHER_SHA256__'
$feedBase = '__COMPANION_FEED__'
$feedCertificate = '__FEED_CERTIFICATE_SHA256__'
# @include-manifest
# @include-feed-tls
# @include-authenticode

function Get-CompanionUpdateChannel {
    try {
        $preference = Get-ItemProperty -LiteralPath 'HKCU:\Software\PCMRPCompanion\Updates' -ErrorAction Stop
    } catch [Management.Automation.ItemNotFoundException] { return 'stable' }
    if ($null -eq $preference.Channel) { return 'stable' }
    if ($preference.Channel -isnot [string] -or $preference.Channel -cnotin @('candidate','stable')) {
        throw 'Unrecognized Companion update channel.'
    }
    return $preference.Channel
}

function Test-CompanionUpdateSelection([string]$Generation) {
    return ([IO.File]::Exists($generationFile) -and [IO.File]::ReadAllText($generationFile) -ceq $Generation -and
        (Get-CompanionUpdateChannel) -ceq $channel)
}

function Set-CompanionUpdateStatus([string]$State, [string]$Version, [string]$Generation) {
    if (!(Test-CompanionUpdateSelection $Generation)) { return }
    $record = [ordered]@{
        installationId=$Generation; channel=$channel
        state=$State; version=$Version; observedUtc=[DateTime]::UtcNow.ToString('o')
    }
    $temporary = Join-Path $cache (([guid]::NewGuid().ToString('N'))+'.json')
    [IO.File]::WriteAllText($temporary, ($record | ConvertTo-Json -Compress))
    $target = Join-Path $cache 'status.json'
    if ([IO.File]::Exists($target)) { [IO.File]::Replace($temporary, $target, [Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($temporary, $target) }
}

function Open-CompanionExclusiveFile([string]$Path) {
    try { return [IO.File]::Open($Path, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] {
        if (($_.Exception.GetBaseException().HResult -band 65535) -notin @(32,33)) { throw }
        return $null
    }
}

function Update-CompanionSignInShortcut {
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $path = Join-Path $desktop 'Companion QA - Windows sign-in.lnk'
    if (-not [IO.File]::Exists($path)) { return }
    $wrapper = Join-Path $desktop 'PCMRP Companion 0.1.1 Internal Installer\Open-Companion.ps1'
    $oldArguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+$wrapper+'" -Mode Worker'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($path)
    if ($shortcut.TargetPath -ine $engine -or $shortcut.Arguments -cne $oldArguments) { return }
    $shortcut.TargetPath = Join-Path $PSScriptRoot 'PCMRP-Companion.exe'
    $shortcut.Arguments = ''
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.Description = 'Open the installed Companion using the existing Windows sign-in.'
    $shortcut.Save()
}

function Get-CompanionCheckArguments([string]$Worker) {
    return '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$Worker+'" -Mode Check'
}

function Test-CompanionUpdateTask($Task) {
    if (-not $Task) { return $false }
    $account = $Task.Principal.UserId
    if ($account -notlike 'S-1-*') { $account = ([Security.Principal.NTAccount]$account).Translate([Security.Principal.SecurityIdentifier]).Value }
    # Windows can return the enrolled account as a short name, domain name or SID.
    if (-not $Task.Settings.Enabled -or [int]$Task.Principal.RunLevel -ne 0 -or
        [int]$Task.Principal.LogonType -ne 3 -or $account -ne $identity.User.Value -or
        $Task.Actions.Count -ne 1 -or $Task.Actions[0].Execute -ine $taskHost -or $Task.Actions[0].Arguments -cne $arguments -or
        [int]$Task.Settings.MultipleInstances -ne 2 -or -not $Task.Settings.StartWhenAvailable -or
        $Task.Settings.DisallowStartIfOnBatteries -or $Task.Settings.StopIfGoingOnBatteries -or $Task.Triggers.Count -ne 2) { return $false }
    $logon = @($Task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and $_.Enabled -and $_.UserId -in @($identity.Name,$identity.User.Value) })
    $timer = @($Task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and $_.Enabled -and $_.Repetition.Interval -eq 'PT15M' -and -not $_.Repetition.Duration -and -not $_.EndBoundary })
    return $logon.Count -eq 1 -and $timer.Count -eq 1
}

function Test-OwnedTaskEngine([string]$Path) {
    if ($Path -ieq $engine) { return $true }
    return ([IO.Path]::GetDirectoryName($Path) -ieq $cache -and [IO.Path]::GetFileName($Path) -cmatch '^TaskHost-[0-9A-F]{64}\.exe$')
}

function Update-CompanionLaptopTaskHosts {
    foreach ($kind in @('supplier trial','stable workstation delivery')) {
        $name = 'PCMRP Companion '+$kind+' '+$identity.User.Value
        $task = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
        if (!$task -or $task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ieq $taskHost -or !(Test-OwnedTaskEngine $task.Actions[0].Execute)) { continue }
        if ([int]$task.Principal.RunLevel -ne 0 -or [int]$task.Principal.LogonType -ne 3) { continue }
        $account = $task.Principal.UserId
        if ($account -notlike 'S-1-*') { $account = ([Security.Principal.NTAccount]$account).Translate([Security.Principal.SecurityIdentifier]).Value }
        if ($account -ne $identity.User.Value) { continue }
        $existing = $task.Actions[0].Arguments
        if ($kind -eq 'supplier trial') {
            $runner = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\PurchasingTrial\refresh.ps1'
            if ($existing -cne ('-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$runner+'" -Refresh')) { continue }
        } else {
            if ($existing -cnotmatch '^-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "([^"]+)" -SetupConfigurationPath "([^"]+)"$') { continue }
            $runner = $Matches[1]
            $settings = $Matches[2]
            $prefix = (Split-Path -Parent $settings)+'\tools\'
            if (!$runner.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -or
                $runner.Substring($prefix.Length) -cnotmatch '^[0-9A-F]{64}\\scripts\\release\\companion\\Sync-CompanionStableSetup\.ps1$') { continue }
        }
        $action = New-ScheduledTaskAction -Execute $taskHost -Argument $existing
        $null = Set-ScheduledTask -TaskName $name -TaskPath '\' -Action $action
    }
}

function Invoke-CompanionUpdate {
    $generation = [IO.File]::ReadAllText($generationFile)
    if ($generation -cnotmatch '^[a-f0-9]{32}$') { return }
    $release = $null
    $manifestTemp = Join-Path $cache (([guid]::NewGuid().ToString('N'))+'.json')
    $download = $null
    try {
        $uri = [uri]($feedBase.TrimEnd('/')+'/'+$channel+'/')
        if (-not $uri.IsAbsoluteUri -or $uri.Scheme -cne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) { throw 'A trusted HTTPS release channel is required.' }
        if (-not (Receive-CompanionFile ([uri]::new($uri,'current.json')) $manifestTemp 65536 -AllowUnpublished)) {
            Set-CompanionUpdateStatus 'No published release' '' $generation
            return
        }
        $release = Read-CompanionSignedRelease ([IO.File]::ReadAllText($manifestTemp)) $publisher $channel
        $installed = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion'
        if ([IO.Path]::GetFullPath($installed.InstallLocation.Trim('"')) -ine $PSScriptRoot) { throw 'Unexpected Companion installation location.' }
        $exe = Join-Path $PSScriptRoot 'PCMRP-Companion.exe'
        $here = [version]$installed.DisplayVersion
        $next = [version]$release.version
        $intent = Join-Path $cache 'installing.sha256'
        $resuming = [IO.File]::Exists($intent) -and ([IO.File]::ReadAllText($intent) -ceq $release.installerSha256)
        if ($next -lt $here) { Set-CompanionUpdateStatus 'Newer version already installed' $installed.DisplayVersion $generation; return }
        if ($next -eq $here -and -not $resuming) {
            Assert-CompanionReleaseFile $exe $release.executableSha256
            Set-CompanionUpdateStatus 'Current' $release.version $generation
            return
        }
        $target = Join-Path $cache ($release.installerSha256+'.exe')
        if ([IO.File]::Exists($target)) {
            try { Assert-CompanionReleaseFile $target $release.installerSha256 $release.installerBytes }
            catch { [IO.File]::Delete($target) }
        }
        if (-not [IO.File]::Exists($target)) {
            $download = Join-Path $cache (([guid]::NewGuid().ToString('N'))+'.part')
            $null = Receive-CompanionFile ([uri]::new($uri,(Get-CompanionInstallerName $release.version))) $download $release.installerBytes
            Assert-CompanionReleaseFile $download $release.installerSha256 $release.installerBytes
            [IO.File]::Move($download,$target)
        }
        # Keep the verified image open without write/delete sharing through installation.
        $image = [IO.File]::Open($target, 'Open', 'Read', 'Read')
        try {
            Assert-CompanionReleaseFile $target $release.installerSha256 $release.installerBytes
            Assert-CompanionAuthenticode $target $publisher
            $activity = Open-CompanionExclusiveFile (Join-Path $cache 'activity.lock')
            if (-not $activity) { Set-CompanionUpdateStatus 'Downloaded; waiting for Companion to close' $release.version $generation; return }
            try {
                if ([IO.File]::ReadAllText($generationFile) -cne $generation) { return }
                $enrolled = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion' -ErrorAction SilentlyContinue
                if (-not $enrolled -or $enrolled.DisplayVersion -cne $installed.DisplayVersion -or $enrolled.InstallLocation -cne $installed.InstallLocation) { return }
                if (@(Get-Process -Name 'PCMRP-Companion' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $exe }).Count) {
                    Set-CompanionUpdateStatus 'Downloaded; waiting for Companion to close' $release.version $generation
                    return
                }
                # A long download may have crossed an enrollment or channel change.
                if (!(Test-CompanionUpdateSelection $generation)) { return }
                [IO.File]::WriteAllText($intent, $release.installerSha256)
                $installer = Start-Process -FilePath $target -ArgumentList '/S','/UPDATE' -WindowStyle Hidden -Wait -PassThru
                if ($installer.ExitCode -ne 0) { throw ('Companion installer returned '+$installer.ExitCode) }
                $actual = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion').DisplayVersion
                if ($actual -cne $release.version) { throw 'Installer did not register the signed version.' }
                Assert-CompanionReleaseFile $exe $release.executableSha256
                Set-CompanionUpdateStatus 'Installed' $release.version $generation
                [IO.File]::Delete($intent)
            } finally { $activity.Dispose() }
        } finally { $image.Dispose() }
        if ($null -ne $installer -and $installer.ExitCode -eq 0) {
            [IO.File]::Delete($target)
        }
    } catch {
        # Keep exception text out of the workstation's display record.
        Set-CompanionUpdateStatus 'Update check failed' '' $generation
        throw
    } finally {
        [IO.File]::Delete($manifestTemp)
        if ($download) { [IO.File]::Delete($download) }
    }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$cache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\Updates'
$null = [IO.Directory]::CreateDirectory($cache)
$generationFile = Join-Path $cache 'installation.id'
$taskName = 'PCMRP Companion updates '+$identity.User.Value
$engine = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskHostHash = '__TASK_HOST_SHA256__'
$taskHost = Join-Path $cache ('TaskHost-'+$taskHostHash+'.exe')
$arguments = Get-CompanionCheckArguments $PSCommandPath
if ($Mode -in @('Register','RegisterUpdate','Remove')) {
    # An automatic /UPDATE already holds activity.lock throughout setup.
    # A manual uninstall can withdraw an in-flight download before it starts setup.
    $admission = $null
    if ($Mode -ne 'RegisterUpdate') {
        $admission = Open-CompanionExclusiveFile (Join-Path $cache 'activity.lock')
        if (-not $admission) { throw 'Close Companion or wait for the current update before changing this installation.' }
    }
    try {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        if ($task) {
            if ($task.Actions.Count -ne 1 -or !(Test-OwnedTaskEngine $task.Actions[0].Execute) -or $task.Actions[0].Arguments -cne $arguments) {
                throw 'An existing update task has a different action.'
            }
        }
        if ($Mode -eq 'Remove') {
            [IO.File]::WriteAllText($generationFile, 'removed')
            if ($task) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
            return
        }
        if ($Mode -eq 'Register' -or -not [IO.File]::Exists($generationFile)) {
            [IO.File]::WriteAllText($generationFile, [guid]::NewGuid().ToString('N'))
        }
        if ([IO.File]::ReadAllText($generationFile) -ceq 'removed') { throw 'Windows update enrollment was withdrawn.' }
        # The scheduler waits on this copy. NSIS can replace every installed
        # program file even while that same check is applying a new version.
        if (![IO.File]::Exists($taskHost)) {
            $temporary = Join-Path $cache ([guid]::NewGuid().ToString('N')+'.exe')
            try {
                $encoded = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'CompanionTask.b64'))
                [IO.File]::WriteAllBytes($temporary,[Convert]::FromBase64String($encoded))
                Assert-CompanionReleaseFile $temporary $taskHostHash
                Assert-CompanionAuthenticode $temporary $publisher
                [IO.File]::Move($temporary,$taskHost)
            } finally { [IO.File]::Delete($temporary) }
        }
        Assert-CompanionReleaseFile $taskHost $taskHostHash
        Update-CompanionLaptopTaskHosts
        Update-CompanionSignInShortcut
        if (Test-CompanionUpdateTask $task) { return }
        $action = New-ScheduledTaskAction -Execute $taskHost -Argument $arguments
        $logon = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
        $periodic = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
        $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 45)
        $null = Register-ScheduledTask -TaskName $taskName -Force -Action $action -Trigger @($logon,$periodic) -Principal $principal -Settings $settings -Description 'Checks the signed company Companion release channel and updates this profile while Companion is closed.'
        if (-not (Test-CompanionUpdateTask (Get-ScheduledTask -TaskName $taskName))) { throw 'Windows update task readback differs.' }
    } finally { if ($admission) { $admission.Dispose() } }
    return
}
$check = Open-CompanionExclusiveFile (Join-Path $cache 'check.lock')
if ($check) {
    try {
        $channel = Get-CompanionUpdateChannel
        Invoke-CompanionUpdate
    } finally { $check.Dispose() }
}
