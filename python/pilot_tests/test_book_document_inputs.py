"""Run Book preflight, PDF and print-group generation on admitted service inputs."""

import json
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from pypdf import PdfReader

from book_builder.contract_json import read_object
from book_builder.service.book_documents import prepare_book, render_retained_book
from book_builder.service.book_queries import BookPreparationQuery, BookSections
from book_builder.service.document_protocol import DocumentWork, encode_work
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.report_work import PrepareBook, ReportAttempt
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401
from tests.test_source_generation import prepare as prepare_source
from tests.test_source_generation import source_files


def book_query(source, library, **kwargs):
    return BookPreparationQuery(
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date(2026, 11, 5),
        library={"resource_id": library.resource.resource_id, "generation_id": library.generation_id},
        **kwargs,
    )


def prepare(query, source, policy, library, workspace, *, revision=1):
    return prepare_book(
        query,
        source,
        policy,
        library,
        preparation_id=uuid4(),
        policy_revision=revision,
        directory=workspace,
        templates=None,
    )


@pytest.mark.parametrize("scope", [{"aerials": ("UTLN-TEST",)}, {"sales_order": ("SO1",)}])
def test_book_preparation_replays_readonly_service_generation(retained, scope, tmp_path):  # noqa: F811
    _, _, policy, library, workspace = retained
    source = prepare_source(
        tmp_path / "book-source",
        source_files(tmp_path / "book-source-input", stock=100, sales_quantity=5),
    )
    source_file = source.directory / "snapshot.db"
    original_source = sha256(source_file.read_bytes()).hexdigest()
    query = book_query(
        source,
        library,
        **scope,
        forced_work_order_part_numbers=("COMP",),
        sections=BookSections(checklist=False, production_orders_report=True),
    )
    prepared = prepare(query, source, policy, library, workspace)
    stored = Path(prepared["resource"]["path"]).read_bytes()
    payload = read_object(stored)
    assert payload["root_parts"] == ["UTLN-TEST"]
    [packet] = [row for _, row in payload["packets"]]
    [unit] = packet["units"]
    assert unit["sales_order"] == "SO1"
    [component] = packet["tree"]
    assert component["qty_required"] == 10
    assert component["ticket_type"] == "CNC Plasma"
    assert payload["planning"]["as_of_date"] == "2026-11-05"
    assert payload["planning"]["authoritative_path"] == "canonical"
    assert payload["planning"]["writes_permitted"] is False
    assert payload["report"]["planning"]["snapshot_id"] == payload["planning"]["snapshot_id"]
    assert payload["report"]["items"][0]["qty_required"] == 50
    assert sha256(source_file.read_bytes()).hexdigest() == original_source

    directory = workspace.with_name("book-generation")
    directory.mkdir()
    result = render_retained_book(
        stored,
        preparation_sha256=sha256(stored).hexdigest(),
        confirmation=query.content()
        | {
            "preparation_id": prepared["view"]["preparation_id"],
            "accepted_warning_ids": prepared["view"]["warning_ids"],
        },
        origin=workspace,
        directory=directory,
        delivery_mode="print",
    )
    first, *_, last = result["print_jobs"]
    assert first["section_names"][0] == "cover" and not first["staple"]
    assert last["section_names"] == ["production_orders_report"] and last["staple"]
    [work_order] = [group for group in result["print_jobs"] if "wo_COMP" in group["section_names"]]
    assert work_order["section_names"] == ["wo_COMP", "drawing_COMP"]
    pages = [page.extract_text() for page in PdfReader(work_order["output_path"]).pages]
    assert "EARLY DRAWING" in pages[1] and all("LATE DRAWING" not in page for page in pages)
    for group in result["print_jobs"]:
        path = Path(group["output_path"])
        assert path.parent == directory / "book"
        assert group["artifact"]["sha256"] == sha256(path.read_bytes()).hexdigest()
        assert group["artifact"]["page_count"] == len(PdfReader(path).pages)


def test_book_preparation_refuses_missing_checklist_and_mismatched_basis(retained):  # noqa: F811
    _, source, policy, library, workspace = retained
    query = book_query(source, library, aerials=("UTLN-TEST",), sections=BookSections(checklist=True))
    with pytest.raises(ValueError, match="basis differs"):
        prepare(query, source, policy, library, workspace, revision=2)
    assert not list(workspace.iterdir())

    with pytest.raises(ValueError, match="Missing Production Checklist template"):
        prepare(query, source, policy, library, workspace)
    assert not list(workspace.rglob("*.pdf"))
    assert not list(workspace.rglob("*.json"))


