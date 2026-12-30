"""Inert Windows process fixtures for the inspection lifetime boundary."""

import ctypes
import json
import os
import socket
import subprocess
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from queue import Queue
from threading import Thread

import pytest
from inspection_transport import exchange, prepare

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows Job ownership requires Windows")

_BODY = b"""
$child=Start-Process -FilePath "$PSHOME/powershell.exe" -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 90' -PassThru
[Console]::WriteLine((@{parent=$PID;child=$child.Id}|ConvertTo-Json -Compress))
[Console]::Out.Flush()
Start-Sleep -Seconds 90
"""


def command(script, seconds=8, *, require_ssh=False):
    encoded, frame = prepare(
        script,
        sha256_pin=sha256(script).hexdigest(),
        execution_seconds=seconds,
        require_ssh=require_ssh,
    )
    powershell = Path(os.environ["WINDIR"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    return [str(powershell), "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], frame


def assert_stopped(identity):
    import ctypes.wintypes as types

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (types.DWORD, types.BOOL, types.DWORD)
    kernel.OpenProcess.restype = types.HANDLE
    kernel.WaitForSingleObject.argtypes = (types.HANDLE, types.DWORD)
    kernel.WaitForSingleObject.restype = types.DWORD
    kernel.CloseHandle.argtypes = (types.HANDLE,)
    kernel.CloseHandle.restype = types.BOOL
    for pid in identity.values():
        handle = kernel.OpenProcess(0x00100000, False, pid)
        if not handle:
            assert ctypes.get_last_error() == 87  # Invalid PID.
            continue
        try:
            assert kernel.WaitForSingleObject(handle, 3000) == 0
        finally:
            assert kernel.CloseHandle(handle)


@contextmanager
def running_fixture(argv, frame):
    with subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            output = Queue(maxsize=1)
            Thread(target=lambda: output.put(process.stdout.readline()), daemon=True).start()
            process.stdin.write(frame)
            process.stdin.flush()
            yield process, json.loads(output.get(timeout=12))
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)


def test_success_retains_both_outputs_and_exit_code():
    argv, frame = command(
        b"Start-Sleep -Seconds 6; [Console]::WriteLine('reviewed result'); [Console]::Error.WriteLine('inert diagnostic')",
        seconds=12,
    )
    result = exchange(argv, frame, timeout=25)
    assert (result.returncode, result.stdout.strip(), result.stderr.strip()) == (
        0,
        b"reviewed result",
        b"inert diagnostic",
    )


def test_normal_exit_releases_its_owned_child():
    argv, frame = command(_BODY.replace(b"Start-Sleep -Seconds 90\n", b""))
    result = exchange(argv, frame, timeout=25)
    assert result.returncode == 0
    assert_stopped(json.loads(result.stdout))


def test_deadline_stops_inspection_and_child():
    argv, frame = command(_BODY, seconds=4)
    result = exchange(argv, frame, timeout=25)
    assert result.returncode == 75
    assert_stopped(json.loads(result.stdout))


def test_disconnect_stops_inspection_and_child_before_deadline():
    argv, frame = command(_BODY, seconds=25)
    with running_fixture(argv, frame) as (process, identity):
        process.stdin.close()
        assert process.wait(timeout=8) == 76
    assert_stopped(identity)


def test_tcp_disconnect_releases_job_even_when_the_pipe_stays_open(monkeypatch):
    argv, frame = command(_BODY, seconds=25, require_ssh=True)
    with socket.socket() as listener, socket.socket() as client:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        client.connect(listener.getsockname())
        with listener.accept()[0] as server:
            remote, local = server.getpeername(), server.getsockname()
            monkeypatch.setenv("SSH_CONNECTION", f"{remote[0]} {remote[1]} {local[0]} {local[1]}")
            with running_fixture(argv, frame) as (process, identity):
                client.close()
                assert process.wait(timeout=8) == 76
    assert_stopped(identity)


def test_client_timeout_closes_the_pipe_and_releases_the_job(tmp_path):
    receipt = tmp_path / "fixture-identity.json"
    path_literal = str(receipt).replace("'", "''")
    write = f"[IO.File]::WriteAllText('{path_literal}',(@{{parent=$PID;child=$child.Id}}|ConvertTo-Json -Compress))\n"
    script = _BODY.replace(b"Start-Sleep -Seconds 90\n", write.encode() + b"Start-Sleep -Seconds 90\n")
    argv, frame = command(script, seconds=25)
    with pytest.raises(subprocess.TimeoutExpired):
        exchange(argv, frame, timeout=7)
    assert_stopped(json.loads(receipt.read_bytes()))


def test_rejects_mismatched_review_pin_and_truncated_frame():
    script = b"[Console]::WriteLine('script executed')"
    with pytest.raises(ValueError, match="differs"):
        prepare(script, sha256_pin="0" * 64, execution_seconds=8)
    argv, frame = command(script)
    result = subprocess.run(argv, input=frame[:-1], capture_output=True, timeout=12)
    assert result.returncode == 1 and result.stdout == b""
    assert b"ended early" in result.stderr


def test_required_ssh_context_fails_before_execution(monkeypatch):
    monkeypatch.delenv("SSH_CONNECTION", raising=False)
    argv, frame = command(b"[Console]::WriteLine('script executed')", require_ssh=True)
    result = exchange(argv, frame, timeout=15)
    assert result.returncode == 1 and result.stdout == b""
    assert b"Expected a dedicated SSH connection" in result.stderr
