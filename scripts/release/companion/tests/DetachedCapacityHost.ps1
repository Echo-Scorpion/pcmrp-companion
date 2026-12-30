# Read-only admission for machine-wide IIS fixtures. Check the fixed Companion
# registrations in the native OS. An unreadable subsystem cannot establish
# that this Windows installation is detached.
function Test-DetachedNativeAdministrator {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or
        ([Environment]::Is64BitOperatingSystem -and ![Environment]::Is64BitProcess)) {
        return $false
    }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        $principal = [Security.Principal.WindowsPrincipal]::new($identity)
        return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } finally { $identity.Dispose() }
}

function Test-DetachedCompanionRoot {
    $common = [Environment]::GetFolderPath('CommonApplicationData')
    if ([string]::IsNullOrWhiteSpace($common)) { throw 'Windows application data location is unavailable.' }
    # Enumerate names, including incomplete installs and reparse points. Do
    # not enter or read either directory.
    foreach ($name in Get-ChildItem -LiteralPath $common -Filter 'PCMRP*' -Force -Name -ErrorAction Stop) {
        if ($name -in @('PCMRPCompanionService','PCMRPSourceReader')) { return $true }
    }
    return $false
}

function Test-DetachedCompanionService {
    $services = 'Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services'
    $names = @(Get-ChildItem -LiteralPath $services -Name -ErrorAction Stop)
    if (!$names.Count) { throw 'Windows service registrations are unavailable.' }
    return ('PCMRPCompanion' -in $names -or 'PCMRPCompanionDatabase' -in $names)
}

function Test-DetachedCompanionTask {
    $scheduler = New-Object -ComObject Schedule.Service -ErrorAction Stop
    $scheduler.Connect()
    $tasks = $scheduler.GetFolder('\').GetTasks(1) # Include disabled and hidden SYSTEM tasks.
    if ($null -eq $tasks) { throw 'Windows task registrations are unavailable.' }
    foreach ($task in $tasks) {
        if ($task.Name -like 'PCMRP-Companion-Source-*' -or $task.Name -like 'PCMRP-Source-Reader-*') { return $true }
    }
    return $false
}

function Test-DetachedCompanionIis {
    $manager = New-PilotIisManager
    try {
        $name = 'PCMRP-Companion'
        if ($manager.Sites[$name] -or $manager.ApplicationPools[$name]) { return $true }
        foreach ($location in $manager.GetApplicationHostConfiguration().GetLocationPaths()) {
            if ($location -ieq $name -or $location -like ($name+'/*')) { return $true }
        }
        return $false
    } finally { $manager.Dispose() }
}

function Get-DetachedCapacityHostDecision {
    $ErrorActionPreference = 'Stop'
    try {
        if (!(Test-DetachedNativeAdministrator)) { $reason = 'native-windows-administrator-required' }
        elseif (Test-DetachedCompanionRoot) { $reason = 'companion-installation' }
        elseif (Test-DetachedCompanionService) { $reason = 'companion-service' }
        elseif (Test-DetachedCompanionTask) { $reason = 'companion-source-task' }
        elseif (Test-DetachedCompanionIis) { $reason = 'companion-iis' }
        else { return @{status='standalone';reason='standalone-host'} }
    } catch { $reason = 'host-inspection-unavailable' }
    return @{status='deferred';reason=$reason}
}