@pytest.mark.parametrize("scope", [{}, {"aerials": ("UTLN-TEST",), "sales_order": ("SO1",)}])
def test_book_selection_requires_one_scope(retained, scope):  # noqa: F811
    _, source, _, library, _ = retained
    with pytest.raises(ValidationError, match="Choose either"):
        book_query(source, library, **scope, sections=BookSections())


@pytest.mark.parametrize(
    ("scope", "reason"),
    [
        ({"aerials": ("UTLN-TEST", "MISSING-AERIAL")}, "Book root is unavailable"),
        ({"sales_order": ("SO1", "MISSING-ORDER")}, "Book Sales Order is unavailable"),
    ],
)
def test_book_preflight_rejects_partial_selection(retained, scope, reason):  # noqa: F811
    _, source, policy, library, workspace = retained
    query = book_query(source, library, **scope, sections=BookSections(checklist=False))
    with pytest.raises(ValueError, match=reason):
        prepare(query, source, policy, library, workspace)
    assert not list(workspace.iterdir())


def test_book_from_verified_view_matches_dedicated_capture_and_rejects_different_basis(retained, tmp_path, monkeypatch):  # noqa: F811
    _, source, policy, library, _ = retained
    query = book_query(
        source,
        library,
        sales_order=("SO1",),
        forced_work_order_part_numbers=("COMP",),
        sections=BookSections(checklist=False, production_orders_report=True),
    )
    with LocalInventoryViews().open(source, policy, query.business_date) as view:
        params = query.model_dump(mode="json")
        warm = view.read("book_plan", params)["result"]
        assert warm
        assert view.read("book_plan", {**params, "sales_order": ["missing"]})["result"] is None

    def capture(name, supplied_policy=policy, **changes):
        destination = tmp_path / name
        destination.mkdir()
        # Pin random per-attempt file names so every selection and PDF descriptor is comparable.
        identifiers = iter(UUID(int=i) for i in range(2, 20))
        monkeypatch.setattr("book_builder.retained_bytes.uuid4", lambda: next(identifiers))
        monkeypatch.setattr("book_builder.service.document_drawings.uuid4", lambda: next(identifiers))
        result = prepare_book(
            query,
            source,
            supplied_policy,
            library,
            preparation_id=UUID(int=1),
            policy_revision=query.policy_revision,
            directory=destination,
            templates=None,
            **changes,
        )
        # Absolute original locations differ with each owned attempt directory.
        raw = read_object(Path(result["resource"]["path"]).read_bytes())
        return json.dumps(raw, sort_keys=True).replace(json.dumps(str(destination))[1:-1], "OWNED")

    expected = capture("cold")

    def no_second_read(*args):
        raise AssertionError("A verified warm calculation must not reopen the source")

    monkeypatch.setattr(type(source), "open_reader", no_second_read)
    assert capture("warm", supplied_policy=None, book_plan=warm) == expected
    with pytest.raises(ValueError, match="basis differs"):
        capture("missing-policy", supplied_policy=None)
    command = PrepareBook.model_validate_json(json.dumps({**query.model_dump(mode="json"), "command_id": str(uuid4())}))
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
    encoded = json.loads(encode_work(attempt, source, policy, policy_revision=1, library=library, book_plan=warm))
    assert encoded["policy"] is None and encoded["book"]["plan"] == warm and encoded["policy_revision"] == 1
    with pytest.raises(ValidationError, match="requires the admitted source and policy"):
        DocumentWork.model_validate_json(json.dumps({**encoded, "book": {**encoded["book"], "plan": None}}))
    with pytest.raises(ValidationError, match="differs from its retained selection"):
        DocumentWork.model_validate_json(json.dumps({**encoded, "policy_revision": 2}))
    query = query.model_copy(update={"forced_work_order_part_numbers": ()})
    with pytest.raises(ValueError, match="differs from its admitted selection"):
        capture("mismatch", supplied_policy=None, book_plan=warm)
    query = query.model_copy(update={"forced_work_order_part_numbers": ("COMP",), "policy_revision": 2})
    with pytest.raises(ValueError, match="differs from its admitted selection"):
        capture("other-revision", supplied_policy=None, book_plan=warm)
