"""One contained worker retains sequential content/renderer/validation gates."""

import json
import subprocess
import sys
import time
from pathlib import Path

import checklist_native
import checklist_probe
import pytest
from libreoffice_probe import prepare, run_owned


def setup_workflow(tmp_path, monkeypatch, fail=None):
    (tmp_path / "live-admission.json").write_text(json.dumps({"deadline": time.monotonic() + 20}))
    calls = []

    def prepare(folder):
        calls.append("preparation")
        if fail == "preparation":
            raise ValueError("Rejected content")

    def render(folder):
        assert calls == ["preparation"]
        calls.append("rendering")
        return 1 if fail == "rendering" else 0

    def validate(folder):
        assert calls == ["preparation", "rendering"]
        calls.append("validation")
        if fail == "validation":
            raise ValueError("Rejected PDF")

    monkeypatch.setattr(checklist_probe, "prepare_content", prepare)
    monkeypatch.setattr(checklist_native, "render", render)
    monkeypatch.setattr(checklist_probe, "validate_content_pdf", validate)
    return calls


def test_workflow_completes_in_order_without_claiming_worker_exit(tmp_path, monkeypatch):
    calls = setup_workflow(tmp_path, monkeypatch)
    assert checklist_probe.run_content_workflow(tmp_path) == 0
    result = json.loads((tmp_path / "workflow-result.json").read_text())
    assert result["outcome"] == "completed"
    assert calls == ["preparation", "rendering", "validation"]
    assert list(result["phases"]) == calls
    assert all(phase["outcome"] == "completed" for phase in result["phases"].values())
    assert "cleanupVerified" not in result and "exitCode" not in result


@pytest.mark.parametrize("stage", ["preparation", "rendering", "validation"])
def test_workflow_stops_at_failed_stage_and_retains_phase_evidence(tmp_path, monkeypatch, stage):
    calls = setup_workflow(tmp_path, monkeypatch, stage)
    if stage == "rendering":
        assert checklist_probe.run_content_workflow(tmp_path) == 1
    else:
        with pytest.raises(ValueError, match="Rejected"):
            checklist_probe.run_content_workflow(tmp_path)
    result = json.loads((tmp_path / "workflow-result.json").read_text())
    assert result["outcome"] == "failed"
    assert result["phases"][stage]["outcome"] == "failed"
    assert calls[-1] == stage
    assert "pdf" not in result and not (tmp_path / "validated.json").exists()


def test_expired_total_deadline_prevents_next_parser(tmp_path, monkeypatch):
    calls = setup_workflow(tmp_path, monkeypatch)
    (tmp_path / "live-admission.json").write_text(json.dumps({"deadline": 0}))
    with pytest.raises(TimeoutError, match="deadline"):
        checklist_probe.run_content_workflow(tmp_path)
    assert not calls


def test_expired_deadline_after_rendering_prevents_pdf_validation(tmp_path, monkeypatch):
    calls = setup_workflow(tmp_path, monkeypatch)
    now = [0]
    monkeypatch.setattr(checklist_probe.time, "monotonic", lambda: now[0])
    (tmp_path / "live-admission.json").write_text(json.dumps({"deadline": 5}))

    def render(folder):
        calls.append("rendering")
        now[0] = 6
        return 0

    monkeypatch.setattr(checklist_native, "render", render)
    with pytest.raises(TimeoutError, match="deadline"):
        checklist_probe.run_content_workflow(tmp_path)
    assert calls == ["preparation", "rendering"]


