#requires -Version 5.1
<#
.SYNOPSIS
Tests existing firewall rules for up to five minutes, then restores all profiles off.
.DESCRIPTION
Run locally as Administrator on the intended VM. This is a temporary trial only.
A verified SYSTEM task restores the observed all-disabled state independently of RDP.
No rules, services, databases, network categories or SSH configuration are changed.
#>
[CmdletBinding()]
param(
    [ValidateSet('Trial','Status','Restore','Watch')][string]$Mode = 'Status',
    [ipaddress]$ExpectedAddress,
    [string]$DatabaseRuleName,
    [string]$DatabaseRemoteScope
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$trialRoot = Join-Path $env:ProgramData 'PCMRPFirewallTrial'
$statePath = Join-Path $trialRoot 'trial.json'
$workerPath = Join-Path $trialRoot 'worker.ps1'
$readyPath = Join-Path $trialRoot 'ready.json'
$restoredPath = Join-Path $trialRoot 'restored.json'
$cancelPath = Join-Path $trialRoot 'restore.requested'
$lockPath = Join-Path $trialRoot 'activation.lock'
$profileNames = @('Domain','Private','Public')
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not [Environment]::Is64BitProcess -or -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run in 64-bit Windows PowerShell as Administrator inside the VM.'
}
$machineGuid = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid

function Read-ProfileState([string]$Store = 'ActiveStore') {
    $profiles = @(Get-NetFirewallProfile -PolicyStore $Store -ErrorAction Stop)
    if ($profiles.Count -ne 3 -or @($profileNames | Where-Object { $_ -notin $profiles.Name }).Count) {
        throw 'Could not establish all three firewall profile states.'
    }
    return $profiles
}

function Restore-Profiles {
    # Continue with other profiles even if one command fails; the task retries on failure.
    $failures = [Collections.Generic.List[string]]::new()
    foreach ($name in $profileNames) {
        try { Set-NetFirewallProfile -PolicyStore PersistentStore -Profile $name -Enabled False -ErrorAction Stop }
        catch { $failures.Add($name + ': ' + $_.Exception.Message) }
    }
    foreach ($store in @('PersistentStore','ActiveStore')) {
        try {
            if (@(Read-ProfileState $store | Where-Object Enabled -ne 'False').Count) {
                $failures.Add($store + ' does not show all three profiles disabled')
            }
        } catch { $failures.Add($_.Exception.Message) }
    }
    if ($failures.Count) { throw ($failures -join '; ') }
}

function Assert-AllowRule([string]$Name, [int]$Port, [string]$Protocol,
    [string]$Program, [string]$Service, [string]$RemoteScope) {
    $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name $Name -ErrorAction Stop
    $portFilter = $rule | Get-NetFirewallPortFilter -ErrorAction Stop
    $address = $rule | Get-NetFirewallAddressFilter -ErrorAction Stop
    $application = $rule | Get-NetFirewallApplicationFilter -ErrorAction Stop
    $serviceFilter = $rule | Get-NetFirewallServiceFilter -ErrorAction Stop
    $interface = $rule | Get-NetFirewallInterfaceFilter -ErrorAction Stop
    $interfaceType = $rule | Get-NetFirewallInterfaceTypeFilter -ErrorAction Stop
    $security = $rule | Get-NetFirewallSecurityFilter -ErrorAction Stop
    $programPath = [Environment]::ExpandEnvironmentVariables([string]$application.Program)
    if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Inbound' -or $rule.Action -ne 'Allow' -or
        ([string]$rule.Profile -ne 'Any' -and 'Public' -notin ([string]$rule.Profile -split ',\s*')) -or
        [string]$portFilter.Protocol -ne $Protocol -or (@($portFilter.LocalPort) -join ',') -ne [string]$Port -or
        (@($portFilter.RemotePort) -join ',') -ne 'Any' -or (@($address.LocalAddress) -join ',') -ne 'Any' -or
        (@($address.RemoteAddress) -join ',') -ne $RemoteScope -or $programPath -ne $Program -or
        [string]$application.Package -notin @('','Any') -or [string]$serviceFilter.Service -ne $Service -or
        (@($interface.InterfaceAlias) -join ',') -ne 'Any' -or [string]$interfaceType.InterfaceType -ne 'Any' -or
        $security.Authentication -ne 'NotRequired' -or $security.Encryption -ne 'NotRequired' -or
        [string]$security.OverrideBlockRules -ne 'False' -or [string]$security.LocalUser -notin @('','Any') -or
        [string]$security.RemoteUser -notin @('','Any') -or [string]$security.RemoteMachine -notin @('','Any')) {
        throw "The existing access rule '$Name' differs from the reviewed inventory. Nothing was enabled."
    }
}

