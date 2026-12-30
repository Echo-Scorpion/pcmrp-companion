"""Check the native Job before, during and after the one preparation it may receive."""

import json
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pilot_tests.test_document_worker_lifetime import HOST, configure, finish, native_work, receipt  # noqa: F401
from pilot_tests.test_report_document_inputs import retained  # noqa: F401

STUB = """
import json, os, sys, time
from pathlib import Path
slot = Path.cwd()
(slot / 'ready.pending').write_bytes(json.dumps({'slot':slot.name}, separators=(',', ':')).encode())
(slot / 'ready.pending').rename(slot / 'ready.json')
while not (slot / 'dispatch.json').exists():
    time.sleep(.005)
value = json.loads((slot / 'dispatch.json').read_bytes())
root = slot.parent.parent / value['instance_id'] / value['attempt_id']
(root / 'accepted.txt').write_text(value['configuration_sha256'])
if sys.argv[1] == 'hold':
    time.sleep(90)
"""


def eventually(path, process):
    until = time.monotonic() + 15
    while not path.exists():
        if process.poll() is not None or time.monotonic() > until:
            pytest.fail(f"{path.name} unavailable, host exit {process.poll()}")
        time.sleep(0.02)


@contextmanager
def standby(root, *, hold=False, reports=False):
    workspace = root.parent.parent
    slot = workspace / ".standby" / uuid4().hex
    slot.mkdir(parents=True)
    entry = workspace / "standby_child.py"
    entry.write_text(STUB)
    process = subprocess.Popen(
        [
            str(HOST),
            "--document-standby" if reports else "--standby",
            sys.executable,
            subprocess.list2cmdline([str(entry), "hold" if hold else "exit"]),
            str(workspace),
            slot.name,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        eventually(slot / "ready.json", process)
        yield slot, process
    finally:
        process.stdin.close()
        finish(process, timeout=9)


def book_request(root, value, *, expired=False):
    value["schema"] = "companion-book-request-1"
    value["book"] = {"kind": "prepare", "library": None}
    value["operation"] = "prepare"
    if expired:
        value["deadline_utc"] = (datetime.now(UTC) - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    return configure(root, value)


def send(process, value, digest):
    frame = f"{value['instance_id']} {value['attempt_id']} {digest}\n".encode("ascii")
    process.stdin.write(frame)
    process.stdin.flush()


@pytest.mark.parametrize("cancel", [False, True])
def test_prepared_standby_has_one_attempt_identity_and_verified_cleanup(native_work, cancel):  # noqa: F811
    root, value = native_work
    digest = book_request(root, value)
    with standby(root, hold=cancel) as (slot, process):
        assert not (root / "launch.json").exists()
        send(process, value, digest)
        eventually(root / "accepted.txt", process)
        if cancel:
            process.stdin.close()
        assert finish(process) == (75 if cancel else 0)
        assert (root / "accepted.txt").read_text() == digest
        assert json.loads((slot / "dispatch.json").read_bytes()) == {
            "instance_id": value["instance_id"],
            "attempt_id": value["attempt_id"],
            "configuration_sha256": digest,
        }
        result = receipt(root, value, digest)
        assert result["worker_started"] and result["worker_resumed"] and result["job_empty"]
        assert result["forced_stop"] == result["cancelled"] == cancel


@pytest.mark.parametrize("case", ["expired", "other_kind", "generate", "wrong_digest", "idle_eof"])
def test_standby_never_releases_unadmitted_or_expired_work(native_work, case):  # noqa: F811
    root, value = native_work
    digest = configure(root, value) if case == "other_kind" else book_request(root, value, expired=case == "expired")
    if case == "generate":
        value["book"]["kind"] = "generate"
        (root / "request.json").unlink()
        digest = configure(root, value)
    with standby(root) as (slot, process):
        if case == "idle_eof":
            process.stdin.close()
        else:
            send(process, value, "f" * 64 if case == "wrong_digest" else digest)
        assert (
            finish(process)
            == {"expired": 75, "other_kind": 64, "generate": 64, "wrong_digest": 64, "idle_eof": 0}[case]
        )
        assert not (slot / "dispatch.json").exists() and not (root / "accepted.txt").exists()
        if case == "expired":
            result = receipt(root, value, digest)
            assert result["deadline_expired"] and result["job_empty"] and not result["worker_resumed"]
        else:
            assert not (root / "launch.json").exists() and not (root / "process.json").exists()


@pytest.mark.parametrize("case", ["report", "book", "expired", "wrong_digest", "individual", "book_generation"])
def test_document_standby_only_dispatches_a_report_or_book_preparation(native_work, case):  # noqa: F811
    root, value = native_work
    if case == "individual":
        value["schema"] = "companion-individual-request-1"
        value["individual"] = {"kind": "prepare", "library": None}
    if case in ("book", "book_generation"):
        value["schema"] = "companion-book-request-1"
        value["book"] = {"kind": "prepare" if case == "book" else "generate", "library": None}
    if case == "expired":
        value["deadline_utc"] = (datetime.now(UTC) - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    digest = configure(root, value)
    with standby(root, reports=True) as (slot, process):
        send(process, value, "f" * 64 if case == "wrong_digest" else digest)
        if case in ("report", "book"):
            assert finish(process) == 0
            assert (root / "accepted.txt").read_text() == digest
            assert receipt(root, value, digest)["worker_resumed"]
        else:
            assert finish(process) == (75 if case == "expired" else 64)
            assert not (slot / "dispatch.json").exists()
            assert not (root / "accepted.txt").exists()
            if case == "expired":
                result = receipt(root, value, digest)
                assert result["deadline_expired"] and not result["worker_resumed"]
