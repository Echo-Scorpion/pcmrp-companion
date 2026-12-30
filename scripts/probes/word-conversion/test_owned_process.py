"""Actual Windows ownership tests; no Office/application/database activity."""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

from owned_process import Desktop, Job, PrivateStation, Process, create_suspended, desktop_state

FIXTURE = str(Path(__file__).with_name("process_fixture.py"))


def test_explicit_child_environment_and_working_directory_leave_parent_unchanged(tmp_path):
    before = os.environ.get("PCMRP_SYNTHETIC_CHILD")
    environment = dict(os.environ, PCMRP_SYNTHETIC_CHILD="isolated-value")
    job = Job()
    child = None
    try:
        child = create_suspended(
            [
                sys.executable,
                "-c",
                "import os,pathlib;pathlib.Path('child.txt').write_text(os.environ['PCMRP_SYNTHETIC_CHILD'])",
            ],
            job=job,
            environment=environment,
            cwd=tmp_path,
        )
        assert not (tmp_path / "child.txt").exists()
        assert Path(child.image_path).resolve() == Path(sys.executable).resolve()
        child.resume()
        deadline = time.monotonic() + 5
        while child.alive and time.monotonic() < deadline:
            time.sleep(0.02)
        assert not child.alive
        assert child.exit_code == 0
        assert (tmp_path / "child.txt").read_text() == "isolated-value"
        assert os.environ.get("PCMRP_SYNTHETIC_CHILD") == before
    finally:
        job.terminate([child] if child else [], timeout=3)
        if child:
            child.close()
        job.close()


def test_cleanup_failure_still_closes_job_and_process_handles(monkeypatch):
    job = Job()
    child = create_suspended([sys.executable, "-c", "import time; time.sleep(60)"], job=job)
    observed = Process.observe(child.pid)

    def failed_termination(*args, **kwargs):
        raise OSError("Synthetic termination failure")

    monkeypatch.setattr(job, "terminate", failed_termination)
    try:
        result = job.finalize([child])
        assert result["cleanupVerified"] is False
        assert "terminate: OSError" in result["cleanupErrors"]
        assert job.handle is None
        assert child.handle is None
        assert child.thread is None
        deadline = time.monotonic() + 5
        while observed.alive and time.monotonic() < deadline:
            time.sleep(0.02)
        assert not observed.alive
    finally:
        job.close()
        child.close()
        observed.close()


def wait_json(path):
    deadline = time.monotonic() + 10
    while not path.exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    return json.loads(path.read_text(encoding="utf-8"))


def test_atomic_membership_before_execution_preserves_nonmember(tmp_path):
    marker = tmp_path / "ran.txt"
    job = Job()
    unrelated = None
    child = None
    try:
        unrelated = subprocess.Popen(
            [sys.executable, "-c", "import time;time.sleep(60)"], creationflags=subprocess.CREATE_NO_WINDOW
        )
        child = create_suspended(
            [sys.executable, "-c", f"from pathlib import Path;Path({str(marker)!r}).write_text('ran')"], job=job
        )
        assert job.contains(child)
        assert child.alive
        assert child.creation > 0
        time.sleep(0.1)
        assert not marker.exists()
        assert job.terminate([child], timeout=3)
        assert not child.alive
        assert not marker.exists()
        assert unrelated.poll() is None
    finally:
        job.close()
        if child:
            child.close()
        if unrelated:
            unrelated.terminate()  # The Popen handle belongs to this synthetic sentinel.
            unrelated.wait(timeout=5)


def test_child_runs_only_after_resume_and_job_close_ends_it(tmp_path):
    marker = tmp_path / "ran.txt"
    job = Job()
    child = create_suspended(
        [
            sys.executable,
            "-c",
            f"from pathlib import Path;import time;Path({str(marker)!r}).write_text('ran');time.sleep(60)",
        ],
        job=job,
    )
    try:
        child.resume()
        deadline = time.monotonic() + 5
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert marker.read_text() == "ran"
        job.close()
        deadline = time.monotonic() + 3
        while child.alive and time.monotonic() < deadline:
            time.sleep(0.02)
        assert not child.alive
    finally:
        job.close()
        child.close()


def test_supervisor_crash_ends_contained_child_and_grandchild(tmp_path):
    output = tmp_path / "tree.json"
    supervisor = subprocess.Popen(
        [sys.executable, FIXTURE, "supervisor", str(output)], creationflags=subprocess.CREATE_NO_WINDOW
    )
    observed = []
    try:
        for path in (output, output.with_suffix(".grandchild")):
            identity = wait_json(path)
            process = Process.observe(identity["pid"])
            observed.append(process)
            assert process.creation == identity["creation"]
            assert process.alive
        supervisor.terminate()  # Exact fixture creation handle, not a PID lookup.
        supervisor.wait(timeout=5)
        deadline = time.monotonic() + 5
        while any(process.alive for process in observed) and time.monotonic() < deadline:
            time.sleep(0.02)
        assert all(not process.alive for process in observed)
    finally:
        if supervisor.poll() is None:
            supervisor.terminate()
            supervisor.wait(timeout=5)
        for process in observed:
            process.close()


def test_private_desktop_does_not_receive_input_or_move_supervisor(tmp_path):
    original = desktop_state()
    desktop = Desktop()
    job = Job()
    child = None
    try:
        assert desktop_state() == original
        output = tmp_path / "desktop.json"
        child = create_suspended([sys.executable, FIXTURE, "desktop", str(output)], job=job, desktop=desktop.path)
        child.resume()
        state = wait_json(output)
        assert state == {"desktop": desktop.name, "station": original["station"], "receivingInput": False}
        assert job.terminate([child], timeout=3)
        assert desktop_state() == original
    finally:
        job.close()
        if child:
            child.close()
        desktop.close()


def test_private_station_is_separate_and_supervisor_is_restored(tmp_path):
    original = desktop_state()
    station = PrivateStation()
    job = Job()
    child = None
    try:
        assert desktop_state() == original
        assert station.station != original["station"]
        output = tmp_path / "station.json"
        child = create_suspended([sys.executable, FIXTURE, "desktop", str(output)], job=job, desktop=station.path)
        child.resume()
        state = wait_json(output)
        assert state == {"desktop": station.name, "station": station.station, "receivingInput": False}
        assert job.terminate([child], timeout=3)
        assert desktop_state() == original
    finally:
        job.close()
        if child:
            child.close()
        station.close()
