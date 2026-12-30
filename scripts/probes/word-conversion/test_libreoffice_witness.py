"""Witness admission tests. No LibreOffice or UNO instance is started here."""

import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest
import win32api
import win32pipe
import win32security
from libreoffice_witness import Observation, observe_members, supervisor_fault_target, verified_pipe
from owned_process import Job, Process


def test_direct_controller_cannot_import_uno_or_attach_to_a_document(tmp_path):
    script = Path(__file__).with_name("libreoffice_witness_model.py")
    run = subprocess.run([sys.executable, str(script), str(tmp_path)], capture_output=True, timeout=5, check=False)
    assert run.returncode != 0
    result = json.loads((tmp_path / "controller-error.json").read_text(encoding="utf-8"))
    assert result["errorType"] == "FileNotFoundError"
    assert "controller-started.json" in result["error"]
    assert not (tmp_path / "controller-ready.json").exists()


def test_existing_foreign_pipe_is_rejected_before_uno_attachment(tmp_path):
    token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), 8)
    try:
        sid = win32security.ConvertSidToStringSid(win32security.GetTokenInformation(token, 1)[0])
    finally:
        token.Close()
    name = "pcmrp_test_" + uuid.uuid4().hex
    pipe = win32pipe.CreateNamedPipe("\\\\.\\pipe\\OSL_PIPE_" + sid + "_" + name, 3, 0, 1, 1024, 1024, 0, None)
    job = Job()
    try:
        with pytest.raises(RuntimeError, match="not the owned sentinel"):
            verified_pipe(name, job, tmp_path)
    finally:
        pipe.Close()
        job.close()


def test_supervisor_fault_refuses_a_foreign_process_before_termination(tmp_path):
    current = Process.observe(os.getpid())
    job = Job()
    try:
        (tmp_path / "supervisor-started.json").write_text(
            json.dumps({"pid": current.pid, "creation": current.creation}), encoding="utf-8"
        )
        with pytest.raises(RuntimeError, match="not the owned live supervisor"):
            supervisor_fault_target(tmp_path, job, Path(current.image_path))
        assert current.alive
    finally:
        current.close()
        job.close()


def test_membership_query_failure_closes_new_observation(monkeypatch):
    import libreoffice_witness

    observed = Process.observe(os.getpid())
    monkeypatch.setattr(libreoffice_witness.Process, "observe", lambda *_: observed)

    class FailedQuery:
        def process_ids(self, *, deadline):
            return (observed.pid,)

        def contains(self, _process):
            raise OSError("Injected membership read failure")

    try:
        with pytest.raises(OSError, match="Injected"):
            observe_members(FailedQuery(), {}, deadline=time.monotonic() + 1)
        assert observed.handle is None
    finally:
        observed.close()


def test_exited_observation_keeps_image_captured_while_alive():
    class Exited:
        pid = 123
        alive = False
        exit_code = 81

        @property
        def image_path(self):
            raise PermissionError("Exited process image is no longer queryable")

    observation = Observation(Exited(), "admitted-soffice.bin", 100)
    assert observation.record() == {
        "pid": 123,
        "creation": 100,
        "image": "admitted-soffice.bin",
        "alive": False,
        "exitCode": 81,
    }
