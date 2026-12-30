"""A retained Individual result binds reviewed facts and owned drawing bytes."""

import base64
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.document_preparation import preparation_view, read_preparation
from book_builder.production_catalog import DrawingProblem, PrintResolution
from book_builder.service.individual_documents import prepare_individual
from book_builder.service.individual_results import individual_preparation_result, managed_individual_preparation
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401
from tests.test_service_library_generation import encoded


@pytest.fixture
def prepared(retained):  # noqa: F811
    request, source, policy, library, workspace = retained
    identity = uuid4()
    capture = prepare_individual(
        request,
        source,
        policy,
        library,
        preparation_id=identity,
        policy_revision=1,
        directory=workspace,
    )
    return request, capture, identity, workspace


def test_managed_result_preserves_original_preparation_bytes_and_verified_drawings(prepared):
    request, capture, identity, workspace = prepared
    original = Path(capture["resource"]["path"]).read_bytes()
    drawings = read_preparation(capture["resource"])["drawing_resources"]["files"]
    before = {item["path"]: Path(item["path"]).read_bytes() for item in drawings}
    result = managed_individual_preparation(capture, request, workspace)
    assert result["resource"]["schema"] == "managed-individual-preparation-1"
    assert base64.b64decode(result["resource"]["data_base64"], validate=True) == original
    assert result["resource"]["sha256"] == sha256(original).hexdigest()
    assert "path" not in result["resource"]
    assert result["basis"] == request.model_dump(mode="json", exclude={"items"})
    assert individual_preparation_result(encoded(result), identity, query=request) == result
    assert before == {item["path"]: Path(item["path"]).read_bytes() for item in drawings}


@pytest.mark.parametrize(
    "change", ["manual_quantity", "packet_order", "warning", "reference", "artifact_identity", "duplicate_reference"]
)
def test_recomputed_envelope_hash_cannot_admit_changed_reviewed_facts(prepared, change):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    payload = read_preparation(capture["resource"])
    if change == "manual_quantity":
        payload["packets"][0]["qty"] = 9
    elif change == "packet_order":
        payload["packets"].reverse()
    elif change == "warning":
        payload["view"]["warning_ids"] = []
        result["view"] = deepcopy(payload["view"])
    elif change == "reference":
        payload["packets"][0]["drawing"]["files"].clear()
    elif change == "artifact_identity":
        payload["drawing_resources"]["files"][0]["artifact"]["artifact_id"] = uuid4().hex
    else:
        files = payload["packets"][0]["drawing"]["files"]
        files.append(files[0])
    raw = encoded(payload)
    result["resource"].update(
        sha256=sha256(raw).hexdigest(), byte_length=len(raw), data_base64=base64.b64encode(raw).decode()
    )
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=request)


def test_other_source_basis_or_preparation_identity_cannot_be_returned(prepared):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), uuid4(), query=request)
    result["basis"]["generation_id"] = "f" * 64
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=request)


@pytest.mark.parametrize("change", ["bytes", "missing", "hard_link"])
def test_unverifiable_captured_original_prevents_managed_completion(prepared, change, tmp_path):
    request, capture, _identity, workspace = prepared
    row = read_preparation(capture["resource"])["drawing_resources"]["files"][0]
    path = Path(row["path"])
    if change == "bytes":
        path.write_bytes(b"changed captured original")
    elif change == "missing":
        path.unlink()
    else:
        (tmp_path / "another-name.pdf").hardlink_to(path)
    with pytest.raises((ValueError, OSError)):
        managed_individual_preparation(capture, request, workspace)


