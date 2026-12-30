"""Baseline observation never authorizes quitting unexpected Word documents."""

from pathlib import Path
from types import SimpleNamespace

import pytest
from checklist_word_baseline import GuardedApplication, GuardedDocument, NormalWordBaseline


def test_baseline_refuses_open_and_quit_with_an_unexpected_document(tmp_path):
    calls = []
    app = SimpleNamespace(
        Documents=SimpleNamespace(Count=1, Open=lambda *args: calls.append("open")), Quit=lambda: calls.append("quit")
    )
    baseline = NormalWordBaseline(tmp_path, lambda record: None)
    guarded = GuardedApplication(app, baseline)
    with pytest.raises(RuntimeError, match="Unexpected document"):
        guarded.Open(str(tmp_path / "CHECKLIST_TEST-742.docx"))
    with pytest.raises(RuntimeError, match="Other Word documents"):
        guarded.Quit()
    assert calls == []


def test_baseline_refuses_an_export_or_close_outside_its_exact_input(tmp_path):
    calls = []
    document = SimpleNamespace(
        FullName=str(tmp_path / "unrelated.docx"),
        Close=lambda *args: calls.append("close"),
        SaveAs=lambda *args: calls.append("export"),
    )
    baseline = NormalWordBaseline(tmp_path, lambda record: None)
    guarded = GuardedDocument(document, tmp_path / "CHECKLIST_TEST-742.docx", baseline)
    with pytest.raises(RuntimeError, match="Unexpected Word export"):
        guarded.SaveAs(str(tmp_path / "unrelated.pdf"), FileFormat=17)
    with pytest.raises(RuntimeError, match="Unexpected Word document"):
        guarded.Close(False)
    assert calls == []


def test_baseline_refuses_exporting_an_unrelated_document_to_the_expected_target(tmp_path):
    calls = []
    document = SimpleNamespace(FullName=str(tmp_path / "unrelated.docx"), SaveAs=lambda *args: calls.append("export"))
    baseline = NormalWordBaseline(tmp_path, lambda record: None)
    guarded = GuardedDocument(document, tmp_path / "CHECKLIST_TEST-742.docx", baseline)
    with pytest.raises(RuntimeError, match="Unexpected Word document"):
        guarded.SaveAs(str(tmp_path / "CHECKLIST_TEST-742.pdf"))
    assert calls == []


def test_baseline_verifies_the_document_returned_by_open(tmp_path):
    document = SimpleNamespace(FullName=str(tmp_path / "unrelated.docx"))
    app = SimpleNamespace(Documents=SimpleNamespace(Count=0, Open=lambda *args: document))
    baseline = NormalWordBaseline(tmp_path, lambda record: None)
    with pytest.raises(RuntimeError, match="Unexpected Word document"):
        GuardedApplication(app, baseline).Open(str(tmp_path / "CHECKLIST_TEST-742.docx"))


@pytest.mark.parametrize("suffix", [".docx", ".pdf"])
def test_baseline_closes_only_its_returned_owned_document(tmp_path, suffix):
    calls = []
    document = SimpleNamespace(
        FullName=str(tmp_path / ("CHECKLIST_TEST-742" + suffix)), Close=lambda *args: calls.append(args)
    )
    baseline = NormalWordBaseline(tmp_path, lambda record: None)
    GuardedDocument(document, tmp_path / "CHECKLIST_TEST-742.docx", baseline).Close(False)
    assert calls == [(False,)]


def test_failed_activation_does_not_claim_verified_cleanup(tmp_path, monkeypatch):
    baseline = NormalWordBaseline(tmp_path, lambda record: None)
    monkeypatch.setattr(
        baseline, "original_dispatch", lambda *args: SimpleNamespace(Documents=SimpleNamespace(Count=1))
    )
    monkeypatch.setattr("checklist_word_baseline.word_processes", lambda: [10])
    with pytest.raises(RuntimeError, match="Unexpected Word startup"):
        baseline.dispatch("Word.Application")
    assert baseline.process is None and not baseline.record["cleanupVerified"]


def test_timing_adapter_refuses_a_different_fill_or_retained_template(tmp_path):
    from checklist_workflow_timing import MODEL, SERIAL, TITLE, Converter

    converter = Converter(SimpleNamespace(folder=tmp_path), lambda *args: pytest.fail("Conversion must not begin"))
    with pytest.raises(ValueError, match="selection"):
        converter.convert(None, Path("unused"), TITLE, "ANOTHER SERIAL", MODEL, tmp_path, data=b"anything")
    with pytest.raises(ValueError, match="template differs"):
        converter.convert(None, Path("unused"), TITLE, SERIAL, MODEL, tmp_path, data=b"anything")
    assert converter.count == 0


def test_word_presence_uses_names_without_opening_unrelated_processes(monkeypatch):
    import ctypes

    import checklist_word_baseline as module

    names = iter([(20, "ProtectedSystem.exe"), (30, "WINWORD.EXE")])
    closed = []

    def next_entry(handle, pointer):
        try:
            pointer._obj.pid, pointer._obj.name = next(names)
            return 1
        except StopIteration:
            ctypes.set_last_error(18)
            return 0

    monkeypatch.setattr(
        module,
        "kernel",
        SimpleNamespace(
            CreateToolhelp32Snapshot=lambda flags, pid: 123,
            Process32FirstW=next_entry,
            Process32NextW=next_entry,
            CloseHandle=lambda handle: closed.append(handle) or 1,
        ),
    )
    monkeypatch.setattr(module.Process, "observe", lambda pid: pytest.fail("Name scan must not open processes"))
    assert module.word_processes() == [30]
    assert closed == [123]


def test_word_presence_does_not_hide_an_incomplete_snapshot(monkeypatch):
    import ctypes

    import checklist_word_baseline as module

    closed = []

    def fail(handle, pointer):
        ctypes.set_last_error(5)
        return 0

    monkeypatch.setattr(
        module,
        "kernel",
        SimpleNamespace(
            CreateToolhelp32Snapshot=lambda flags, pid: 123,
            Process32FirstW=fail,
            CloseHandle=lambda handle: closed.append(handle) or 1,
        ),
    )
    with pytest.raises(OSError):
        module.word_processes()
    assert closed == [123]
