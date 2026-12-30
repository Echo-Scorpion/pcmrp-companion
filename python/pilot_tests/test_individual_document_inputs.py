"""Prepare manual packets from admitted source, policy and drawing generations."""

from contextlib import closing
from datetime import date
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from pydantic import ValidationError
from pypdf import PdfReader
from reportlab.pdfgen import canvas

from book_builder.document_preparation import read_preparation
from book_builder.production_work_orders import render_work_orders
from book_builder.service.individual_documents import prepare_individual
from book_builder.service.individual_queries import IndividualPreparationQuery
from book_builder.service.library_generation import prepare_library_generation
from book_builder.service.library_resources import LibraryError, PreparedLibraryGeneration
from pilot_tests.test_service_policy import baseline
from pilot_tests.test_source_publication import generation
from tests.test_service_library_generation import RESOURCE, capture, encoded


def drawing(marker):
    output = BytesIO()
    pdf = canvas.Canvas(output)
    pdf.drawString(72, 720, marker)
    pdf.save()
    return output.getvalue()


@pytest.fixture
def retained(tmp_path):
    source_root = tmp_path / "sources"
    source_root.mkdir()
    source = generation(source_root, stock=100)
    policy = baseline().model_dump(mode="json")
    policy["overrides"][0]["print_file"] = "UTLN-TEST-Page 2.pdf"
    policy = type(baseline()).model_validate_json(encoded(policy))
    originals = {
        "drawing-a": drawing("LATE DRAWING"),
        "drawing-b": drawing("EARLY DRAWING"),
        "unused": drawing("UNUSED"),
    }
    inventory = capture(originals["drawing-a"])
    files = inventory["pages"][0]["response"]["value"]
    files[-1]["name"] = "UTLN-TEST-Page 10.pdf"
    for identity, name in (("drawing-b", "UTLN-TEST-Page 2.pdf"), ("unused", "UNUSED.pdf")):
        files.append({**files[-1], "id": identity, "name": name, "size": len(originals[identity])})
    library = prepare_library_generation(
        tmp_path / "library",
        encoded(inventory),
        RESOURCE,
        lambda selected: closing(BytesIO(originals[selected.item_id])),
    )
    request = IndividualPreparationQuery.model_validate_json(
        encoded(
            {
                "generation_id": source.generation_id,
                "policy_revision": 1,
                "business_date": "2026-11-05",
                "library": {"resource_id": RESOURCE.resource_id, "generation_id": library.generation_id},
                "items": [{"part_number": "UTLN-TEST", "qty": 3}, {"part_number": "COMP", "qty": 4}],
            }
        )
    )
    workspace = tmp_path / "work"
    workspace.mkdir()
    return request, source, policy, library, workspace


def test_owned_individual_capture_keeps_manual_quantities_and_selected_originals_once(retained, monkeypatch):
    request, source, policy, library, workspace = retained
    before = sha256((source.directory / "snapshot.db").read_bytes()).hexdigest()
    original_read = PreparedLibraryGeneration._read_record
    reads = []

    def read(selected, record):
        reads.append(record["itemId"])
        return original_read(selected, record)

    def forbidden(*_, **__):
        pytest.fail("Individual document child attempted a backend SQL connection")

    monkeypatch.setattr(PreparedLibraryGeneration, "_read_record", read)
    monkeypatch.setattr(psycopg, "connect", forbidden)
    unselected = next(row for row in library.metadata()["files"] if row["itemId"] == "unused")
    (library.directory / unselected["storageKey"]).write_bytes(b"unselected original unavailable")
    identity = uuid4()
    prepared = prepare_individual(
        request, source, policy, library, preparation_id=identity, policy_revision=1, directory=workspace
    )
    payload = read_preparation(prepared["resource"])
    assert prepared["view"]["preparation_id"] == identity.hex
    assert [(row["part_number"], row["qty"]) for row in payload["packets"]] == [("UTLN-TEST", 3), ("COMP", 4)]
    assert payload["packets"][1]["root"]["qty_required"] == 4
    assert payload["packets"][1]["root"]["on_hand"] == 100
    assert payload["packets"][1]["root"]["ticket_type"] == "CNC Plasma"
    assert payload["planning"]["as_of_date"] == date(2026, 11, 5).isoformat()
    assert sorted(reads) == ["drawing-a", "drawing-b"]
    assert len(payload["drawing_resources"]["files"]) == 2
    for row in library.metadata()["files"]:
        (library.directory / row["storageKey"]).unlink()

    def output(base, _label):
        assert base == str(workspace)
        target = workspace / "rendered"
        target.mkdir()
        return str(target)

    rendered = render_work_orders(
        prepared["resource"],
        {
            "items": [item.model_dump() for item in request.items],
            "preparation_id": identity.hex,
            "accepted_warning_ids": prepared["view"]["warning_ids"],
        },
        make_run_dir=output,
    )
    pages = PdfReader(rendered["merged_path"]).pages
    assert len(pages) == 5
    assert "EARLY DRAWING" in pages[1].extract_text()
    assert "LATE DRAWING" in pages[2].extract_text()
    assert "EARLY DRAWING" in pages[4].extract_text()
    assert sorted(reads) == ["drawing-a", "drawing-b"]
    assert sha256((source.directory / "snapshot.db").read_bytes()).hexdigest() == before
    assert Path(prepared["resource"]["path"]).is_relative_to(workspace)