def test_valid_original_outside_attempt_is_never_adopted(prepared, tmp_path):
    request, capture, _identity, workspace = prepared
    payload = read_preparation(capture["resource"])
    row = payload["drawing_resources"]["files"][0]
    old = row["path"]
    outside = tmp_path / (row["artifact"]["artifact_id"] + ".pdf")
    original = Path(old).read_bytes()
    outside.write_bytes(original)
    row["path"] = str(outside)
    for packet in payload["packets"]:
        packet["drawing"]["files"] = [str(outside) if value == old else value for value in packet["drawing"]["files"]]
    raw = encoded(payload)
    Path(capture["resource"]["path"]).write_bytes(raw)
    capture["resource"]["artifact"].update(sha256=sha256(raw).hexdigest(), byte_length=len(raw))
    with pytest.raises(ValueError, match="escaped its preparation"):
        managed_individual_preparation(capture, request, workspace)
    assert outside.read_bytes() == original


def test_flush_failure_retains_originals_and_cannot_report_completion(prepared, monkeypatch):
    import os

    request, capture, _identity, workspace = prepared
    rows = read_preparation(capture["resource"])["drawing_resources"]["files"]
    before = {row["path"]: Path(row["path"]).read_bytes() for row in rows}

    def unavailable(_descriptor):
        raise OSError("Synthetic storage flush failure")

    monkeypatch.setattr(os, "fsync", unavailable)
    with pytest.raises(OSError, match="Synthetic storage flush failure"):
        managed_individual_preparation(capture, request, workspace)
    assert before == {row["path"]: Path(row["path"]).read_bytes() for row in rows}


def test_changed_page_description_cannot_complete_even_with_valid_byte_hash(prepared):
    request, capture, _identity, workspace = prepared
    payload = read_preparation(capture["resource"])
    artifact = payload["drawing_resources"]["files"][0]["artifact"]
    artifact["page_count"] = 2
    artifact["page_sizes"] *= 2
    raw = encoded(payload)
    Path(capture["resource"]["path"]).write_bytes(raw)
    capture["resource"]["artifact"].update(sha256=sha256(raw).hexdigest(), byte_length=len(raw))
    with pytest.raises(ValueError, match="page metadata differs"):
        managed_individual_preparation(capture, request, workspace)


@pytest.mark.parametrize("mode", ["excluded", "raw_material", "unavailable", "skipped"])
def test_managed_results_preserve_preparations_without_selected_drawing_files(retained, mode):  # noqa: F811
    request, source, policy, _library, workspace = retained
    selection = request.model_dump(mode="json")
    selection.update(library=None, items=[{"part_number": "MISSING" if mode == "skipped" else "COMP", "qty": 2}])
    request = type(request).model_validate_json(encoded(selection))
    if mode in ("excluded", "raw_material"):
        values = policy.model_dump(mode="json")
        if mode == "excluded":
            values["overrides"][0]["has_print"] = False
        else:
            values["overrides"][0].update(ticket_type="PURCHASED", locate="STLRK", print_file=None)
            values["part_types"].append({**values["part_types"][0], "name": "PURCHASED", "sort_order": 2})
        policy = type(policy).model_validate_json(encoded(values))
    identity = uuid4()
    capture = prepare_individual(
        request, source, policy, None, preparation_id=identity, policy_revision=1, directory=workspace
    )
    result = managed_individual_preparation(capture, request, workspace)
    assert individual_preparation_result(encoded(result), identity, query=request) == result
    payload = read_preparation(capture["resource"])
    assert payload["drawing_resources"]["files"] == []
    assert result["view"]["missing_drawings"] == (["COMP"] if mode == "unavailable" else [])
    assert [row["part_number"] for row in payload["skipped"]] == (["MISSING"] if mode == "skipped" else [])


@pytest.mark.parametrize("exact", ["not-a-decimal", "NaN", "Infinity", "-Infinity"])
def test_invalid_exact_quantities_cannot_enter_retained_rendering(prepared, exact):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    payload = read_preparation(capture["resource"])
    payload["packets"][0]["root"]["children"][0]["exact_net_needed"] = exact
    raw = encoded(payload)
    result["resource"].update(
        sha256=sha256(raw).hexdigest(), byte_length=len(raw), data_base64=base64.b64encode(raw).decode()
    )
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=request)


