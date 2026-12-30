"""Actual source/frozen entry refuses missing enrollment inside its native Job."""

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("frozen", [False, True], ids=["source", "frozen"])
def test_library_worker_missing_key_retains_failure_and_stopped_job(tmp_path, frozen):
    host = Path(os.environ.get("PCMRP_LIBRARY_HOST", "missing-library-host"))
    worker = Path(os.environ.get("PCMRP_LIBRARY_WORKER_FROZEN", "missing-library-worker"))
    if os.name != "nt" or not host.is_file() or (frozen and not worker.is_file()):
        pytest.skip("Built native library host and selected frozen worker are required")
    root = tmp_path / uuid4().hex
    root.mkdir()
    value = {
        "schema": "companion-library-request-1",
        "attempt_id": root.name,
        "instance_id": str(uuid4()),
        "resource_id": str(uuid4()),
        "drive_id": "test-drive",
        "folder_id": "pdfs",
        "download_host": "test.sharepoint.com",
        "tenant_id": str(uuid4()),
        "application_id": str(uuid4()),
        "certificate_thumbprint": "A" * 40,
        # This synthetic pin cannot authorize a real installed certificate.
        "certificate_sha256": "b" * 64,
        "deadline_seconds": 15,
    }
    raw = json.dumps(value).encode()
    (root / "request.json").write_bytes(raw)
    digest = hashlib.sha256(raw).hexdigest()
    command = (
        [str(worker)] if frozen else [sys.executable, str(ROOT / "scripts/service/library-worker/worker_entry.py")]
    )
    command.extend(["--root", str(root), "--configuration-sha256", digest])
    process = subprocess.Popen(
        [str(host), command[0], subprocess.list2cmdline(command[1:]), str(root), digest],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        assert process.wait(timeout=22) == 75
    finally:
        if process.poll() is None:
            process.kill()  # Exact native owner; closing its Job also ends its children.
            process.wait(timeout=5)
        process.stdin.close()
    receipt = json.loads((root / "process.json").read_bytes())
    assert receipt["configuration_sha256"] == digest and receipt["job_empty"] is True
    assert receipt["worker_started"] is True and receipt["exit_code"] == 1
    assert not receipt["forced_stop"] and not receipt["deadline_expired"] and not receipt["cancelled"]
    failure = json.loads((root / "failed.json").read_bytes())
    assert failure["stage"] == "inventory" and failure["configuration_sha256"] == digest
    assert "certificate_thumbprint" not in failure
    assert not (root / "generation").exists() and not (root / "completed.json").exists()
