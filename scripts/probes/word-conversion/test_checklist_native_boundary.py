"""Native guard and retained-file boundary tests, without starting Office."""

import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest
import win32file
from libreoffice_content_model import locked_input
from libreoffice_live import verify_no_crash_dump
from libreoffice_witness import wait_until
from libreoffice_witness_model import poll_receipt


def test_content_controller_refuses_direct_launch_before_importing_uno(tmp_path):
    script = Path(__file__).with_name("libreoffice_content_model.py")
    run = subprocess.run([sys.executable, str(script), str(tmp_path)], capture_output=True, timeout=10, check=False)
    assert run.returncode != 0
    error = json.loads((tmp_path / "controller-error.json").read_text(encoding="utf-8"))
    assert error["errorType"] == "FileNotFoundError"
    assert "controller-started.json" in error["error"]
    assert not (tmp_path / "load-ready.json").exists()


def test_exact_input_is_locked_against_changes_until_loading_finishes(tmp_path):
    source = tmp_path / "filled.docx"
    source.write_bytes(b"INERT synthetic retained bytes")
    expected = hashlib.sha256(source.read_bytes()).hexdigest()
    with locked_input(source, expected) as stream:
        assert stream.read() == b"INERT synthetic retained bytes"
        with pytest.raises(PermissionError):
            source.write_bytes(b"Changed")
        with pytest.raises(PermissionError):
            source.unlink()
    source.write_bytes(b"Changed")
    with pytest.raises(RuntimeError, match="Admitted input identity changed"):
        locked_input(source, expected)
    # Rejected identity also releases its handle.
    source.write_bytes(b"Released")


def test_normal_crash_configuration_is_not_mistaken_for_a_crash(tmp_path):
    verify_no_crash_dump(tmp_path)
    crash = tmp_path / "crash"
    crash.mkdir()
    (crash / "dump.ini").write_text("ProductName=LibreOffice\n", encoding="utf-8")
    verify_no_crash_dump(tmp_path)


def test_owned_native_dump_rejects_renderer_success_without_deleting_evidence(tmp_path):
    crash = tmp_path / "crash"
    crash.mkdir()
    dump = crash / "synthetic.DMP"
    dump.write_bytes(b"INERT crash evidence")
    with pytest.raises(RuntimeError, match="Renderer retained a native crash dump"):
        verify_no_crash_dump(tmp_path)
    assert dump.read_bytes() == b"INERT crash evidence"


def test_receipt_polling_survives_a_real_sharing_lock_without_extending_deadline(tmp_path):
    path = tmp_path / "controller-ready.json"
    path.write_text('{"ready":true}', encoding="utf-8")
    locked = win32file.CreateFile(str(path), win32file.GENERIC_READ, 0, None, win32file.OPEN_EXISTING, 0, None)
    try:
        assert poll_receipt(path) is None
        with pytest.raises(TimeoutError, match="Synthetic locked receipt"):
            wait_until(lambda: poll_receipt(path), time.monotonic() + 0.04, "Synthetic locked receipt")
    finally:
        locked.Close()
    assert wait_until(lambda: poll_receipt(path), time.monotonic() + 1, "Released receipt") == {"ready": True}
    assert path.read_text(encoding="utf-8") == '{"ready":true}'
