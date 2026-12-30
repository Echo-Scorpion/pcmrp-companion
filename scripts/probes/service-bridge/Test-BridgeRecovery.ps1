#requires -Version 5.1
<# Controlled worker loss under the installed service, then a fresh prepared boot.
   Uses the existing worker stop marker, never PID/name termination or new binaries.
   Leaves a successful fresh boot ready for the existing laptop test; otherwise disables. #>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LauncherPath,
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedLauncherSha256,
    [Parameter(Mandatory)][ipaddress]$ExpectedAddress
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

function Assert-RecoveryPath([string]$Path) {
    $item=Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Recovery path is a reparse point.' }
        $item=if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent }
    }
}

function Invoke-RecoverySetup([string]$Mode) {
    Assert-RecoveryPath $LauncherPath
    if ((Get-FileHash -LiteralPath $LauncherPath -Algorithm SHA256).Hash -ne $ExpectedLauncherSha256) { throw 'Installed package launcher changed.' }
    $output=& "$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File $LauncherPath -Mode $Mode
    if ($LASTEXITCODE -ne 0) { throw ('Owned bridge setup failed in ' + $Mode + ' mode.') }
    return ($output -join [Environment]::NewLine | ConvertFrom-Json)
}

function Assert-RecoveryContained($Status) {
    if ($Status.disabledVerified -isnot [bool] -or -not $Status.disabledVerified -or
        $Status.existingLayoutUnchanged -isnot [bool] -or -not $Status.existingLayoutUnchanged -or
        $Status.processCleanupVerified -isnot [bool] -or -not $Status.processCleanupVerified) { throw 'Owned bridge containment or existing layout is unverified.' }
}

function Read-RecoveryBoot {
    $values=@{}
    foreach ($name in @('ready.json','boot.id','audience.txt')) {
        $path=Join-Path $runtime $name
        Assert-RecoveryPath $path
        if ((Get-Item -LiteralPath $path).Length -gt 2048) { throw 'Oversized proof runtime metadata.' }
        $values[$name]=[IO.File]::ReadAllText($path)
    }
    $ready=$values['ready.json'] | ConvertFrom-Json
    if ($ready.synthetic -isnot [bool] -or -not $ready.synthetic -or $ready.endpoint -ne 'https://127.0.0.1:18444/' -or
        $values['boot.id'] -cnotmatch '\A[0-9a-f]{32}\z' -or
        $ready.audience -cnotmatch '\Aurn:pcmrp:python-bridge-proof:[0-9a-f]{32}\z' -or
        $ready.audience -cne $values['audience.txt']) { throw 'Unexpected proof boot metadata.' }
    return @{token=$values['boot.id']; audience=$ready.audience}
}

function Request-ControlledWorkerExit {
    Assert-RecoveryPath $runtime
    # Start just verified the installed root/ACLs. CreateNew cannot overwrite an
    # existing marker or follow one created as a file link. No operational path.
    $stream=[IO.File]::Open((Join-Path $runtime 'stop.request'),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $stream.Dispose()
}

function Get-RecoveryServiceState { return [string](Get-Service -Name 'PCMRPBridgeProof').Status }
function Wait-ControlledWorkerExit([int]$DeadlineMilliseconds=25000) {
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while ($watch.ElapsedMilliseconds -lt $DeadlineMilliseconds) {
        if ((Get-RecoveryServiceState) -eq 'Stopped') { return }
        Start-Sleep -Milliseconds 250
    }
    throw 'Service did not observe worker exit before the recovery deadline.'
}

function Assert-RecoveryWorkerGone {
    foreach ($name in @('ready.json','audience.txt')) {
        if (Test-Path -LiteralPath (Join-Path $runtime $name)) { throw 'Old worker readiness is still published.' }
    }
    if (@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -eq 18444).Count -ne 0) { throw 'Private worker listener remains.' }
}

function Invoke-BridgeRecovery {
    $result=[ordered]@{status='failed'; controlledWorkerExitObserved=$false; priorJobEmpty=$false; priorForcedStop=$null; freshBootAndAudience=$false; ready=$null; cleanup=$null; error=$null; cleanupError=$null}
    $touched=$false; $retainRunning=$false
    try {
        Assert-RecoveryContained (Invoke-RecoverySetup 'Status')
        $touched=$true
        $initial=Invoke-RecoverySetup 'Start'
        $before=Read-RecoveryBoot
        Request-ControlledWorkerExit
        Wait-ControlledWorkerExit
        $stopped=Invoke-RecoverySetup 'Status'
        if ($stopped.serviceState -ne 'Stopped' -or $stopped.existingLayoutUnchanged -isnot [bool] -or -not $stopped.existingLayoutUnchanged -or
            $stopped.processCleanupVerified -isnot [bool] -or -not $stopped.processCleanupVerified -or $stopped.supervisor.phase -ne 'stopped' -or
            $stopped.supervisor.bootToken -cne $before.token -or $stopped.supervisor.jobEmpty -isnot [bool] -or -not $stopped.supervisor.jobEmpty -or
            $stopped.supervisor.forcedStop -isnot [bool]) { throw 'Current-boot worker cleanup is unverified.' }
        Assert-RecoveryWorkerGone
        $result.controlledWorkerExitObserved=$true; $result.priorJobEmpty=$true
        $result.priorForcedStop=$stopped.supervisor.forcedStop
        Assert-RecoveryContained (Invoke-RecoverySetup 'Disable')
        $fresh=Invoke-RecoverySetup 'Start'
        $after=Read-RecoveryBoot
        if ($before.token -ceq $after.token -or $before.audience -ceq $after.audience -or
            $fresh.status -ne 'ready-for-client-verification' -or $fresh.endpoint -ne $initial.endpoint -or
            $fresh.certificateSha256 -ne $initial.certificateSha256 -or $fresh.allowedSid -ne $initial.allowedSid) { throw 'Fresh proof boot or enrollment is unverified.' }
        $result.freshBootAndAudience=$true
        $result.ready=$fresh
        $result.status='ready-for-recovery-client-verification'
        $retainRunning=$true
    } catch { $result.error=$_.Exception.Message }
    finally {
        if ($touched -and -not $retainRunning) {
            try {
                $result.cleanup=Invoke-RecoverySetup 'Disable'
                Assert-RecoveryContained $result.cleanup
            } catch { $result.cleanupError=$_.Exception.Message }
        }
    }
    return $result
}

$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or -not [Environment]::Is64BitProcess) { throw 'Run in 64-bit Administrator PowerShell on the VM.' }
if ($ExpectedAddress.AddressFamily -ne 'InterNetwork' -or -not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $ExpectedAddress.IPAddressToString)) { throw 'Run only on the intended VM.' }
$runtime=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPPythonBridgeProof\runtime'
$result=Invoke-BridgeRecovery
$result['observedAtUtc']=[DateTime]::UtcNow.ToString('o')
$result['limitation']='Controlled worker exit, not a forced process crash. Fresh laptop authentication and final Disable remain required.'
$result | ConvertTo-Json -Depth 8
if ($result.status -ne 'ready-for-recovery-client-verification') { throw 'Recovery did not complete. Report the result; do not restart blindly.' }
