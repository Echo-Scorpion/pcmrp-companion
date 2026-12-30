"""Fault acceptance distinguishes intended rejection from unrelated failures."""

import hashlib
import json

import pytest
import win32file
from checklist_acceptance import verify_case
from checklist_fixture import checklist_bytes
from checklist_probe import CASES
from libreoffice_witness import receipt


def test_changed_input_is_accepted_only_when_the_controller_refuses_it_before_load(tmp_path):
    folder = tmp_path / "controller"
    folder.mkdir()
    (tmp_path / "out").mkdir()
    result = {
        "cleanupVerified": True,
        "inputPreserved": True,
        "personalProfilesAbsent": True,
        "filledInputPreserved": False,
        "published": False,
        "outcome": "failed",
    }
    path = folder / "controller-result.json"
    path.write_text(
        json.dumps({"stage": "preload", "error": "Admitted input identity changed before loading"}), encoding="utf-8"
    )
    verify_case(tmp_path, "changed-input", result)
    path.write_text(json.dumps({"stage": "preload", "error": "Unrelated failure"}), encoding="utf-8")
    with pytest.raises(RuntimeError, match="Changed input was not refused"):
        verify_case(tmp_path, "changed-input", result)


def test_parent_death_acceptance_still_requires_original_and_filled_bytes(tmp_path):
    (tmp_path / "controller").mkdir()
    (tmp_path / "out").mkdir()
    (tmp_path / "controller/loaded.json").write_text('{"loaded":true}', encoding="utf-8")
    original = checklist_bytes()
    (tmp_path / "input.docx").write_bytes(original)
    (tmp_path / "filled.docx").write_bytes(original)
    (tmp_path / "prepared.json").write_text(
        json.dumps({"filledSha256": hashlib.sha256(original).hexdigest()}), encoding="utf-8"
    )
    verify_case(tmp_path, "parent-death", None)
    (tmp_path / "filled.docx").write_bytes(b"Changed after parent death")
    with pytest.raises(RuntimeError, match="Parent death changed retained input"):
        verify_case(tmp_path, "parent-death", None)


def case_evidence(tmp_path, case):
    helper = tmp_path / "controller"
    helper.mkdir()
    faces = [{"name": "Times New Roman", "weight": weight, "slant": "NONE"} for weight in (100.0, 150.0)]
    (helper / "font-check.json").write_text(
        json.dumps({"requiredFaces": faces, "availableFaces": faces, "missingFaces": [], "enumeratedCount": 2}),
        encoding="utf-8",
    )
    (tmp_path / "out").mkdir()
    original = checklist_bytes()
    for name in ("input.docx", "filled.docx"):
        (tmp_path / name).write_bytes(original)
    (tmp_path / "prepared.json").write_text(
        json.dumps({"filledSha256": hashlib.sha256(original).hexdigest()}), encoding="utf-8"
    )
    if case not in {"load-failure", "changed-input"}:
        (helper / "loaded.json").write_text('{"loaded":true}', encoding="utf-8")
    controller = {"stage": "load" if case == "load-failure" else "export", "outcome": "failed"}
    if case == "success":
        controller = {"outcome": "passed", "interactions": []}
    elif case == "changed-input":
        controller = {"stage": "preload", "error": "Admitted input identity changed before loading"}
    if case not in {"helper-death", "parent-death"}:
        (helper / "controller-result.json").write_text(json.dumps(controller), encoding="utf-8")
    (tmp_path / "renderer-result.json").write_text('{"controllerExitCode":88}', encoding="utf-8")
    if case == "export-failure":
        (tmp_path / "out/input.pdf").mkdir()
    elif case == "partial-output":
        (tmp_path / "out/input.pdf").write_bytes(b"%PDF-1.7\nINERT partial candidate")
    result = {
        "cleanupVerified": True,
        "inputPreserved": True,
        "personalProfilesAbsent": True,
        "filledInputPreserved": case != "changed-input",
        "published": False,
        "outcome": "passed" if case == "success" else "failed",
        "conversion": {"outcome": "cancelled" if case == "cancel" else "timeout"},
    }
    if case == "parent-death":
        result = None
    return result


@pytest.mark.parametrize("case", CASES)
def test_every_otherwise_valid_case_rejects_a_retained_native_crash(tmp_path, case):
    result = case_evidence(tmp_path, case)
    verify_case(tmp_path, case, result)
    crash = tmp_path / "profile/crash"
    crash.mkdir(parents=True)
    dump = crash / "retained.dmp"
    dump.write_bytes(b"INERT native crash evidence")
    with pytest.raises(RuntimeError, match="Renderer retained a native crash dump"):
        verify_case(tmp_path, case, result)
    assert dump.read_bytes() == b"INERT native crash evidence"


@pytest.mark.parametrize(
    ("case", "name"),
    [
        ("parent-death", "result.json"),
        ("parent-death", "controller/controller-result.json"),
        ("helper-death", "controller/controller-result.json"),
        ("changed-input", "controller/loaded.json"),
        ("load-failure", "controller/loaded.json"),
    ],
)
@pytest.mark.parametrize("unreadable", ["locked", "malformed", "null"])
def test_unreadable_existing_receipt_never_establishes_absence(tmp_path, case, name, unreadable):
    result = case_evidence(tmp_path, case)
    if result is not None:
        (tmp_path / "result.json").write_text(json.dumps(result), encoding="utf-8")
    verify_case(tmp_path, case, receipt(tmp_path / "result.json"))
    path = tmp_path / name
    content = {"locked": '{"present":true}', "malformed": '{"incomplete":', "null": "null"}[unreadable]
    path.write_text(content, encoding="utf-8")
    locked = None
    if unreadable == "locked":
        locked = win32file.CreateFile(str(path), win32file.GENERIC_READ, 0, None, win32file.OPEN_EXISTING, 0, None)
    try:
        expected = PermissionError if unreadable == "locked" else ValueError
        with pytest.raises(expected):
            verify_case(tmp_path, case, receipt(tmp_path / "result.json"))
    finally:
        if locked is not None:
            locked.Close()
    assert path.read_text(encoding="utf-8") == content
