"""Ownership rejection and immutable event regressions; no Word is launched."""

import ctypes
import hashlib
import io
import json
import zipfile
from types import SimpleNamespace

import pytest
import word_attachment
import word_probe
from word_probe import publish


@pytest.fixture
def allow_disabled_probe(monkeypatch):
    """Reach the historical code only in tests that mock every process launch."""
    monkeypatch.setattr(word_probe, "require_safe_mode_experiment", lambda _experiment: None)


def test_startup_document_is_minimal_inert_and_readable():
    from docx import Document

    content = word_probe.bootstrap_bytes()
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        assert set(archive.namelist()) == {"[Content_Types].xml", "_rels/.rels", "word/document.xml"}
        assert b'TargetMode="External"' not in archive.read("_rels/.rels")
    assert [item.text for item in Document(io.BytesIO(content)).paragraphs] == [word_probe.BOOTSTRAP_TEXT]
    assert word_probe.bootstrap_bytes() == content


@pytest.mark.parametrize("suffix", [b"altered", b"", b"\x00"])
def test_worker_rejects_changed_bootstrap_before_word_launch(monkeypatch, tmp_path, suffix, allow_disabled_probe):
    publish(tmp_path / "request.json", {"experiment": word_probe.EXPERIMENT})
    content = word_probe.bootstrap_bytes()
    (tmp_path / "bootstrap.docx").write_bytes(content + suffix if suffix else content[:-1])
    monkeypatch.setattr(
        word_probe, "create_suspended", lambda *_a, **_k: pytest.fail("Changed bootstrap launched Word")
    )
    with pytest.raises(RuntimeError, match="fixed inert bootstrap"):
        word_probe.worker(tmp_path, experiment=word_probe.EXPERIMENT)


@pytest.mark.parametrize("count,has_path", [(0, False), (2, False), (1, True), (1, False)])
def test_worker_preserves_every_unrecognized_bootstrap(monkeypatch, tmp_path, count, has_path, allow_disabled_probe):
    import pythoncom

    class WorkerHeld(BaseException):
        pass

    def hold(_seconds):
        raise WorkerHeld()

    def forbidden(*_args, **_kwargs):
        pytest.fail("Unrecognized document reached a Word mutation")

    bootstrap = SimpleNamespace(
        Path=str(tmp_path) if has_path else "",
        FullName=str(tmp_path / "unknown.docx"),
        Content=SimpleNamespace(Text="Unrecognized unsaved content"),
        Close=forbidden,
    )
    application = SimpleNamespace(
        Documents=SimpleNamespace(Count=count, Item=lambda _index: bootstrap, Add=forbidden, Open=forbidden)
    )
    word = SimpleNamespace(pid=12, creation=34, resume=lambda: None, close=lambda: None)
    (tmp_path / "bootstrap.docx").write_bytes(word_probe.bootstrap_bytes())
    publish(
        tmp_path / "request.json",
        {"wordExe": "synthetic.exe", "desktop": "test\\desktop", "fault": "none", "experiment": "safe-bootstrap-v2"},
    )
    publish(tmp_path / "ack.json", {"pid": word.pid, "creation": word.creation})
    monkeypatch.setattr(
        word_probe, "desktop_state", lambda: {"station": "test", "desktop": "desktop", "receivingInput": False}
    )
    monkeypatch.setattr(word_probe.faulthandler, "enable", lambda **_kwargs: None)

    def launch(command):
        assert command == ["synthetic.exe", "/safe", str(tmp_path / "bootstrap.docx")]
        return word

    monkeypatch.setattr(word_probe, "create_suspended", launch)
    monkeypatch.setattr(word_attachment, "find_document_window", lambda *_args: 1)
    monkeypatch.setattr(word_attachment, "attach_owned_window", lambda *_args: (None, application))
    monkeypatch.setattr(pythoncom, "CoInitializeEx", lambda _mode: None)
    monkeypatch.setattr(pythoncom, "CoUninitialize", lambda: None)
    monkeypatch.setattr(word_probe.time, "sleep", hold)
    with pytest.raises(WorkerHeld):
        word_probe.worker(tmp_path, experiment="safe-bootstrap-v2")
    stages = [json.loads(path.read_text())["stage"] for path in sorted(tmp_path.glob("event-*.json"))]
    assert "preservation-required" in stages
    assert "bootstrap-verified" not in stages
    assert "opening" not in stages