function Assert-TrialPreconditions {
    if (-not $ExpectedAddress -or $ExpectedAddress.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or
        -not $DatabaseRuleName -or -not $DatabaseRemoteScope) { throw 'Supply the reviewed VM address and database firewall rule/scope.' }
    $addresses = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object IPAddress -eq $ExpectedAddress.IPAddressToString)
    if ($addresses.Count -ne 1) { throw 'The intended VM address is not uniquely assigned here.' }
    $connections = @(Get-NetConnectionProfile -ErrorAction Stop)
    if ($connections.Count -ne 1 -or $connections[0].InterfaceIndex -ne $addresses[0].InterfaceIndex -or
        $connections[0].NetworkCategory -ne 'Public') { throw 'The VM network differs from the reviewed single Public connection.' }
    foreach ($store in @('ActiveStore','PersistentStore')) {
        if (@(Read-ProfileState $store | Where-Object Enabled -ne 'False').Count) { throw 'This trial requires the reviewed all-disabled starting state.' }
    }
    $active = Read-ProfileState
    if (@($active | Where-Object {
        $_.DefaultInboundAction -ne 'Block' -or $_.DefaultOutboundAction -ne 'Allow' -or
        $_.AllowInboundRules -ne 'True' -or $_.AllowLocalFirewallRules -ne 'True'
    }).Count) { throw 'Effective firewall policy differs from the reviewed inventory.' }
    foreach ($name in @('BFE','MpsSvc','Schedule')) {
        if ((Get-Service -Name $name -ErrorAction Stop).Status -ne 'Running') { throw "Required service $name is not running." }
    }
    if (Get-Service -Name sshd -ErrorAction SilentlyContinue) { throw 'SSH is already installed; do not run the firewall-off restoration trial.' }
    # A server-side filtered CIM query throws ObjectNotFound when no rules match.
    # Enumerate successfully first, then filter locally; real read failures still stop.
    if (@(Get-NetFirewallRule -PolicyStore ActiveStore -ErrorAction Stop | Where-Object {
        [string]$_.Enabled -eq 'True' -and [string]$_.Action -eq 'Block'
    }).Count) {
        throw 'Enabled block rules now exist. Inspect them before activation.'
    }
    $rdpPort = Get-ItemPropertyValue -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' -Name PortNumber
    if ($rdpPort -ne 3389) { throw 'The Remote Desktop port changed.' }
    $svchost = Join-Path $env:WINDIR 'System32\svchost.exe'
    Assert-AllowRule 'RemoteDesktop-UserMode-In-TCP' 3389 'TCP' $svchost 'termservice' 'Any'
    Assert-AllowRule 'RemoteDesktop-UserMode-In-UDP' 3389 'UDP' $svchost 'termservice' 'Any'
    Assert-AllowRule 'IIS-WebServerRole-HTTP-In-TCP' 80 'TCP' 'System' 'Any' 'Any'
    Assert-AllowRule 'IIS-WebServerRole-HTTPS-In-TCP' 443 'TCP' 'System' 'Any' 'Any'
    Assert-AllowRule 'FPS-SMB-In-TCP' 445 'TCP' 'System' 'Any' 'LocalSubnet'
    Assert-AllowRule $DatabaseRuleName 5432 'TCP' 'Any' 'Any' $DatabaseRemoteScope
}

