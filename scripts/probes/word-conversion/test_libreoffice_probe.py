"""Real child-process checks of the standalone conversion proof; no Office launch."""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from owned_process import Process

PROBE = Path(__file__).with_name("libreoffice_probe.py")
COMMAND = [os.environ["PCMRP_PROOF_EXE"]] if "PCMRP_PROOF_EXE" in os.environ else [sys.executable, str(PROBE)]


def run_fixture(folder, mode="success", seconds=10):
    run = subprocess.run(
        [*COMMAND, "fixture", str(folder), "--case", mode, "--seconds", str(seconds)],
        capture_output=True,
        text=True,
        timeout=seconds + 15,
        check=False,
    )
    assert (folder / "result.json").exists(), run.stderr
    return run, json.loads((folder / "result.json").read_text(encoding="utf-8"))


def test_synthetic_conversion_retains_input_and_validates_output_after_job_exit(tmp_path):
    run, result = run_fixture(tmp_path / "run")
    assert run.returncode == 0
    assert result["outcome"] == "passed"
    assert result["cleanupVerified"] is True
    assert result["conversion"]["activeProcesses"] == 0
    assert result["conversion"]["exitCode"] == 0
    assert result["pdf"]["pages"] == 1
    assert result["pdf"]["text"] == "PCMRP synthetic startup. No production information."
    assert (tmp_path / "run" / "input.docx").is_file()


@pytest.mark.parametrize("case", ["nonzero", "invalid-pdf", "wrong-text", "missing-pdf", "hang", "orphan"])
def test_failed_conversion_is_rejected_and_all_owned_processes_exit(tmp_path, case):
    run, result = run_fixture(tmp_path / case, case, seconds=3)
    assert run.returncode == 1
    assert result["outcome"] == "failed"
    assert result["cleanupVerified"] is True
    assert result["conversion"]["activeProcesses"] == 0
    assert "pdf" not in result
    if case in {"hang", "orphan"}:
        assert result["conversion"]["outcome"] == "timeout"
        assert result["elapsedSeconds"] < 13


def test_run_prepares_exact_migration_seed_and_preserves_parent_environment(tmp_path):
    before = dict(os.environ)
    folder = tmp_path / "run with spaces # 9"
    _, result = run_fixture(folder)
    request = json.loads((folder / "request.json").read_text(encoding="utf-8"))
    child = json.loads((folder / "child-environment.json").read_text(encoding="utf-8"))
    assert child["migrationDisabled"] == "1"
    assert Path(child["temp"]) == folder / "temp"
    assert request["profileUrl"].endswith("run%20with%20spaces%20%23%209/profile")
    assert request["rendererAdmission"] == "disabled-pending-installation-review"
    from xml.etree import ElementTree

    seed = ElementTree.parse(folder / "profile" / "user" / "registrymodifications.xcu")
    item = seed.getroot().find("item")
    assert item.attrib["{http://openoffice.org/2001/registry}path"] == "/org.openoffice.Setup/Office"
    assert item.find("prop/value").text == "true"
    graphics = seed.getroot().findall("item")[1]
    assert graphics.attrib["{http://openoffice.org/2001/registry}path"] == "/org.openoffice.Office.Common/Misc"
    assert graphics.find("prop").attrib["{http://openoffice.org/2001/registry}name"] == "UseOpenCL"
    assert graphics.find("prop/value").text == "false"
    updater = seed.getroot().findall("item")[2]
    assert updater.attrib["{http://openoffice.org/2001/registry}path"] == "/org.openoffice.Office.Update/Update"
    assert updater.find("prop").attrib["{http://openoffice.org/2001/registry}name"] == "Enabled"
    assert updater.find("prop/value").text == "false"
    assert result["inputPreserved"] is True
    assert dict(os.environ) == before


def test_restarted_synthetic_descendant_finishes_before_success(tmp_path):
    _, result = run_fixture(tmp_path / "restart", "restart")
    assert result["outcome"] == "passed"
    assert (tmp_path / "restart" / "descendant.json").is_file()


