"""Actual Windows Job evidence for the separate Report preparation profile."""

import base64
import json
import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path

import pytest

from book_builder.service.document_protocol import encode_work
from pilot_tests.test_report_document_inputs import retained  # noqa: F401

ROOT = Path(__file__).resolve().parents[2]
HOST = ROOT / "scripts/service/document-worker/bin/Release/net481/Pcmrp.DocumentWorkerHost.exe"
ENTRY = ROOT / "scripts/service/document-worker/worker_entry.py"


@pytest.fixture
def native_work(retained, tmp_path):  # noqa: F811
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built Windows document host required for native lifetime checks")
    attempt, generation, policy, _, _ = retained
    root = tmp_path / attempt.instance_id.hex / attempt.attempt_id.hex
    root.mkdir(parents=True)
    value = json.loads(encode_work(attempt, generation, policy, policy_revision=1))
    return root, value


def configure(root, value):
    payload = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
    (root / "request.json").write_bytes(payload)
    return sha256(payload).hexdigest()


def launch(root, digest, arguments=None):
    if arguments is None:
        arguments = [str(ENTRY), "--root", str(root), "--configuration-sha256", digest]
    return subprocess.Popen(
        [str(HOST), sys.executable, subprocess.list2cmdline(arguments), str(root), digest],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )


def finish(process, timeout=15):
    try:
        return process.wait(timeout=timeout)
    finally:
        if process.poll() is None:
            process.kill()  # Exact created helper, never a discovered process.
            process.wait(timeout=5)
        process.stdin.close()


def receipt(root, value, digest):
    record = json.loads((root / "process.json").read_bytes())
    assert record["schema"] == "companion-document-process-2"
    assert record["configuration_sha256"] == digest
    assert all(
        record[field] == value[field]
        for field in (
            "instance_id",
            "job_id",
            "operation",
            "attempt_id",
            "boot_id",
            "deadline_seconds",
            "deadline_utc",
        )
    )
    assert record["maximum_memory_bytes"] == 2147483648
    assert record["job_empty"] is True
    return record


def test_native_preparation_retains_original_bytes_with_normal_empty_job(native_work):
    root, value = native_work
    digest = configure(root, value)
    assert finish(launch(root, digest)) == 0
    record = receipt(root, value, digest)
    assert record["worker_started"] and record["exit_code"] == 0
    assert record["worker_resumed"] is True
    assert not record["forced_stop"] and not record["deadline_expired"] and not record["cancelled"]
    completion = json.loads((root / "completed.json").read_bytes())
    assert completion["configuration_sha256"] == digest
    prepared = completion["result"]
    resource = prepared["resource"]
    assert resource["schema"] == "managed-report-preparation-1" and "path" not in resource
    payload = base64.b64decode(resource["data_base64"], validate=True)
    assert sha256(payload).hexdigest() == resource["sha256"] and len(payload) == resource["byte_length"]
    captured = json.loads(payload)
    assert captured["view"] == prepared["view"]
    assert captured["items"][0]["part_number"] == "COMP" and captured["items"][0]["net_needed"] == 7
    assert captured["planning"]["as_of_date"] == "2026-11-02"
    assert not (root / "failed.json").exists()


def test_duplicate_native_launch_cannot_start_another_child(native_work):
    root, value = native_work
    digest = configure(root, value)
    assert finish(launch(root, digest)) == 0
    before = (root / "process.json").read_bytes()
    marker = root / "must-not-run"
    arguments = ["-c", "from pathlib import Path; Path(" + repr(str(marker)) + ").write_text('duplicate')"]
    assert finish(launch(root, digest, arguments)) == 70
    assert not marker.exists() and (root / "process.json").read_bytes() == before


def test_absolute_deadline_ends_every_owned_descendant(native_work):
    root, value = native_work
    value["deadline_utc"] = (datetime.now(UTC) + timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    digest = configure(root, value)
    arguments = ["-c", "import subprocess,sys; subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)'])"]
    assert finish(launch(root, digest, arguments), timeout=9) == 75
    record = receipt(root, value, digest)
    assert record["worker_started"] and record["deadline_expired"] and record["forced_stop"]
    assert not record["cancelled"]


def test_expired_durable_deadline_never_starts_a_worker(native_work):
    root, value = native_work
    value["deadline_utc"] = (datetime.now(UTC) - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    digest = configure(root, value)
    assert finish(launch(root, digest)) == 75
    record = receipt(root, value, digest)
    assert not record["worker_started"] and record["deadline_expired"] and record["exit_code"] is None
    assert record["worker_resumed"] is False
    assert not (root / "started.json").exists()


def test_coordinator_pipe_loss_cancels_its_job(native_work):
    root, value = native_work
    digest = configure(root, value)
    process = launch(root, digest, ["-c", "import time;time.sleep(60)"])
    process.stdin.close()
    assert finish(process, timeout=9) == 75
    record = receipt(root, value, digest)
    assert record["cancelled"] and not record["deadline_expired"]


def test_mismatched_configuration_cannot_launch(native_work):
    root, value = native_work
    configure(root, value)
    assert finish(launch(root, "f" * 64)) == 64
    assert not (root / "launch.json").exists() and not (root / "process.json").exists()


def test_slow_durable_launch_write_cannot_restart_the_absolute_deadline(native_work):
    root, _ = native_work
    fixture = ROOT / "scripts/service/document-worker-tests/bin/Release/net481/Pcmrp.DocumentWorkerTests.exe"
    if not fixture.is_file():
        pytest.skip("Built native delayed-write fixture required")
    process = subprocess.Popen(
        [str(fixture), sys.executable, str(root)],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert finish(process, timeout=9) == 75
    record = json.loads((root / "process.json").read_bytes())
    assert record["deadline_expired"] and record["job_empty"]
    assert not record["worker_started"] and not (root / "unexpected-start").exists()
    assert record["worker_resumed"] is False


def test_worker_business_rejection_is_finite_with_verified_cleanup(native_work):
    root, value = native_work
    value["selection"]["sales_order"] = ["MISSING-ORDER"]
    digest = configure(root, value)
    assert finish(launch(root, digest)) == 75
    record = receipt(root, value, digest)
    assert record["worker_started"] and record["exit_code"] == 1
    assert not record["forced_stop"] and not record["deadline_expired"]
    failed = json.loads((root / "failed.json").read_bytes())
    assert failed["error"] == "no_units" and failed["configuration_sha256"] == digest
    assert not (root / "completed.json").exists()