def test_foreign_hwnd_is_rejected_before_com_attachment(monkeypatch):
    monkeypatch.setattr(word_attachment, "window_pid", lambda _hwnd: 200)

    def forbidden_library_load(*_args, **_kwargs):
        pytest.fail("Foreign HWND reached COM attachment")

    monkeypatch.setattr(word_attachment.c, "WinDLL", forbidden_library_load)
    with pytest.raises(RuntimeError, match="retained Word process"):
        word_attachment.attach_owned_window(1000, SimpleNamespace(pid=100, alive=True))


def test_exited_process_is_rejected_before_window_lookup(monkeypatch):
    monkeypatch.setattr(word_attachment, "window_pid", lambda _hwnd: pytest.fail("Stale process reached HWND lookup"))
    with pytest.raises(RuntimeError, match="retained Word process"):
        word_attachment.attach_owned_window(1000, SimpleNamespace(pid=100, alive=False))


def test_later_event_does_not_replace_a_file_held_by_reader(tmp_path):
    first, second = tmp_path / "event-000.json", tmp_path / "event-001.json"
    publish(first, {"stage": "starting"})
    with first.open("rb") as reader:
        publish(second, {"stage": "finished"})
        assert json.load(reader) == {"stage": "starting"}
        with pytest.raises(FileExistsError):
            publish(first, {"stage": "overwritten"})
    assert json.loads(second.read_text()) == {"stage": "finished"}


def fake_supervision(monkeypatch, folder, *, exit_code=0, resume_error=False, termination_error=False):
    monkeypatch.setattr(word_probe, "require_safe_mode_experiment", lambda _experiment: None)
    calls = []
    word = SimpleNamespace(pid=200, creation=300, alive=True, close=lambda: calls.append("word-close"))

    class Helper:
        handle = 123

        def resume(self):
            if resume_error:
                raise RuntimeError("Injected helper resume failure")
            publish(
                folder / "event-000.json",
                {
                    "stage": "word-suspended",
                    "pid": word.pid,
                    "creation": word.creation,
                    "launchSwitch": "/safe",
                    "bootstrapSha256": hashlib.sha256(word_probe.bootstrap_bytes()).hexdigest(),
                },
            )
            publish(folder / "event-001.json", {"stage": "bootstrap-verified"})
            publish(folder / "event-002.json", {"stage": "finished"})

        @property
        def alive(self):
            word.alive = False
            return False

        def close(self):
            calls.append("helper-close")

    helper = Helper()

    class FakeJob:
        active = 0

        def contains(self, _process):
            return True

        def terminate(self, processes, timeout):
            calls.append(("terminate", list(processes)))
            if termination_error:
                raise OSError("Injected termination/readback failure")
            return all(not process.alive for process in processes)

        def close(self):
            calls.append("job-close")

    job = FakeJob()

    def query_exit(_handle, output):
        ctypes.cast(output, ctypes.POINTER(ctypes.c_ulong)).contents.value = exit_code
        return True

    monkeypatch.setattr(word_probe, "verify_ready", lambda _folder: {"desktopPath": "synthetic\\desktop"})
    monkeypatch.setattr(word_probe, "executable", lambda: folder / "synthetic-word.exe")
    monkeypatch.setattr(word_probe, "desktop_state", lambda: {"synthetic": True})
    monkeypatch.setattr(word_probe, "Job", lambda: job)
    monkeypatch.setattr(word_probe, "create_suspended", lambda *_args, **_kwargs: helper)
    monkeypatch.setattr(word_probe, "Process", SimpleNamespace(observe=lambda _pid: word))
    monkeypatch.setattr(word_probe, "kernel", SimpleNamespace(GetExitCodeProcess=query_exit))
    return calls, job, helper, word