def test_supervisor_death_stops_descendant_but_preserves_unrelated_process(tmp_path):
    folder = tmp_path / "crash"
    unrelated = subprocess.Popen(
        [sys.executable, "-c", "import time;time.sleep(60)"], creationflags=subprocess.CREATE_NO_WINDOW
    )
    supervisor = subprocess.Popen(
        [*COMMAND, "fixture", str(folder), "--case", "orphan", "--seconds", "30"],
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    observed = None
    try:
        deadline = time.monotonic() + 10
        receipt = folder / "descendant.json"
        while not receipt.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        value = json.loads(receipt.read_text(encoding="utf-8"))
        observed = Process.observe(value["pid"])
        assert observed.creation == value["creation"]
        assert observed.alive
        supervisor.terminate()  # Exact Popen creation handle, never name/PID search.
        supervisor.wait(timeout=5)
        deadline = time.monotonic() + 5
        while observed.alive and time.monotonic() < deadline:
            time.sleep(0.02)
        assert not observed.alive
        assert unrelated.poll() is None
        assert not (folder / "result.json").exists()
    finally:
        if supervisor.poll() is None:
            supervisor.terminate()
            supervisor.wait(timeout=5)
        unrelated.terminate()
        unrelated.wait(timeout=5)
        if observed:
            observed.close()


def test_existing_run_is_refused_without_overwriting_evidence(tmp_path):
    folder = tmp_path / "existing"
    run_fixture(folder)
    original = (folder / "result.json").read_bytes()
    repeated = subprocess.run([*COMMAND, "fixture", str(folder)], capture_output=True, timeout=15, check=False)
    assert repeated.returncode != 0
    assert (folder / "result.json").read_bytes() == original


@pytest.mark.parametrize("override", ["URE_BOOTSTRAP", "SC_FORCE_CALCULATION", "LIBO_UPDATER_TEST_UPDATE_CHECK"])
def test_conflicting_bootstrap_environment_prevents_any_child(tmp_path, override):
    folder = tmp_path / "override"
    run = subprocess.run(
        [*COMMAND, "fixture", str(folder)],
        env=dict(os.environ, **{override: "synthetic-override"}),
        capture_output=True,
        timeout=15,
        check=False,
    )
    assert run.returncode != 0
    assert not (folder / "conversion-started.json").exists()


def test_dangling_junction_does_not_redirect_preparation(tmp_path):
    link = tmp_path / "junction"
    target = tmp_path / "missing-target"
    junction = subprocess.run(
        ["cmd.exe", "/d", "/c", "mklink", "/J", str(link), str(target)],
        capture_output=True,
        timeout=10,
        check=False,
    )
    assert junction.returncode == 0, junction.stderr
    run = subprocess.run([*COMMAND, "prepare", str(link)], capture_output=True, timeout=15, check=False)
    assert run.returncode != 0
    assert not target.exists()


def test_direct_worker_invocation_cannot_overwrite_retained_output(tmp_path):
    folder = tmp_path / "retained"
    run_fixture(folder)
    original = (folder / "out/input.pdf").read_bytes()
    run = subprocess.run(
        [*COMMAND, "synthetic-child", str(folder), "--case", "invalid-pdf"],
        capture_output=True,
        timeout=15,
        check=False,
    )
    assert run.returncode != 0
    assert (folder / "out/input.pdf").read_bytes() == original


def test_wrong_page_geometry_is_not_accepted_as_conversion(tmp_path):
    run, result = run_fixture(tmp_path / "wrong-page", "wrong-page")
    assert run.returncode == 1
    assert result["outcome"] == "failed"
    assert result["cleanupVerified"] is True
    assert "pdf" not in result


def test_conversion_input_explicitly_sets_letter_page_and_arial(tmp_path):
    from docx import Document

    folder = tmp_path / "letter-input"
    run = subprocess.run([*COMMAND, "prepare", str(folder)], capture_output=True, timeout=15, check=False)
    assert run.returncode == 0
    document = Document(folder / "input.docx")
    assert document.sections[0].page_width.inches == 8.5
    assert document.sections[0].page_height.inches == 11
    assert document.paragraphs[0].runs[0].font.name == "Arial"
    assert document.paragraphs[0].runs[0].font.size.pt == 12


def test_live_conversion_refuses_unreviewed_installation_before_launch(tmp_path):
    folder = tmp_path / "unreviewed"
    admission = tmp_path / "admission.json"
    admission.write_text('{"build":"unreviewed"}', encoding="utf-8")
    run = subprocess.run(
        [*COMMAND, "live", str(folder), "--admission", str(admission), "--admission-sha256", "0" * 64],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert run.returncode != 0
    assert "Installation admission digest does not match" in run.stderr
    assert not (folder / "conversion-started.json").exists()


def test_direct_renderer_invocation_cannot_start_an_office_process(tmp_path):
    folder = tmp_path / "not-supervised"
    run = subprocess.run([*COMMAND, "renderer", str(folder)], capture_output=True, text=True, timeout=15, check=False)
    assert run.returncode != 0
    assert "Internal helper requires a supervisor launch" in run.stderr
    assert not folder.exists()


def test_prepared_nested_helper_preserves_its_migration_guard(tmp_path):
    run, result = run_fixture(tmp_path / "nested", "nested-environment")
    assert run.returncode == 0
    assert result["outcome"] == "passed"
    environment = json.loads((tmp_path / "nested/child-environment.json").read_text(encoding="utf-8"))
    assert environment["migrationDisabled"] == "1"
    assert environment["nestedGuardAccepted"] is True


def test_renderer_tree_accepts_one_system_console_host_but_rejects_restarts_and_unknowns(tmp_path):
    from libreoffice_live import verify_renderer_processes

    root = tmp_path / "installed"
    console = tmp_path / "system/conhost.exe"
    rows = [{"image": str(path)} for path in (root / "program/soffice.com", console, root / "program/soffice.bin")]
    verify_renderer_processes(rows, 3, root, console, complete=True)
    with pytest.raises(RuntimeError, match="Unexpected renderer"):
        verify_renderer_processes(rows + [{"image": str(root / "program/soffice.bin")}], 4, root, console)
    with pytest.raises(RuntimeError, match="Unexpected renderer"):
        verify_renderer_processes([rows[0], {"image": str(root / "conhost.exe")}, rows[2]], 3, root, console)
    with pytest.raises(RuntimeError, match="Incomplete renderer"):
        verify_renderer_processes(rows[:2], 3, root, console, complete=True)


def test_renderer_allows_only_one_proven_normal_restart(tmp_path):
    from libreoffice_live import verify_renderer_processes

    root = tmp_path / "installed"
    console = tmp_path / "system/conhost.exe"
    binary = str(root / "program/soffice.bin")
    rows = [
        {"image": str(root / "program/soffice.com")},
        {"image": str(console)},
        {"image": binary, "creation": 100, "exitCode": 81},
        {"image": binary, "creation": 200, "exitCode": 0},
    ]
    verify_renderer_processes(rows, 4, root, console, complete=True)
    # Enumeration order is not process creation order.
    verify_renderer_processes(list(reversed(rows)), 4, root, console, complete=True)
    for exit_code in (None, 0, 79):
        changed = [*rows[:2], dict(rows[2], exitCode=exit_code), rows[3]]
        with pytest.raises(RuntimeError, match="Unexpected renderer"):
            verify_renderer_processes(changed, 4, root, console)
    with pytest.raises(RuntimeError, match="Unexpected renderer"):
        verify_renderer_processes(rows + [dict(rows[3], creation=300)], 5, root, console)


def test_damaged_profile_does_not_erase_timeout_cleanup_evidence(tmp_path, monkeypatch):
    import libreoffice_live
    import libreoffice_probe

    monkeypatch.setattr(libreoffice_live, "admit_installation", lambda *_: {"root": str(tmp_path)})
    monkeypatch.setattr(libreoffice_live, "verify_profile_path", lambda *_: None)
    monkeypatch.setattr(libreoffice_live, "personal_profile_presence", lambda: {"LibreOffice": False})

    def timed_out(_command, folder, _stage, _deadline):
        (folder / "profile/user/registrymodifications.xcu").write_bytes(b"<interrupted")
        return {"outcome": "timeout", "cleanupVerified": True, "activeProcesses": 0}

    monkeypatch.setattr(libreoffice_probe, "run_owned", timed_out)
    folder = tmp_path / "damaged"
    assert libreoffice_live.supervise(folder, 1, None, None) == 1
    result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
    assert result["conversion"]["outcome"] == "timeout"
    assert result["cleanupVerified"] is True
    assert result["migrationCompleted"] is False
    assert result["readbackErrors"]


def test_long_live_profile_is_rejected_before_preparation_or_launch(tmp_path, monkeypatch):
    import libreoffice_live

    monkeypatch.setattr(libreoffice_live, "admit_installation", lambda *_: {"root": str(tmp_path)})
    folder = tmp_path / ("long" * 40)
    with pytest.raises(ValueError, match="shorter new run directory"):
        libreoffice_live.supervise(folder, 120, None, None)
    assert not folder.exists()


def test_profile_cap_measures_resolved_windows_path(monkeypatch):
    from libreoffice_live import verify_profile_path

    short = Path("C:/SHORT/run")
    expanded = Path("C:/") / ("expanded-parent-" * 10) / "run"
    original_resolve = Path.resolve
    monkeypatch.setattr(
        Path,
        "resolve",
        lambda path, *args, **kwargs: expanded if path == short else original_resolve(path, *args, **kwargs),
    )
    with pytest.raises(ValueError, match="shorter new run directory"):
        verify_profile_path(short)
