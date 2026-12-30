"""Exact unmodified reference scope; no general parser or Office process."""

import hashlib
import json
from dataclasses import replace
from pathlib import Path

import checklist_reference
import pytest
from checklist_reference import REFERENCES, admit_reference
from docx_content import admit
from docx_envelope import AdmissionError, Limits, read_package
from docx_xml import parse_parts
from test_docx_envelope import archive

TEMPLATES = Path(__file__).resolve().parents[3] / "data/templates/Production Checklists"


@pytest.mark.parametrize("identity,reference", REFERENCES.items())
def test_exact_reference_retains_every_part_and_records_all_story_fields(identity, reference):
    data = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    package, inventory = admit_reference(data)
    assert package.data == data
    assert package.sha256 == identity
    assert inventory["template"] == reference[0]
    assert inventory["referencePages"] == reference[1]
    assert inventory["parts"] == {n: hashlib.sha256(v).hexdigest() for n, v in package.parts.items()}
    assert inventory["stories"]["word/document.xml"]
    assert list(inventory["fields"].values()) == [["PAGE"]]
    # The general proof profile has not been broadened to these templates.
    with pytest.raises(AdmissionError, match="xml-forbidden"):
        admit(data)


@pytest.mark.parametrize("identity,reference", REFERENCES.items())
def test_edited_or_repacked_reference_stops_before_xml_parsing(monkeypatch, identity, reference):
    data = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    package = read_package(data)
    monkeypatch.setattr(
        checklist_reference,
        "parse_parts",
        lambda *a, **kw: pytest.fail("Unknown input reached XML"),
    )
    for changed_part in package.parts:
        changed = archive([(n, v + b" " if n == changed_part else v) for n, v in package.parts.items()])
        assert hashlib.sha256(changed).hexdigest() != identity
        with pytest.raises(AdmissionError, match="reference-template-identity"):
            admit_reference(changed)


@pytest.mark.parametrize("xml", [b"<?inert?><a/>", b"<?inert some-data?><a/>"])
def test_processing_instruction_requires_exact_part_target_and_value(xml):
    package = read_package(archive([("one.xml", xml)]))
    identity = hashlib.sha256(xml).hexdigest()
    value = "some-data" if b"some-data" in xml else ""
    assert parse_parts(package, processing_instructions={"one.xml": (identity, "inert", value)})["one.xml"].tag == "a"
    for allow in (
        {},
        {"other.xml": (identity, "inert", value)},
        {"one.xml": (identity, "other", value)},
        {"one.xml": (identity, "inert", value + "changed")},
    ):
        with pytest.raises(AdmissionError, match="xml-forbidden"):
            parse_parts(package, processing_instructions=allow)
    with pytest.raises(AdmissionError, match="xml-processing-part-identity"):
        parse_parts(package, processing_instructions={"one.xml": ("0" * 64, "inert", value)})


def test_allowed_instruction_does_not_bypass_aggregate_character_budget():
    xml = b"<?inert some-data?><a/>"
    package = read_package(archive([("one.xml", xml)]))
    allowance = {"one.xml": (hashlib.sha256(xml).hexdigest(), "inert", "some-data")}
    with pytest.raises(AdmissionError, match="xml-character-limit"):
        parse_parts(
            package,
            limits=replace(Limits(), xml_characters=10),
            processing_instructions=allowance,
        )


@pytest.mark.parametrize("extra", [b'<!DOCTYPE a [<!ENTITY x "inert">]>', b"<?other?>"])
def test_pinned_processing_part_still_rejects_other_active_forms(extra):
    xml = b"<?inert?>" + extra + b"<a/>"
    package = read_package(archive([("one.xml", xml)]))
    with pytest.raises(AdmissionError, match="xml-forbidden"):
        parse_parts(
            package,
            processing_instructions={"one.xml": (hashlib.sha256(xml).hexdigest(), "inert", "")},
        )