def test_finished_event_with_nonzero_exit_cannot_verify_pdf(monkeypatch, tmp_path):
    import pypdf

    folder = tmp_path / "run"
    fake_supervision(monkeypatch, folder, exit_code=5)
    monkeypatch.setattr(
        pypdf,
        "PdfReader",
        lambda _path: SimpleNamespace(pages=[SimpleNamespace(extract_text=lambda: "PROOF-140 INERT-FIXTURE")]),
    )
    result = word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert result["outcome"] == "invalid-worker-completion"
    assert result["helperExitBeforeCleanup"] == 5
    assert result["cleanupVerified"]
    assert "syntheticPdfVerified" not in result


def test_termination_error_preserves_evidence_and_handles(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, job, helper, word = fake_supervision(monkeypatch, folder, termination_error=True)
    with pytest.raises(Exception) as raised:
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert calls == [("terminate", [helper, word])]
    assert isinstance(raised.value, word_probe.CleanupUnverified)
    assert raised.value.job is job
    assert raised.value.processes == [helper, word]
    result = json.loads((folder / "result.json").read_text())
    assert not result["cleanupVerified"]
    assert result["cleanupError"]["errorType"] == "OSError"


def test_failed_creation_process_is_included_in_cleanup_observation(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, job, _helper, word = fake_supervision(monkeypatch, folder)

    def failed_creation(*_args, **_kwargs):
        raise word_probe.CreationCleanupUnverified(word)

    monkeypatch.setattr(word_probe, "create_suspended", failed_creation)
    with pytest.raises(Exception) as raised:
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert calls == [("terminate", [word])]
    assert isinstance(raised.value, word_probe.CleanupUnverified)
    assert raised.value.job is job
    assert raised.value.processes == [word]
    result = json.loads((folder / "supervisor-failure.json").read_text())
    assert not result["cleanupVerified"]


def test_unexpected_document_preserves_word_instead_of_terminating(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, job, helper, _word = fake_supervision(monkeypatch, folder)

    def request_preservation():
        publish(folder / "event-000.json", {"stage": "preservation-required"})

    monkeypatch.setattr(helper, "resume", request_preservation)
    with pytest.raises(word_probe.CleanupUnverified) as raised:
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert raised.value.job is job
    assert raised.value.processes == [helper]
    assert calls == []
    assert raised.value.result["outcome"] == "preservation-required"
    assert not raised.value.result["terminationRequested"]


def test_preservation_receipt_failure_cannot_terminate_word(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, job, helper, _word = fake_supervision(monkeypatch, folder)

    def request_preservation():
        publish(folder / "event-000.json", {"stage": "preservation-required"})

    def receipt_failure(path, value):
        if path.name == "result.json":
            raise PermissionError("Injected receipt sharing violation")
        publish(path, value)

    monkeypatch.setattr(helper, "resume", request_preservation)
    monkeypatch.setattr(word_probe, "publish", receipt_failure)
    with pytest.raises(word_probe.CleanupUnverified) as raised:
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert calls == []
    assert raised.value.job is job
    assert raised.value.result["terminationRequested"] is False


def test_exit_before_bootstrap_classification_does_not_allow_termination(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, job, helper, _word = fake_supervision(monkeypatch, folder)
    job.active = 1
    monkeypatch.setattr(helper, "resume", lambda: None)
    with pytest.raises(word_probe.CleanupUnverified) as raised:
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert calls == []
    assert raised.value.result["terminationRequested"] is False


@pytest.mark.parametrize("entrypoint", ["run", "worker"])
@pytest.mark.parametrize("experiment", [None, word_probe.EXPERIMENT])
def test_live_entrypoints_refuse_before_reading_or_creating_anything(monkeypatch, tmp_path, entrypoint, experiment):
    def forbidden(*_args, **_kwargs):
        pytest.fail("Suspended experiment reached live setup")

    monkeypatch.setattr(word_probe, "verify_ready", forbidden)
    monkeypatch.setattr(word_probe, "read_record", forbidden)
    monkeypatch.setattr(word_probe, "create_suspended", forbidden)
    with pytest.raises(RuntimeError, match="Live Word proof suspended"):
        if entrypoint == "run":
            word_probe.run(tmp_path, tmp_path / "run", "none", 2, experiment=experiment)
        else:
            word_probe.worker(tmp_path, experiment=experiment)
    assert list(tmp_path.iterdir()) == []


def test_failed_resume_retains_unclassified_processes(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, _job, helper, _word = fake_supervision(monkeypatch, folder, resume_error=True)
    with pytest.raises(word_probe.CleanupUnverified) as raised:
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert calls == []
    assert raised.value.processes == [helper]
    assert raised.value.result["reason"] == "failure-before-bootstrap-verification"


@pytest.mark.parametrize("experiment", [None, "legacy", "safe-mode-v0"])
def test_worker_refuses_request_from_another_experiment(monkeypatch, tmp_path, experiment, allow_disabled_probe):
    publish(tmp_path / "request.json", {"experiment": experiment})
    monkeypatch.setattr(
        word_probe, "create_suspended", lambda *_a, **_k: pytest.fail("Mismatched request launched Word")
    )
    with pytest.raises(RuntimeError, match="does not match"):
        word_probe.worker(tmp_path, experiment="safe-bootstrap-v2")


def test_legacy_worker_cannot_receive_word_resume_acknowledgement(monkeypatch, tmp_path):
    folder = tmp_path / "run"
    calls, _job, helper, word = fake_supervision(monkeypatch, folder)

    def legacy_event():
        publish(folder / "event-000.json", {"stage": "word-suspended", "pid": word.pid, "creation": word.creation})

    monkeypatch.setattr(helper, "resume", legacy_event)
    with pytest.raises(word_probe.CleanupUnverified):
        word_probe.run(tmp_path, folder, "none", 2, experiment="safe-bootstrap-v2")
    assert calls == []
    assert not (folder / "ack.json").exists()


@pytest.mark.parametrize("timeout", [0, -1, 121, float("inf"), float("nan")])
def test_invalid_deadline_refused_before_setup(monkeypatch, tmp_path, timeout, allow_disabled_probe):
    monkeypatch.setattr(word_probe, "verify_ready", lambda *_a: pytest.fail("Invalid deadline reached setup"))
    with pytest.raises(ValueError, match="at most 120"):
        word_probe.run(tmp_path, tmp_path / "run", "none", timeout, experiment="safe-bootstrap-v2")
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("persistent", [False, True])
def test_event_sharing_violation_keeps_sequence_and_original_deadline(monkeypatch, tmp_path, persistent):
    import pypdf

    folder = tmp_path / "run"
    calls, _job, _helper, _word = fake_supervision(monkeypatch, folder)
    observed = []
    now = [0.0]
    original_read = word_probe.read_record

    def read(path):
        observed.append(path.name)
        if path.name == "event-001.json" and (persistent or observed.count(path.name) == 1):
            raise PermissionError("Injected event sharing violation")
        return original_read(path)

    monkeypatch.setattr(word_probe, "read_record", read)
    monkeypatch.setattr(word_probe.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(word_probe.time, "sleep", lambda seconds: now.__setitem__(0, now[0] + seconds))
    monkeypatch.setattr(
        pypdf,
        "PdfReader",
        lambda _path: SimpleNamespace(pages=[SimpleNamespace(extract_text=lambda: "PROOF-140 INERT-FIXTURE")]),
    )
    if persistent:
        with pytest.raises(word_probe.CleanupUnverified) as raised:
            word_probe.run(tmp_path, folder, "none", 0.1, experiment="safe-bootstrap-v2")
        assert raised.value.result["reason"] == "bootstrap-unverified"
        assert calls == []
        assert "event-002.json" not in observed
        assert 0.1 <= now[0] < 0.13
    else:
        result = word_probe.run(tmp_path, folder, "none", 0.1, experiment="safe-bootstrap-v2")
        assert result["outcome"] == "worker-finished"
        assert result["eventReadRetries"] == 1
        assert observed == ["event-000.json", "event-001.json", "event-001.json", "event-002.json"]
