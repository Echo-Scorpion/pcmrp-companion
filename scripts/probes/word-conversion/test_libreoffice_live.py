"""Explicitly opted-in actual-renderer acceptance; no production documents.

Requires a reviewed admission and a fresh retained evidence directory. Ordinary
unit runs skip these cases. Unsaved document preservation is a separate witness.
"""

import os
import sys
import time
from pathlib import Path

import pytest
from libreoffice_probe import publish
from libreoffice_witness import observe_members, receipt, supervisor_fault_target
from owned_process import CreationCleanupUnverified, Job, checked, create_suspended, kernel

ENABLED = all(
    os.environ.get(name) for name in ("PCMRP_PROOF_LIVE_ROOT", "PCMRP_PROOF_ADMISSION", "PCMRP_PROOF_ADMISSION_SHA256")
)
pytestmark = pytest.mark.skipif(not ENABLED, reason="Actual installed-renderer acceptance requires explicit admission")


@pytest.mark.parametrize("case", ["timeout", "parent-death", "success"])
def test_actual_renderer_failure_cleanup_and_fresh_recovery(case):
    root = Path(os.environ["PCMRP_PROOF_LIVE_ROOT"]).resolve()
    root.mkdir(exist_ok=True)
    folder = root / case
    assert not folder.exists(), "Never overwrite retained live evidence"
    probe = Path(__file__).with_name("libreoffice_probe.py").resolve()
    frozen = os.environ.get("PCMRP_PROOF_EXE")
    command = [frozen] if frozen else [sys.executable, str(probe)]
    job = Job()
    runner = None
    fault = None
    observed = {}
    result = {"case": case, "outcome": "failed", "scope": "actual inert renderer only; no unsaved-session claim"}
    # Admission hashing precedes the renderer's own 120-second deadline.
    deadline = time.monotonic() + 180
    injected = False
    fault_deadline = deadline
    try:
        runner = create_suspended(
            [
                *command,
                "live",
                str(folder),
                "--admission",
                os.environ["PCMRP_PROOF_ADMISSION"],
                "--admission-sha256",
                os.environ["PCMRP_PROOF_ADMISSION_SHA256"],
                "--seconds",
                "2" if case == "timeout" else "120",
            ],
            job=job,
            environment=dict(os.environ),
            cwd=root,
        )
        runner.resume()
        while runner.alive or job.active or any(value.process.alive for value in observed.values()):
            observe_members(job, observed, deadline=deadline)
            assert time.monotonic() < deadline, "Actual acceptance runner exceeded its bound"
            if (
                case == "parent-death"
                and not injected
                and any(value.process.alive and Path(value.image).name == "soffice.bin" for value in observed.values())
            ):
                image = Path(frozen).resolve() if frozen else Path(sys._base_executable).resolve()
                fault = supervisor_fault_target(folder, job, image)
                result["faultTarget"] = {"pid": fault.pid, "creation": fault.creation, "image": fault.image_path}
                checked(kernel.TerminateProcess(fault.handle, 87))
                injected = True
                fault_deadline = time.monotonic() + 10
            assert time.monotonic() < fault_deadline, "Descendants survived actual supervisor death"
            time.sleep(0.02)
        result["emptyBeforeFinalizer"] = job.active == 0
        result["processes"] = [value.record() for value in observed.values()]
        assert any(Path(value.image).name == "soffice.bin" for value in observed.values()), "Actual renderer not seen"
        assert all(not value.process.alive for value in observed.values())
        conversion = receipt(folder / "result.json")
        result["conversion"] = conversion
        if case == "parent-death":
            assert injected and fault is not None and not fault.alive and fault.exit_code == 87
            assert conversion is None, "Dead supervisor must not report completed acceptance"
        else:
            assert conversion and conversion["cleanupVerified"]
            assert conversion["inputPreserved"] and conversion["personalProfilesAbsent"]
            if case == "timeout":
                assert conversion["conversion"]["outcome"] == "timeout"
                assert conversion["elapsedSeconds"] < 12
                assert "pdf" not in conversion
            else:
                assert conversion["outcome"] == "passed"
        result["outcome"] = "passed"
    except CreationCleanupUnverified as error:
        runner = error.process
        result["error"] = str(error)
        raise
    except BaseException as error:
        result["error"] = str(error)
        raise
    finally:
        retained = [
            *(value.process for value in observed.values()),
            *([runner] if runner else []),
            *([fault] if fault else []),
        ]
        result["cleanup"] = job.finalize(retained, timeout=10)
        for process in [*(value.process for value in observed.values()), *([fault] if fault else [])]:
            try:
                process.close()
            except BaseException as error:
                result["cleanup"]["cleanupErrors"].append(str(error))
                result["cleanup"]["cleanupVerified"] = False
        if not result["cleanup"]["cleanupVerified"]:
            result["outcome"] = "failed"
        publish(root / f"{case}-acceptance.json", result)
    assert result["cleanup"]["cleanupVerified"]


def test_witness_owner_death_closes_its_synthetic_model_and_all_children():
    root = Path(os.environ["PCMRP_PROOF_LIVE_ROOT"]).resolve()
    root.mkdir(exist_ok=True)
    folder = root / "c"
    assert not folder.exists(), "Never overwrite retained live evidence"
    witness = Path(__file__).with_name("libreoffice_witness.py").resolve()
    job = Job()
    runner = None
    fault = None
    observed = {}
    result = {"outcome": "failed", "scope": "coordinator-death cleanup of owned synthetic Writer only"}
    deadline = time.monotonic() + 180
    try:
        runner = create_suspended(
            [
                sys.executable,
                str(witness),
                str(folder),
                "--admission",
                os.environ["PCMRP_PROOF_ADMISSION"],
                "--admission-sha256",
                os.environ["PCMRP_PROOF_ADMISSION_SHA256"],
            ],
            job=job,
            environment=dict(os.environ),
            cwd=root,
        )
        runner.resume()
        ready = None
        while not ready:
            observe_members(job, observed, deadline=deadline)
            assert runner.alive and time.monotonic() < deadline, "Witness did not become ready"
            ready = receipt(folder / "controller/controller-ready.json")
            time.sleep(0.02)
        assert ready["observation"]["visible"] and ready["observation"]["modified"]
        assert not ready["observation"]["url"]
        result["before"] = ready["observation"]
        fault = supervisor_fault_target(folder, job, Path(sys._base_executable).resolve())
        result["faultTarget"] = {"pid": fault.pid, "creation": fault.creation}
        checked(kernel.TerminateProcess(fault.handle, 87))
        deadline = time.monotonic() + 10
        while runner.alive or job.active or any(value.process.alive for value in observed.values()):
            observe_members(job, observed, deadline=deadline)
            assert time.monotonic() < deadline, "Synthetic process survived coordinator death"
            time.sleep(0.02)
        assert not fault.alive and fault.exit_code == 87
        assert not (folder / "witness-result.json").exists()
        result["emptyBeforeFinalizer"] = job.active == 0
        result["processes"] = [value.record() for value in observed.values()]
        result["outcome"] = "passed"
    except CreationCleanupUnverified as error:
        runner = error.process
        result["error"] = str(error)
        raise
    except BaseException as error:
        result["error"] = str(error)
        raise
    finally:
        retained = [
            *(value.process for value in observed.values()),
            *([runner] if runner else []),
            *([fault] if fault else []),
        ]
        result["cleanup"] = job.finalize(retained, timeout=10)
        if not result["cleanup"]["cleanupVerified"]:
            result["outcome"] = "failed"
        publish(root / "coordinator-death-acceptance.json", result)
    assert result["cleanup"]["cleanupVerified"]