function Read-OwnedTrial {
    $directory = Get-Item -LiteralPath $trialRoot -Force -ErrorAction Stop
    if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid trial directory.' }
    $acl = Get-Acl -LiteralPath $trialRoot
    $trusted = @('S-1-5-18','S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted -or
        @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object {
            $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted
        }).Count) { throw 'Trial directory permissions changed.' }
    $record = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($record.owner -ne 'PCMRP-Firewall-Trial-v1' -or $record.machineGuid -ne $machineGuid -or
        $record.taskName -ne ('PCMRP-Firewall-Trial-' + [guid]::Parse($record.token).ToString('N')) -or
        (Get-FileHash -LiteralPath $workerPath).Hash -ne $record.workerSha256) { throw 'Trial ownership or worker changed.' }
    return $record
}

function Write-TrialReceipt([string]$Path, [string]$Result) {
    # A new filename avoids readers observing a partially written receipt.
    $receipt = [ordered]@{token=$state.token; result=$Result; atUtc=[datetime]::UtcNow.ToString('o'); identitySid=$identity.User.Value}
    $temporary = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    $receipt | ConvertTo-Json | Set-Content -LiteralPath $temporary -Encoding UTF8
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}

function Try-TrialLock {
    try { return [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch [IO.IOException] {
        if (($_.Exception.HResult -band 65535) -in @(32,33)) { return $null }
        throw
    }
}

function Try-CompleteRestoration {
    # Restore promptly even if activation is still pending. Do not retire recovery yet.
    Restore-Profiles
    $lease = Try-TrialLock
    if ($null -eq $lease) { return $false }
    try {
        # The cancellation marker prevents any future activation under this same lock.
        Restore-Profiles
        Write-TrialReceipt $restoredPath 'All three firewall profiles restored to disabled'
        return $true
    } finally { $lease.Dispose() }
}

function Complete-Restoration {
    [IO.File]::WriteAllText($cancelPath, 'Restoration requested')
    while (-not (Try-CompleteRestoration)) { Start-Sleep -Seconds 1 }
}

function Assert-RollbackReady {
    $ready = Get-Content -LiteralPath $readyPath -Raw | ConvertFrom-Json
    if ($ready.token -ne $state.token -or $ready.identitySid -ne 'S-1-5-18' -or $ready.result -ne 'SYSTEM restoration verified' -or
        (Get-ScheduledTask -TaskName $state.taskName -ErrorAction Stop).State -ne 'Running' -or
        [datetime]::UtcNow -ge ([datetime]::Parse($state.deadlineUtc).ToUniversalTime().AddMinutes(-4)) -or
        (Test-Path -LiteralPath $restoredPath) -or (Test-Path -LiteralPath $cancelPath)) { throw 'The independent rollback is not ready for a full trial.' }
}

function Enable-VerifiedTrial {
    Assert-RollbackReady
    Assert-TrialPreconditions
    $lease = Try-TrialLock
    if ($null -eq $lease) { throw 'Restoration is in progress; activation refused.' }
    try {
        # Recheck after slow rule reads, under the lock shared with final restoration.
        Assert-RollbackReady
        Set-NetFirewallProfile -PolicyStore PersistentStore -Profile $profileNames -Enabled True -ErrorAction Stop
        if (@(Read-ProfileState | Where-Object Enabled -ne 'True').Count -or
            [datetime]::UtcNow -ge [datetime]::Parse($state.deadlineUtc).ToUniversalTime() -or
            (Test-Path -LiteralPath $restoredPath) -or (Test-Path -LiteralPath $cancelPath)) {
            throw 'The firewall trial did not activate within its verified window.'
        }
    } finally { $lease.Dispose() }
}

if ($Mode -ne 'Trial') {
    $state = Read-OwnedTrial
    if ($Mode -eq 'Status') {
        [ordered]@{deadlineUtc=$state.deadlineUtc; profiles=@(Read-ProfileState | Select-Object Name,Enabled);
            restored=if (Test-Path -LiteralPath $restoredPath) { Get-Content -LiteralPath $restoredPath -Raw | ConvertFrom-Json } else { $null }} | ConvertTo-Json -Depth 5
        return
    }
    if ($Mode -eq 'Restore') { Complete-Restoration; Write-Output 'Original all-disabled state restored. Trial files retained.'; return }
    if ($identity.User.Value -ne 'S-1-5-18') { throw 'The watchdog must run as SYSTEM through its owned scheduled task.' }
    if (Test-Path -LiteralPath $restoredPath) { return }
    # Prove actual restoration permissions while profiles are still disabled, before readiness.
    Restore-Profiles
    Write-TrialReceipt $readyPath 'SYSTEM restoration verified'
    $deadline = [datetime]::Parse($state.deadlineUtc).ToUniversalTime()
    while ([datetime]::UtcNow -lt $deadline -and -not (Test-Path -LiteralPath $restoredPath)) { Start-Sleep -Seconds 1 }
    Complete-Restoration
    return
}

Assert-TrialPreconditions
if (Test-Path -LiteralPath $trialRoot) { throw 'A trial directory already exists. Use Status or Restore; do not overwrite it.' }
$token = [guid]::NewGuid().ToString('N')
$taskName = 'PCMRP-Firewall-Trial-' + $token
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { throw 'Task name collision; nothing changed.' }
New-Item -ItemType Directory -Path $trialRoot -ErrorAction Stop | Out-Null
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
foreach ($sid in @('S-1-5-18','S-1-5-32-544')) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
}
Set-Acl -LiteralPath $trialRoot -AclObject $acl
Copy-Item -LiteralPath $PSCommandPath -Destination $workerPath -ErrorAction Stop
$state = [ordered]@{owner='PCMRP-Firewall-Trial-v1'; machineGuid=$machineGuid; token=$token; taskName=$taskName;
    deadlineUtc=[datetime]::UtcNow.AddMinutes(5).ToString('o'); workerSha256=(Get-FileHash -LiteralPath $workerPath).Hash}
$state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
$taskRegistered = $false
try {
    $powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $workerPath + '" -Mode Watch'
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments
    $taskPrincipal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
    $triggers = @((New-ScheduledTaskTrigger -Once -At ([datetime]::Parse($state.deadlineUtc).ToLocalTime())), (New-ScheduledTaskTrigger -AtStartup))
    # A stuck controller must not outlive recovery; healthy trials finish at the deadline.
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([timespan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $taskName -Action $action -Principal $taskPrincipal -Trigger $triggers -Settings $settings -ErrorAction Stop | Out-Null
    $taskRegistered = $true
    Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
    $waitUntil = [datetime]::UtcNow.AddSeconds(30)
    while (-not (Test-Path -LiteralPath $readyPath) -and [datetime]::UtcNow -lt $waitUntil) { Start-Sleep -Milliseconds 250 }
    if (-not (Test-Path -LiteralPath $readyPath)) { throw 'SYSTEM restoration proof did not arrive within 30 seconds. Firewall was not enabled.' }
    Enable-VerifiedTrial
    [ordered]@{status='Temporary firewall trial active'; automaticRestoreAtLocal=[datetime]::Parse($state.deadlineUtc).ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss');
        automaticRestoreAtUtc=$state.deadlineUtc; watchdog='SYSTEM restoration verified; independent task running';
        next='Disconnect and reconnect RDP without signing out; check normal production access. All profiles will return to disabled automatically. Do not install SSH during this temporary trial.'} | ConvertTo-Json
} catch {
    $failure = $_
    try { Complete-Restoration } catch { Write-Warning ('Immediate restoration needs attention: ' + $_.Exception.Message) }
    if ($taskRegistered) { Write-Warning 'The independent restoration task is retained; use Status after its deadline.' }
    throw $failure
}