def test_finite_exact_quantity_spelling_remains_in_the_original_retained_bytes(prepared):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    payload = read_preparation(capture["resource"])
    payload["packets"][0]["root"]["children"][0]["exact_net_needed"] = "1.2500"
    raw = encoded(payload)
    result["resource"].update(
        sha256=sha256(raw).hexdigest(), byte_length=len(raw), data_base64=base64.b64encode(raw).decode()
    )
    admitted = individual_preparation_result(encoded(result), identity, query=request)
    assert base64.b64decode(admitted["resource"]["data_base64"], validate=True) == raw


def test_unconfigured_library_cannot_claim_selected_drawing_resources(prepared):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    result["basis"]["library"] = None
    query = type(request).model_validate_json(encoded(request.model_dump(mode="json") | {"library": None}))
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=query)


def test_drawing_warning_cannot_name_an_unrequested_part(prepared):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    payload = read_preparation(capture["resource"])
    payload["packets"][0]["drawing"]["problems"] = [
        {"part_number": "UNREQUESTED-PART", "reason": "file_missing", "filename": "missing.pdf"}
    ]
    resolutions = tuple(
        PrintResolution(
            packet["part_number"],
            problems=tuple(DrawingProblem(**problem) for problem in packet["drawing"]["problems"]),
        )
        for packet in payload["packets"]
    )
    payload["view"] = preparation_view(identity.hex, resolutions, payload["view"]["source"])
    result["view"] = deepcopy(payload["view"])
    raw = encoded(payload)
    result["resource"].update(
        sha256=sha256(raw).hexdigest(), byte_length=len(raw), data_base64=base64.b64encode(raw).decode()
    )
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=request)


def test_empty_resolution_cannot_suppress_required_drawing_review(prepared):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    payload = read_preparation(capture["resource"])
    payload["drawing_resources"]["files"].clear()
    for packet in payload["packets"]:
        packet["drawing"].update(files=[], problems=[], exclusion=None)
    payload["view"] = preparation_view(identity.hex, (), payload["view"]["source"])
    result["view"] = deepcopy(payload["view"])
    result["basis"]["library"] = None
    query = type(request).model_validate_json(encoded(request.model_dump(mode="json") | {"library": None}))
    raw = encoded(payload)
    result["resource"].update(
        sha256=sha256(raw).hexdigest(), byte_length=len(raw), data_base64=base64.b64encode(raw).decode()
    )
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=query)


@pytest.mark.parametrize("exclusion", ["explicit_exclusion", "purchased_raw_material"])
def test_claimed_exclusion_must_match_retained_print_inclusion(prepared, exclusion):
    request, capture, identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)
    payload = read_preparation(capture["resource"])
    payload["drawing_resources"]["files"].clear()
    for packet in payload["packets"]:
        packet["drawing"].update(files=[], problems=[], exclusion=exclusion)
    payload["view"] = preparation_view(identity.hex, (), payload["view"]["source"])
    result["view"] = deepcopy(payload["view"])
    raw = encoded(payload)
    result["resource"].update(
        sha256=sha256(raw).hexdigest(), byte_length=len(raw), data_base64=base64.b64encode(raw).decode()
    )
    with pytest.raises(ValueError):
        individual_preparation_result(encoded(result), identity, query=request)


def test_parent_receipt_verification_uses_owned_bytes_without_pdf_parsing(prepared, monkeypatch, tmp_path):
    from book_builder.service import individual_results

    request, capture, _identity, workspace = prepared
    result = managed_individual_preparation(capture, request, workspace)

    def forbidden(_data):
        pytest.fail("Coordinator attempted PDF parsing outside native work")

    monkeypatch.setattr(individual_results, "describe_pdf_bytes", forbidden)
    individual_results.verify_individual_resources(result, workspace)
    other = tmp_path / "another-attempt"
    other.mkdir()
    with pytest.raises(ValueError, match="another attempt directory"):
        individual_results.verify_individual_resources(result, other)
    row = read_preparation(capture["resource"])["drawing_resources"]["files"][0]
    Path(row["path"]).write_bytes(b"changed after native completion")
    with pytest.raises(ValueError):
        individual_results.verify_individual_resources(result, workspace)
