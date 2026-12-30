"""Transport for review-pinned read-only SSH inspections on Windows."""

import gzip
import os
import re
import subprocess
from base64 import b64encode
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread

_GUARD = Path(__file__).with_name("InspectionLifetime.cs")
_COMPILE_GUARD = r"""
$ErrorActionPreference='Stop'
Add-Type -Path $env:PCMRP_INSPECTION_GUARD_SOURCE -OutputAssembly $env:PCMRP_INSPECTION_GUARD_OUTPUT -OutputType Library
"""

_BOOTSTRAP = r"""
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
    $inputStream=[Console]::OpenStandardInput()
    $compressedBytes=New-Object byte[] FRAME_LENGTH
    $offset=0
    $clock=[Diagnostics.Stopwatch]::StartNew()
    while($offset -lt $compressedBytes.Length){
        $remaining=30000-[int]$clock.ElapsedMilliseconds
        if($remaining -le 0){throw 'Inspection input deadline expired'}
        $pending=$inputStream.ReadAsync($compressedBytes,$offset,$compressedBytes.Length-$offset)
        if(!$pending.Wait($remaining)){throw 'Inspection input deadline expired'}
        $count=$pending.Result
        if($count -le 0){throw 'Inspection input ended early'}
        $offset+=$count
    }
    $compressed=[IO.MemoryStream]::new($compressedBytes,$false)
    $reader=[IO.Compression.GZipStream]::new($compressed,[IO.Compression.CompressionMode]::Decompress)
    try {
        $expected=New-Object byte[] RAW_LENGTH
        $offset=0
        while($offset -lt $expected.Length){
            $count=$reader.Read($expected,$offset,$expected.Length-$offset)
            if($count -le 0){throw 'Inspection source truncated'}
            $offset+=$count
        }
        if($reader.ReadByte() -ne -1){throw 'Inspection source exceeds its reviewed length'}
    } finally {$reader.Dispose();$compressed.Dispose()}
    $sha=[Security.Cryptography.SHA256]::Create()
    try {$hash=[BitConverter]::ToString($sha.ComputeHash($expected)).Replace('-','')}
    finally {$sha.Dispose()}
    if($hash -cne 'FRAME_HASH'){throw 'Inspection source differs from the reviewed frame'}
    & ([scriptblock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($expected)))
    [Console]::Out.Flush()
    [Console]::Error.Flush()
    exit 0
} catch {
    [Console]::Error.WriteLine($_.ToString())
    exit 1
}
"""


@lru_cache(maxsize=1)
def _compile_guard(source: bytes) -> str:
    # Compile trusted code on the caller. The remote bootstrap only loads the
    # reviewed frame; it never creates an unguarded compiler process.
    powershell = Path(os.environ["WINDIR"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    with TemporaryDirectory(prefix="pcmrp-inspection-guard-") as directory:
        guard = Path(directory) / "InspectionLifetime.cs"
        assembly = Path(directory) / "InspectionLifetime.dll"
        guard.write_bytes(source)
        env = os.environ | {
            "PCMRP_INSPECTION_GUARD_SOURCE": str(guard),
            "PCMRP_INSPECTION_GUARD_OUTPUT": str(assembly),
        }
        compile_command = b64encode(_COMPILE_GUARD.encode("utf-16-le")).decode("ascii")
        completed = subprocess.run(
            [str(powershell), "-NoProfile", "-NonInteractive", "-EncodedCommand", compile_command],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=25,
            check=False,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        if completed.returncode or not assembly.is_file():
            raise RuntimeError("The local inspection guard did not compile")
        return b64encode(assembly.read_bytes()).decode("ascii")


def prepare(script: bytes, *, sha256_pin: str, execution_seconds: int, require_ssh: bool = True) -> tuple[str, bytes]:
    """Return a PowerShell encoded command and the exact frame sent on stdin."""
    if not isinstance(script, bytes) or not script or sha256(script).hexdigest() != sha256_pin.lower():
        raise ValueError("Inspection script differs from its reviewed bytes")
    if type(execution_seconds) is not int or not 1 <= execution_seconds <= 300:
        raise ValueError("Read-only inspections require a deadline of 1 to 300 seconds")
    guard = _compile_guard(_GUARD.read_bytes())
    connection = "$null"
    binding = ""
    if require_ssh:
        binding = "if([string]::IsNullOrWhiteSpace($env:SSH_CONNECTION)){throw 'Expected a dedicated SSH connection'}\n"
        connection = "$env:SSH_CONNECTION"
    body = (
        binding + f"$null=[Reflection.Assembly]::Load([Convert]::FromBase64String('{guard}'))\n"
        f"[Pcmrp.InspectionLifetime]::Arm($inputStream,{execution_seconds * 1000},{connection})\n"
        "& {\n" + script.decode("utf-8-sig") + "\n}\n"
    ).encode("utf-8")
    packed = gzip.compress(body, mtime=0)
    command = _BOOTSTRAP.replace("FRAME_LENGTH", str(len(packed)))
    command = command.replace("RAW_LENGTH", str(len(body))).replace("FRAME_HASH", sha256(body).hexdigest().upper())
    return b64encode(command.encode("utf-16-le")).decode("ascii"), packed


def exchange(argv: list[str], frame: bytes, *, timeout: float) -> subprocess.CompletedProcess:
    """Hold the input pipe open while reading the inspection's results."""
    with subprocess.Popen(
        argv,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
    ) as process:
        lifetime_pipe = process.stdin
        # communicate must read both outputs without closing this pipe.
        process.stdin = None
        write_errors = []
        stop = Event()

        def write_frame():
            try:
                remaining = memoryview(frame)
                while remaining:
                    count = lifetime_pipe.write(remaining)
                    if not count:
                        raise BrokenPipeError("Inspection frame was not sent")
                    remaining = remaining[count:]
                stop.wait()
            except OSError as error:
                write_errors.append(error)
            finally:
                lifetime_pipe.close()

        writer = Thread(target=write_frame, daemon=True)
        writer.start()
        try:
            stdout, stderr = process.communicate(timeout=timeout)
        except BaseException:
            stop.set()
            # Give EOF a short opportunity to reach the remote job. Closing
            # only the owned SSH client still leaves the independent deadline.
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
            raise
        finally:
            stop.set()
            writer.join(timeout=5)
            if writer.is_alive():
                raise RuntimeError("Inspection input writer did not exit")
        if process.returncode == 0 and write_errors:
            raise write_errors[0]
        return subprocess.CompletedProcess(argv, process.returncode, stdout, stderr)


def inspect_ssh(
    config: Path,
    host_alias: str,
    script: bytes,
    *,
    sha256_pin: str,
    execution_seconds: int,
) -> subprocess.CompletedProcess:
    """Run a read-only inspection on a dedicated, host-key-verified connection."""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", host_alias):
        raise ValueError("Expected a configured SSH host alias")
    encoded, frame = prepare(script, sha256_pin=sha256_pin, execution_seconds=execution_seconds)
    argv = [
        "ssh.exe",
        "-T",
        "-F",
        str(config.resolve(strict=True)),
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
        host_alias,
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        encoded,
    ]
    return exchange(argv, frame, timeout=execution_seconds + 45)