@pytest.mark.parametrize("change", ["source", "policy", "library"])
def test_other_retained_basis_creates_no_output(retained, change):
    request, source, policy, library, workspace = retained
    value = request.model_dump(mode="json")
    if change == "policy":
        value["policy_revision"] = 2
    elif change == "source":
        value["generation_id"] = "f" * 64
    else:
        value["library"]["generation_id"] = "f" * 64
    with pytest.raises(ValueError, match="basis differs"):
        prepare_individual(
            IndividualPreparationQuery.model_validate_json(encoded(value)),
            source,
            policy,
            library,
            preparation_id=uuid4(),
            policy_revision=1,
            directory=workspace,
        )
    assert list(workspace.iterdir()) == []


def test_changed_selected_original_is_never_adopted(retained):
    request, source, policy, library, workspace = retained
    selected = next(row for row in library.metadata()["files"] if row["itemId"] == "drawing-b")
    (library.directory / selected["storageKey"]).write_bytes(b"replacement")
    with pytest.raises(LibraryError):
        prepare_individual(
            request, source, policy, library, preparation_id=uuid4(), policy_revision=1, directory=workspace
        )
    assert not list(workspace.rglob("*.json"))


@pytest.mark.parametrize(
    "items",
    [
        [],
        [{"part_number": "COMP", "qty": 0}],
        [{"part_number": "COMP", "qty": True}],
        [{"part_number": "COMP", "qty": 1.5}],
        [{"part_number": "COMP", "qty": 1}, {"part_number": " comp ", "qty": 2}],
    ],
)
def test_manual_selection_rejects_empty_invalid_or_duplicate_roots(retained, items):
    value = retained[0].model_dump(mode="json") | {"items": items}
    with pytest.raises(ValidationError):
        IndividualPreparationQuery.model_validate_json(encoded(value))


def test_public_selection_cannot_supply_output_or_drawing_paths(retained):
    value = retained[0].model_dump(mode="json") | {"output_path": "caller-selected", "drawings_path": "caller-selected"}
    with pytest.raises(ValidationError):
        IndividualPreparationQuery.model_validate_json(encoded(value))


@pytest.mark.parametrize("excluded", [False, True])
def test_unconfigured_library_preserves_explicit_exclusion_before_warning(retained, excluded):
    request, source, policy, _library, workspace = retained
    value = request.model_dump(mode="json") | {"library": None, "items": [{"part_number": "COMP", "qty": 2}]}
    request = IndividualPreparationQuery.model_validate_json(encoded(value))
    values = policy.model_dump(mode="json")
    values["overrides"][0]["has_print"] = False if excluded else None
    policy = type(policy).model_validate_json(encoded(values))
    prepared = prepare_individual(
        request, source, policy, None, preparation_id=uuid4(), policy_revision=1, directory=workspace
    )
    payload = read_preparation(prepared["resource"])
    resolution = payload["packets"][0]["drawing"]
    assert resolution["exclusion"] == ("explicit_exclusion" if excluded else None)
    assert [problem["reason"] for problem in resolution["problems"]] == ([] if excluded else ["root_unavailable"])
    assert prepared["view"]["missing_drawings"] == ([] if excluded else ["COMP"])
    assert not (workspace / "selected-originals").exists()


def test_custom_filename_missing_never_uses_suffix_associations(retained):
    request, source, policy, library, workspace = retained
    values = policy.model_dump(mode="json")
    values["overrides"][0]["print_file"] = "UTLN-TEST.pdf"
    policy = type(policy).model_validate_json(encoded(values))
    value = request.model_dump(mode="json") | {"items": [{"part_number": "COMP", "qty": 2}]}
    request = IndividualPreparationQuery.model_validate_json(encoded(value))
    prepared = prepare_individual(
        request, source, policy, library, preparation_id=uuid4(), policy_revision=1, directory=workspace
    )
    packet = read_preparation(prepared["resource"])["packets"][0]
    assert packet["drawing"]["files"] == []
    assert [problem["reason"] for problem in packet["drawing"]["problems"]] == ["custom_file_missing"]
    assert not (workspace / "selected-originals").exists()


def test_existing_staging_is_preserved_and_never_adopted(retained):
    request, source, policy, library, workspace = retained
    staging = workspace / "selected-originals"
    staging.mkdir()
    prior = staging / "prior.pdf"
    prior.write_bytes(b"prior failed attempt evidence")
    with pytest.raises(FileExistsError):
        prepare_individual(
            request, source, policy, library, preparation_id=uuid4(), policy_revision=1, directory=workspace
        )
    assert prior.read_bytes() == b"prior failed attempt evidence"
    assert list(staging.iterdir()) == [prior]
