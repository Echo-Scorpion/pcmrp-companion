"""Read actual owned-native receipts with only the SCM boundary substituted."""

import base64
import json
import subprocess
from pathlib import Path

BASE = Path(__file__).resolve().parents[2]


def _quoted(value):
    return "'" + str(value).replace("'", "''") + "'"


def _run_powershell(command, timeout):
    # A pytest process launched from PowerShell 7 can inherit that edition's
    # module path. Load the Windows PowerShell cmdlets from its own PSHOME.
    bootstrap = "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'\n"
    bootstrap += "Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility')\n"
    result = subprocess.run(
        [
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            base64.b64encode((bootstrap + command).encode("utf-16-le")).decode(),
        ],
        capture_output=True,
        timeout=timeout,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    return result


def invoke_host_setup(root, operation):
    """Real PowerShell/native/frozen setup, substituting only SCM enumeration."""
    assert operation in ("Prepare", "Initialize", "Enroll", "PublishInitial", "PrepareAppBoot", "PrepareDatabaseBoot")
    scripts = (
        "scripts/probes/policy-service/HostPackage.ps1",
        "scripts/probes/policy-service/HostSecurity.ps1",
        "scripts/probes/policy-service/HostRuntime.ps1",
        "scripts/service/HostRuntime.ps1",
        "scripts/service/HostSetup.ps1",
        "scripts/service/HostLifecycle.ps1",
    )
    command = "\n".join(f". {_quoted(BASE / name)}" for name in scripts)
    command += f"\n$root={_quoted(root)}; $operation={_quoted(operation)}\n"
    command += r"""
$enrollment=$null
if ($operation -cne 'Prepare') {
    $enrollment=@{app=(Read-PilotText (Join-Path $root 'admin/service.id') 36);database=(Read-PilotText (Join-Path $root 'admin/cluster.id') 36);source=(Read-PilotText (Join-Path $root 'admin/source-instance.id') 36)}
}
function Get-CimInstance {
    param($ClassName,$Filter)
    $profile=if ($Filter -ceq "Name='PCMRPCompanionDatabase'") { 'database' } elseif ($Filter -ceq "Name='PCMRPCompanion'") { 'app' } else { throw 'Unexpected service enumeration.' }
    $spec=Get-CompanionServiceProfile $profile
    $running=$profile -ceq 'database' -and $operation -cin @('Enroll','PublishInitial','PrepareAppBoot')
    [pscustomobject]@{Name=$spec.name;PathName=('"'+(Join-Path $root $spec.executable)+'"');StartName=('NT SERVICE\'+$spec.name);State=$(if ($running) { 'Running' } else { 'Stopped' });StartMode=$(if ($running) { 'Manual' } else { 'Disabled' });ProcessId=$(if ($running) { 123 } else { 0 })}
}
$pin=(Get-FileHash -LiteralPath (Join-Path $root 'setup-host/Pcmrp.CompanionSetup.exe')).Hash
$result=Invoke-CompanionSetup $root $operation $enrollment $pin
if ($operation -cin @('PrepareAppBoot','PrepareDatabaseBoot')) {
    $profile=if ($operation -ceq 'PrepareAppBoot') { 'app' } else { 'database' }
    $state=Read-CompanionStoppedState $root $profile $enrollment $result.requestId
    if ($state.kind -cne 'prepared-unused') { throw 'Unexpected prepared lifetime classification.' }
}
$result | ConvertTo-Json -Compress
"""
    result = _run_powershell(command, 90)
    value = json.loads(result.stdout)
    return root / "admin/operations" / value["requestId"], result


def read_host_receipt(root, profile, phase, certificate=""):
    assert profile in ("app", "database") and phase in ("Ready", "Cleanup")
    scripts = (
        "scripts/probes/policy-service/HostPackage.ps1",
        "scripts/probes/policy-service/HostRuntime.ps1",
        "scripts/service/HostRuntime.ps1",
    )
    command = "\n".join(f". {_quoted(BASE / name)}" for name in scripts)
    command += f"\n$root={_quoted(root)}; $profile={_quoted(profile)}\n"
    command += r"""
$spec=Get-CompanionServiceProfile $profile
$enrollment=@{app=(Read-PilotText (Join-Path $root 'admin/service.id') 36);database=(Read-PilotText (Join-Path $root 'admin/cluster.id') 36);source=(Read-PilotText (Join-Path $root 'admin/source-instance.id') 36)}
function Get-CimInstance {
    [pscustomobject]@{Name=$spec.name;PathName=('"'+(Join-Path $root $spec.executable)+'"');StartName=('NT SERVICE\'+$spec.name);State=$state;StartMode=$startMode}
}
"""
    command += (
        "$state='Running';$startMode='Manual'\n" if phase == "Ready" else "$state='Stopped';$startMode='Disabled'\n"
    )
    command += f"Read-Companion{phase} $root $profile $enrollment"
    if phase == "Ready":
        command += " " + _quoted(certificate)
    command += " | ConvertTo-Json -Compress"
    result = _run_powershell(command, 15)
    return json.loads(result.stdout)
