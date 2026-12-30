"""Bounded fixed-value filling must preserve instructions and package members."""

import json
from pathlib import Path

import pytest
from checklist_fixture import package_bytes
from checklist_reference import REFERENCES, admit_reference
from checklist_reference_fill import FILL_SERIAL, fill_reference, verify_filled_reference
from docx_envelope import AdmissionError, read_package

TEMPLATES = Path(__file__).resolve().parents[3] / "data/templates/Production Checklists"


@pytest.mark.parametrize("identity,reference", REFERENCES.items())
def test_filled_reference_retains_all_non_document_members(identity, reference):
    original = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    before, _ = admit_reference(original)
    filled, evidence = fill_reference(original)
    after = read_package(filled)
    assert evidence["inputSha256"] == identity
    assert evidence["filledSha256"] == after.sha256
    assert evidence["replacementCounts"]["serial"] == 1
    assert evidence["nontextPreserved"] is True
    assert before.parts.keys() == after.parts.keys()
    assert all(before.parts[name] == after.parts[name] for name in before.parts if name != "word/document.xml")
    assert FILL_SERIAL.encode() in after.parts["word/document.xml"]
    assert fill_reference(original)[0] == filled
    assert verify_filled_reference(original, filled) == evidence
    with pytest.raises(AdmissionError, match="reference-template-identity"):
        admit_reference(filled)


@pytest.mark.parametrize(
    "title,expected,static",
    [
        ("UTN & UTI Production Checklist", "UTI3827", ("1800PSI for UTN/UTI3424", "2200PSI for UTN/UTI3827")),
        ("UJI & UJN Production Checklist", "UJN4321", ("2200PSI for UJN/UJI3416", "2500PSI for UJN/UJI4321")),
    ],
)
def test_model_fill_changes_identification_only(title, expected, static):
    original = (TEMPLATES / (title + ".docx")).read_bytes()
    _, evidence = fill_reference(original)
    paragraphs = evidence["stories"]["word/document.xml"]
    assert next(p for p in paragraphs if "Model Number:" in p).startswith("Model Number:")
    assert expected in next(p for p in paragraphs if "Model Number:" in p)
    assert all(text in "\n".join(paragraphs) for text in static)
    assert evidence["replacementCounts"]["model"] == 1


def test_unknown_original_stops_before_document_parser(monkeypatch):
    import docx

    monkeypatch.setattr(docx, "Document", lambda *a: pytest.fail("Unknown source reached document parser"))
    with pytest.raises(AdmissionError):
        fill_reference(b"Not an accepted original")


@pytest.mark.parametrize("reference", REFERENCES.values())
def test_changed_filled_member_is_rejected(reference):
    original = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    filled, _ = fill_reference(original)
    parts = read_package(filled).parts
    for changed in parts:
        edited = package_bytes({name: value + b" " if name == changed else value for name, value in parts.items()})
        with pytest.raises(AdmissionError, match="filled-reference-identity"):
            verify_filled_reference(original, edited)


def test_wrong_replacement_count_stops(monkeypatch):
    from book_builder.checklist_manager import ChecklistManager

    monkeypatch.setattr(ChecklistManager, "_docx_replace", lambda *a, **kw: 0)
    title = next(iter(REFERENCES.values()))[0]
    with pytest.raises(AdmissionError, match="reference-fill-count"):
        fill_reference((TEMPLATES / (title + ".docx")).read_bytes())


def test_unrelated_text_edit_by_replacer_is_rejected(monkeypatch):
    from book_builder.checklist_manager import ChecklistManager

    original_replace = ChecklistManager._docx_replace

    def broken(document, old, new, **kwargs):
        result = original_replace(document, old, new, **kwargs)
        original_replace(document, "1800PSI", "9999PSI")
        return result

    monkeypatch.setattr(ChecklistManager, "_docx_replace", broken)
    with pytest.raises(AdmissionError, match="reference-fill-text"):
        fill_reference((TEMPLATES / "UTN & UTI Production Checklist.docx").read_bytes())


@pytest.mark.parametrize("reference", REFERENCES.values())
def test_preparation_and_native_recheck_require_exact_filled_transformation(tmp_path, reference):
    from checklist_native import verify_prepared_content
    from checklist_probe import prepare_content
    from checklist_reference_fill import FILL_VERSION

    (tmp_path / "input.docx").write_bytes((TEMPLATES / (reference[0] + ".docx")).read_bytes())
    (tmp_path / "reference-fill.json").write_bytes(FILL_VERSION.encode("ascii"))
    prepare_content(tmp_path)
    prepared = json.loads((tmp_path / "prepared.json").read_text())
    assert prepared["sourceKind"] == "accepted-reference-filled"
    verify_prepared_content(tmp_path, prepared)
    altered = {**prepared, "replacementCounts": {"serial": 0}}
    with pytest.raises(ValueError, match="preparation differs"):
        verify_prepared_content(tmp_path, altered)
    data = (tmp_path / "filled.docx").read_bytes()
    (tmp_path / "filled.docx").write_bytes(data + b" ")
    with pytest.raises(AdmissionError, match="filled-reference-identity"):
        verify_prepared_content(tmp_path, prepared)


def test_reference_fill_requires_original_before_native_setup(tmp_path, monkeypatch):
    import libreoffice_witness

    monkeypatch.setattr(libreoffice_witness, "admit_installation", lambda *a: pytest.fail("Unexpected native setup"))
    with pytest.raises(ValueError, match="exact original template"):
        libreoffice_witness.run(tmp_path, tmp_path, "none", None, "success", proof="content", fill=True)


def test_bad_fill_request_stops_before_document_parser(tmp_path, monkeypatch):
    import checklist_probe
    from checklist_fixture import checklist_bytes

    (tmp_path / "input.docx").write_bytes(checklist_bytes())
    (tmp_path / "reference-fill.json").write_bytes(b"unreviewed")
    monkeypatch.setattr(checklist_probe, "fill_reference", lambda *a: pytest.fail("Unreviewed request was parsed"))
    with pytest.raises(ValueError, match="Unsupported reference fill"):
        checklist_probe.prepare_content(tmp_path)


@pytest.mark.parametrize("changed", ["none", "kind", "count", "candidate", "original", "fidelity"])
def test_witness_independently_reconstructs_requested_filled_reference(tmp_path, changed):
    from checklist_acceptance import verify_case
    from test_checklist_acceptance import case_evidence

    result = case_evidence(tmp_path, "success")
    identity, reference = next(iter(REFERENCES.items()))
    original = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    filled, evidence = fill_reference(original)
    prepared = {"sourceKind": "accepted-reference-filled", **evidence}
    (tmp_path / "input.docx").write_bytes(original)
    (tmp_path / "filled.docx").write_bytes(filled)
    result["pdf"] = {"fidelityAccepted": False}
    if changed == "kind":
        prepared["sourceKind"] = "accepted-reference"
    elif changed == "count":
        prepared["replacementCounts"] = {"serial": 0}
    elif changed == "candidate":
        (tmp_path / "filled.docx").write_bytes(original)
    elif changed == "original":
        (tmp_path / "input.docx").write_bytes(filled)
    elif changed == "fidelity":
        result["pdf"]["fidelityAccepted"] = True
    (tmp_path / "prepared.json").write_text(json.dumps(prepared))
    if changed == "none":
        verify_case(tmp_path, "success", result, reference_identity=identity, reference_fill=True)
    else:
        with pytest.raises((AdmissionError, RuntimeError)):
            verify_case(tmp_path, "success", result, reference_identity=identity, reference_fill=True)