@pytest.mark.parametrize(
    ("outcome", "clean", "workflow"),
    [
        ("exited", True, "completed"),
        ("timeout", True, "completed"),
        ("cancelled", True, "completed"),
        ("nonzero", True, "completed"),
        ("exited", False, "completed"),
        ("exited", True, "failed"),
        ("exited", True, None),
    ],
)
def test_supervisor_requires_worker_exit_cleanup_and_complete_workflow(tmp_path, monkeypatch, outcome, clean, workflow):
    folder = tmp_path / "run"
    monkeypatch.setattr(checklist_probe, "admit_installation", lambda *args: {"root": str(tmp_path)})
    monkeypatch.setattr(checklist_probe, "verify_profile_path", lambda *args: None)
    monkeypatch.setattr(checklist_probe, "personal_profile_presence", lambda: {})
    calls = []

    def worker(command, work, stage, deadline, cancel_when):
        calls.append(command)
        assert command[-2:] == ["workflow", str(folder)]
        assert work == folder and stage == "conversion" and deadline > time.monotonic()
        assert cancel_when() is False
        (folder / "controller").mkdir()
        (folder / "controller/loaded.json").write_text("{}")
        assert cancel_when() is True
        checklist_probe.prepare_content(folder)
        (folder / "validated.json").write_text(json.dumps({"synthetic": True}))
        if workflow:
            (folder / "workflow-result.json").write_text(json.dumps({"outcome": workflow}))
        return {"outcome": outcome, "cleanupVerified": clean}

    monkeypatch.setattr(checklist_probe, "run_owned", worker)
    expected = outcome == "exited" and clean and workflow == "completed"
    assert checklist_probe.supervise(folder, 20, None, None, "cancel") == (0 if expected else 1)
    result = json.loads((folder / "result.json").read_text())
    assert len(calls) == 1
    assert ("pdf" in result) is expected
    assert (result["outcome"] == "passed") is expected
    assert result["published"] is False
    assert result["inputPreserved"] and result["filledInputPreserved"]


@pytest.mark.parametrize("phase", ["preparation", "rendering", "validation"])
@pytest.mark.parametrize("stop", ["timeout", "cancelled"])
def test_blocked_phase_remains_inside_owned_worker_deadline_and_cancellation(tmp_path, phase, stop):
    folder = prepare(tmp_path / "run", "synthetic-workflow", 5)
    deadline = time.monotonic() + (5 if stop == "timeout" else 20)
    (folder / "live-admission.json").write_text(json.dumps({"deadline": deadline}))
    script = tmp_path / "workflow_fixture.py"
    # Only inert stand-ins run in this real Job-owned child; no Office is launched.
    script.write_text(
        "import sys,time\nfrom pathlib import Path\n"
        f"sys.path.insert(0, {str(Path(checklist_probe.__file__).parent)!r})\n"
        "import checklist_probe,checklist_native\nfrom libreoffice_probe import claim_helper\n"
        "folder=Path(sys.argv[1]); claim_helper(folder,sys.argv[3])\n"
        "def phase(name):\n"
        f"    if name == {phase!r}:\n"
        "        (folder/'blocked').write_text(name); time.sleep(60)\n"
        "    return 0\n"
        "checklist_probe.prepare_content=lambda folder:phase('preparation')\n"
        "checklist_native.render=lambda folder:phase('rendering')\n"
        "checklist_probe.validate_content_pdf=lambda folder:phase('validation')\n"
        "raise SystemExit(checklist_probe.run_content_workflow(folder))\n"
    )
    result = run_owned(
        [sys.executable, str(script), str(folder)],
        folder,
        "conversion",
        deadline,
        cancel_when=(lambda: (folder / "blocked").exists()) if stop == "cancelled" else None,
    )
    assert (folder / "blocked").read_text() == phase
    assert result["outcome"] == stop
    assert result["cleanupVerified"] and result["activeProcesses"] == 0
    assert not (folder / "workflow-result.json").exists()
    assert not (folder / "validated.json").exists()


def test_direct_workflow_cli_without_owned_launch_is_rejected(tmp_path):
    run = subprocess.run(
        [sys.executable, checklist_probe.__file__, "workflow", str(tmp_path)],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert run.returncode != 0
    assert not (tmp_path / "prepared.json").exists()
    assert not (tmp_path / "workflow-result.json").exists()