@pytest.mark.parametrize("identity,reference", REFERENCES.items())
def test_preparation_and_native_boundary_retain_exact_reference(tmp_path, monkeypatch, identity, reference):
    import checklist_probe
    from checklist_native import verify_prepared_content

    data = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    (tmp_path / "input.docx").write_bytes(data)
    monkeypatch.setattr(
        checklist_probe, "replace_admitted", lambda *a, **kw: pytest.fail("Reference must not be filled")
    )
    checklist_probe.prepare_content(tmp_path)
    prepared = json.loads((tmp_path / "prepared.json").read_text())
    assert prepared["sourceKind"] == "accepted-reference"
    assert prepared["inputSha256"] == prepared["filledSha256"] == identity
    assert prepared["replacementCounts"] == {}
    assert (tmp_path / "filled.docx").read_bytes() == data
    verify_prepared_content(tmp_path, prepared)
    other_identity = next(key for key in REFERENCES if key != identity)
    other = REFERENCES[other_identity]
    (tmp_path / "filled.docx").write_bytes((TEMPLATES / (other[0] + ".docx")).read_bytes())
    with pytest.raises(ValueError, match="Unmodified reference input differs"):
        verify_prepared_content(tmp_path, prepared)


def test_parseable_reference_candidate_does_not_claim_fidelity(tmp_path):
    from checklist_probe import prepare_content, validate_content_pdf
    from pypdf import PdfWriter
    from test_checklist_fonts import reference_pdf

    reference = next(iter(REFERENCES.values()))
    (tmp_path / "input.docx").write_bytes((TEMPLATES / (reference[0] + ".docx")).read_bytes())
    prepare_content(tmp_path)
    (tmp_path / "out").mkdir()
    writer = PdfWriter()
    writer.add_page(reference_pdf().pages[0])
    writer.write(tmp_path / "out/input.pdf")
    validate_content_pdf(tmp_path)
    result = json.loads((tmp_path / "validated.json").read_text())
    assert not result["pageCountMatchesWord"]
    assert not result["fidelityAccepted"]
    assert "Synthetic mismatched output" in result["pages"][0]["text"]


@pytest.mark.parametrize("proof,case", [("inert", "success"), ("inert", "cancel"), ("content", "changed-input")])
def test_reference_witness_refuses_unreviewed_modes_before_setup(tmp_path, monkeypatch, proof, case):
    import libreoffice_witness

    monkeypatch.setattr(libreoffice_witness, "admit_installation", lambda *a: pytest.fail("Unreviewed setup"))
    with pytest.raises(ValueError, match="reviewed content case"):
        libreoffice_witness.run(
            tmp_path, tmp_path / "missing", "unused", None, case, proof=proof, template=tmp_path / "unused.docx"
        )
    assert list(tmp_path.iterdir()) == []


def test_unknown_reference_is_rejected_before_witness_setup(tmp_path, monkeypatch):
    import libreoffice_witness

    source = tmp_path / "unknown.docx"
    source.write_bytes(b"INERT unknown file")
    monkeypatch.setattr(libreoffice_witness, "admit_installation", lambda *a: pytest.fail("Unknown reference setup"))
    with pytest.raises(AdmissionError, match="reference-template-identity"):
        libreoffice_witness.run(
            tmp_path / "run", tmp_path / "missing", "unused", None, "success", proof="content", template=source
        )
    assert not (tmp_path / "run").exists()


@pytest.mark.parametrize(
    "changed", ["sourceKind", "inputSha256", "filledSha256", "input.docx", "filled.docx", "fidelity"]
)
def test_witness_requires_the_requested_reference_and_truthful_acceptance(tmp_path, changed):
    from checklist_acceptance import verify_case
    from test_checklist_acceptance import case_evidence

    result = case_evidence(tmp_path, "success")
    identity, reference = next(iter(REFERENCES.items()))
    data = (TEMPLATES / (reference[0] + ".docx")).read_bytes()
    for name in ("input.docx", "filled.docx"):
        (tmp_path / name).write_bytes(data)
    prepared = {"sourceKind": "accepted-reference", "inputSha256": identity, "filledSha256": identity}
    (tmp_path / "prepared.json").write_text(json.dumps(prepared))
    result["pdf"] = {"fidelityAccepted": False}
    verify_case(tmp_path, "success", result, reference_identity=identity)
    if changed in prepared:
        prepared[changed] = "changed"
        (tmp_path / "prepared.json").write_text(json.dumps(prepared))
    elif changed.endswith(".docx"):
        (tmp_path / changed).write_bytes(b"INERT changed evidence")
    else:
        result["pdf"]["fidelityAccepted"] = True
    with pytest.raises(RuntimeError, match="requested exact reference|must not claim fidelity"):
        verify_case(tmp_path, "success", result, reference_identity=identity)
