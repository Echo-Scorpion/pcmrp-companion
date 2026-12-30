"""Actual-reference faults require intact identities and no validated output."""

import json

import pytest
from checklist_acceptance import verify_case
from checklist_reference import REFERENCES
from checklist_reference_fill import fill_reference
from docx_envelope import AdmissionError
from test_checklist_acceptance import case_evidence
from test_checklist_reference import TEMPLATES

FAULTS = ("load-failure", "export-failure", "partial-output", "timeout", "cancel", "helper-death", "parent-death")


def reference_evidence(folder, case, fill):
    result = case_evidence(folder, case)
    identity, reference = next(iter(REFERENCES.items()))
    original = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    if fill:
        candidate, evidence = fill_reference(original)
        prepared = {"sourceKind": "accepted-reference-filled", **evidence}
    else:
        candidate = original
        prepared = {"sourceKind": "accepted-reference", "inputSha256": identity, "filledSha256": identity}
    (folder / "input.docx").write_bytes(original)
    (folder / "filled.docx").write_bytes(candidate)
    (folder / "prepared.json").write_text(json.dumps(prepared), encoding="utf-8")
    return identity, result


@pytest.mark.parametrize("case", FAULTS)
@pytest.mark.parametrize("fill", [False, True])
def test_reference_fault_requires_its_requested_original_and_transformation(tmp_path, case, fill):
    identity, result = reference_evidence(tmp_path, case, fill)
    verify_case(tmp_path, case, result, reference_identity=identity, reference_fill=fill)
    (tmp_path / "filled.docx").write_bytes(b"INERT changed candidate")
    with pytest.raises((RuntimeError, AdmissionError)):
        verify_case(tmp_path, case, result, reference_identity=identity, reference_fill=fill)


@pytest.mark.parametrize("case", FAULTS)
@pytest.mark.parametrize("changed", ["input.docx", "validated.json", "out/unexpected.pdf"])
def test_reference_fault_rejects_changed_input_or_unexpected_output(tmp_path, case, changed):
    identity, result = reference_evidence(tmp_path, case, True)
    verify_case(tmp_path, case, result, reference_identity=identity, reference_fill=True)
    (tmp_path / changed).write_bytes(b"INERT unexpected evidence")
    with pytest.raises((RuntimeError, AdmissionError)):
        verify_case(tmp_path, case, result, reference_identity=identity, reference_fill=True)


@pytest.mark.parametrize("case", FAULTS)
def test_synthetic_fault_also_rejects_validation_receipt(tmp_path, case):
    result = case_evidence(tmp_path, case)
    verify_case(tmp_path, case, result)
    (tmp_path / "validated.json").write_text('{"fidelityAccepted":false}', encoding="utf-8")
    with pytest.raises(RuntimeError, match="validated output"):
        verify_case(tmp_path, case, result)


@pytest.mark.parametrize("directory", [False, True])
def test_export_failure_rejects_nested_partial_output(tmp_path, directory):
    identity, result = reference_evidence(tmp_path, "export-failure", True)
    verify_case(tmp_path, "export-failure", result, reference_identity=identity, reference_fill=True)
    partial = tmp_path / "out/input.pdf/unexpected.pdf"
    if directory:
        partial.mkdir()
    else:
        partial.write_bytes(b"INERT unexpected nested artifact")
    with pytest.raises(RuntimeError, match="empty owned directory"):
        verify_case(tmp_path, "export-failure", result, reference_identity=identity, reference_fill=True)
    assert partial.exists()


@pytest.mark.parametrize("case", FAULTS)
def test_reviewed_reference_fault_reaches_installation_gate(tmp_path, monkeypatch, case):
    import checklist_probe
    import libreoffice_witness

    class InstallationGate(Exception):
        pass

    def stop_at_installation(*args):
        raise InstallationGate

    monkeypatch.setattr(checklist_probe, "admit_installation", stop_at_installation)
    monkeypatch.setattr(libreoffice_witness, "admit_installation", stop_at_installation)
    template = TEMPLATES / (next(iter(REFERENCES.values()))[0] + ".docx")
    with pytest.raises(InstallationGate):
        checklist_probe.supervise(tmp_path, 120, tmp_path, "unused", case, template, True)
    with pytest.raises(InstallationGate):
        libreoffice_witness.run(tmp_path, tmp_path, "unused", None, case, proof="content", template=template, fill=True)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("case", ["changed-input", "unknown"])
def test_unreviewed_reference_fault_stops_before_installation(tmp_path, monkeypatch, case):
    import checklist_probe
    import libreoffice_witness

    def unexpected_installation(*args):
        pytest.fail("Unreviewed reference mode reached installation")

    monkeypatch.setattr(checklist_probe, "admit_installation", unexpected_installation)
    monkeypatch.setattr(libreoffice_witness, "admit_installation", unexpected_installation)
    template = tmp_path / "unused.docx"
    with pytest.raises(ValueError, match="Reference templates require"):
        checklist_probe.supervise(tmp_path, 120, tmp_path, "unused", case, template, True)
    with pytest.raises(ValueError, match="Reference templates require"):
        libreoffice_witness.run(tmp_path, tmp_path, "unused", None, case, proof="content", template=template, fill=True)
    assert list(tmp_path.iterdir()) == []
