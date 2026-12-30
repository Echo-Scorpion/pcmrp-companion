"""Retained Book and individual evidence from disposable document captures. No release is performed."""

import base64
import json
from datetime import UTC, date, datetime
from hashlib import sha256
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service import bom_dispatch_evidence
from book_builder.service.bom_analysis_index import AnalysisIndex
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_workspace import read_workspace
from book_builder.service.bom_workspace_values import WorkspaceQuery, WorkspaceReadResponse
from book_builder.service.book_documents import prepare_book
from book_builder.service.book_queries import BookPreparationQuery, BookSections
from book_builder.service.book_results import managed_book_preparation
from book_builder.service.individual_documents import prepare_individual
from book_builder.service.individual_queries import IndividualPreparationQuery, ManualWorkOrder
from book_builder.service.individual_results import managed_individual_preparation
from book_builder.service.report_work import GenerateBook, PrepareBook, PrepareIndividual
from pilot_tests.test_engineering_bom import source
from pilot_tests.test_service_policy import baseline

ACTOR = SimpleNamespace(sid="S-1-5-21-1-2-3-1001")
PARENT = "UTLN-TEST"
EFFECTIVE = "2026-10-14"


@pytest.fixture(autouse=True)
def no_dispatch_by_default(monkeypatch):
    monkeypatch.setattr(bom_dispatch_evidence, "_supervisor", lambda *_: None)


def preparation(source, kind, directory):
    directory.mkdir()
    identity = uuid4()
    basis = dict(generation_id=source.generation_id, policy_revision=1, business_date=date(2026, 10, 10), library=None)
    options = dict(preparation_id=identity, policy_revision=1, directory=directory)
    if kind == "book":
        q = BookPreparationQuery(
            **basis, sales_order=("SO1",), sections=BookSections(checklist=False, production_orders_report=False)
        )
        command = PrepareBook(command_id=uuid4(), **q.model_dump())
        prepared = prepare_book(q, source, baseline(), None, **options, templates=None)
        result = managed_book_preparation(prepared, q, directory)
    else:
        q = IndividualPreparationQuery(**basis, items=(ManualWorkOrder(part_number=PARENT, qty=1),))
        command = PrepareIndividual(command_id=uuid4(), **q.model_dump())
        prepared = prepare_individual(q, source, baseline(), None, **options)
        result = managed_individual_preparation(prepared, q, directory)
    payload = json.dumps(result).encode()
    request = command.model_dump_json().encode()
    return dict(
        job_id=identity,
        actor_sid=ACTOR.sid,
        command_id=command.command_id,
        operation="prepare",
        created_at=datetime(2026, 10, 10, tzinfo=UTC),
        state="completed",
        related_preparation_id=None,
        result=payload,
        result_sha256=sha256(payload).digest(),
        request=request,
        request_sha256=sha256(request).digest(),
        **basis,
    )


@pytest.fixture(scope="module")
def packets(tmp_path_factory):
    root = tmp_path_factory.mktemp("bom-retained")
    (root / "sources").mkdir()
    original = source(
        root / "sources",
        quantity=1,
        revision="B",
        assemblies=(PARENT,),
        stock_units={"SUB": "EA"},
        native_rows=[dict(BOMNO=PARENT, PARTNO="SUB", ITEMNO=10, QTY=1, REFDESMEMO="Check left edge")],
    )
    return [preparation(original, kind, root / kind) for kind in ("book", "individual")]


class Correction:
    def __init__(self):
        self.analysis_index = AnalysisIndex()

    def get_part(self, n):
        return {"REV_LEVEL": "C", "PARTNO": n, "UOM": "EA"} if n in {PARENT, "SUB"} else None

    def get_bom_components(self, n):
        return [dict(PARTNO="SUB", ITEMNO="10", QTYPER=1, REFDESMEMO="Verify left-hole spacing")]

    def stock_units(self, numbers):
        return {n: "EA" for n in numbers}


class Jobs:
    """A bounded retained job store. The real decoders still own integrity and basis checks."""

    def __init__(self, rows):
        self.rows = rows

    def execute(self, sql, params):
        if "companion_service.bom_workspace_events" in sql:
            assert "job_id" in sql and PARENT in params and "revision=0" in sql
            self.found = []
            return self
        assert "companion_service.report_jobs" in sql and "actor_sid" in sql and ACTOR.sid in params
        self.found = [r for r in self.rows if r["actor_sid"] == ACTOR.sid]
        if "operation='generate'" in sql:
            self.found = [
                r for r in self.found if r["operation"] == "generate" and r["related_preparation_id"] in params
            ]
        elif "operation='prepare'" in sql:
            self.found = [r for r in self.found if r["operation"] == "prepare"]
        if "job_id=%s" in sql:
            self.found = [r for r in self.found if r["job_id"] in params]
        return self

    def fetchall(self):
        return self.found

    def fetchone(self):
        return self.found[0] if self.found else None


def review(packets, provider=None, **fields):
    reader = Correction()
    header, _ = source_structure(reader, PARENT, analysis_only=True)
    query = WorkspaceQuery.model_validate_json(
        json.dumps(
            {
                "query": dict(
                    action="production_review",
                    parent_part_number=PARENT,
                    revision=0,
                    **header,
                    effective_date=EFFECTIVE,
                    **fields,
                ),
            }
        )
    ).query
    response = read_workspace(Jobs(packets), reader, query, actor=ACTOR, release_evidence=provider)
    return WorkspaceReadResponse.model_validate_json(
        json.dumps(
            dict(
                contract="companion-v1",
                context={"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": ACTOR.sid},
                result=response,
            )
        )
    ).result


def test_retained_preparations_compare_actual_revision_and_instruction_without_claiming_release(packets):
    originals = [row["result"] for row in packets]
    view = review(packets)
    assert not view.release_records_available
    assert len(view.rows) == 2
    book, individual = view.rows
    assert book.kind == "book" and book.sales_order == "SO1" and book.need_by == "2026-10-20"
    assert book.overlap == "possible" and individual.overlap == "uncertain"
    assert individual.kind == "individual"
    for row in view.rows:
        assert row.stage == "prepared" and row.captured_revision == "B"
        [change] = row.changes
        assert change.before.reference == "Check left edge" and change.after.reference == "Verify left-hole spacing"
        assert "reference" in change.fields
    assert "output_dir" not in view.model_dump_json() and "customer" not in view.model_dump_json().lower()
    assert [row["result"] for row in packets] == originals


def test_invalid_private_and_unmatched_records_do_not_produce_a_verified_link(packets):
    damaged = packets[0] | {"result": packets[0]["result"] + b" "}
    other = packets[1] | {"actor_sid": "another owner"}
    evidence = review([damaged, other])
    assert not evidence.rows and evidence.unreadable == 1
    mismatch = review(packets, serial_scope="different serial")
    assert all(row.overlap == "uncertain" for row in mismatch.rows)


def released(number, **updates):
    return dict(
        job_id=f"WO-{number:016X}",
        released_at=datetime(2026, 10, 11, tzinfo=UTC),
        approved_at=None,
        status="active",
        source={
            "part_number": PARENT,
            "quantity": "7",
            "unit": "EA",
            "revision": "B",
            "generation_id": "a" * 64,
            "bom_fingerprint": "b" * 64,
            "build_on": "2026-10-12",
            "required_on": "2026-10-19",
            "demand": {"sales_order": "SO14", "serial": "L-17"},
            "components": [
                dict(
                    part_number="SUB",
                    item_number="10",
                    per_assembly="1.000",
                    quantity="7",
                    unit="EA",
                    instruction="Check left edge",
                )
            ],
            "native_comments": ["Private unrelated comment"],
            "packet": None,
            **updates,
        },
        route={"revision": "SHOP-B", "operations": [{"worker_sids": ["Private assignment"]}]},
    )


def test_job_revision_comes_from_retained_dispatch_even_without_a_document(packets, monkeypatch):
    jobs = [released(1), released(2)]

    def visible(_db, actor, parent, **filters):
        assert actor == ACTOR and parent == PARENT
        if filters.get("preparation_id"):
            return []
        allowed = filters.get("job_ids") or {row["job_id"] for row in jobs}
        return [r for r in jobs if r["job_id"] in allowed][filters["offset"] :][: filters["limit"]]

    monkeypatch.setattr(bom_dispatch_evidence, "visible_jobs", visible)
    view = review(packets[:1])
    assert [r.stage for r in view.rows] == ["prepared", "released", "released"]
    assert view.dispatch_scanned == 2 and view.release_records_available
    assert all(r.overlap == "possible" for r in view.rows)
    job = view.rows[-1]
    assert job.release_id == jobs[1]["job_id"] and job.kind == "dispatch"
    assert job.preparation_id is None and job.packet is None and not job.generated_ids
    assert job.captured_revision == "B" and job.generation_id == "a" * 64 and "SHOP-B" in job.release_reference
    (change,) = job.changes
    assert change.fields == ("reference",) and change.before.quantity == 1
    assert change.before.reference == "Check left edge" and change.after.reference == "Verify left-hole spacing"
    assert "Private" not in view.model_dump_json()
    assert len(review(packets[:1], preparation_id=packets[0]["job_id"].hex).rows) == 1
    query = dict(release_id=jobs[0]["job_id"])
    (exact,) = review(packets[:1], serial_scope="l-17", **query).rows
    assert exact.release_id == jobs[0]["job_id"] and exact.overlap == "possible"
    (different,) = review(packets[:1], serial_scope="L-18", **query).rows
    assert different.overlap == "uncertain"
    jobs[0]["source"]["revision"] = ""
    (unknown,) = review([], **query).rows
    assert unknown.overlap == "uncertain" and unknown.captured_revision is None
    jobs[0].update(status="approved", approved_at="2026-10-12T11:15:00Z")
    assert review([], **query).rows[0].overlap == "earlier"
    jobs[0].update(status="correction_review")
    assert review([], **query).rows[0].overlap == "uncertain"
    jobs[:] = [released(i) for i in range(11)]
    page = review([])
    assert len(page.rows) == page.dispatch_scanned == 8 and page.next_offset == 8
    last = review([], offset=page.next_offset)
    assert len(last.rows) == 3 and last.next_offset is None
    assert set(r.release_id for r in page.rows).isdisjoint(r.release_id for r in last.rows)


def test_two_independently_verified_releases_can_link_to_one_retained_preparation(packets):
    from book_builder.service.bom_release_evidence import ReleasedJob

    def releases(_db, actor, preparation_id):
        assert actor is ACTOR
        return [
            ReleasedJob(
                preparation_id=preparation_id,
                result_sha256=packets[0]["result_sha256"].hex(),
                job_id=job,
                parent_part_number=PARENT,
                revision="B",
                packet=1,
                positions=(),
                released_on=date(2026, 10, 12),
                closed_on=None,
                reference="Signed release " + job,
            )
            for job in ("WO-11", "WO-12")
        ]

    view = review([packets[0]], releases)
    assert view.release_records_available
    assert [row.stage for row in view.rows] == ["prepared", "released", "released"]
    assert [row.release_id for row in view.rows[1:]] == ["WO-11", "WO-12"]
    assert all(row.overlap == "possible" for row in view.rows)


def test_stale_release_reference_does_not_create_a_released_job_and_completed_work_is_separate(packets):
    from book_builder.service.bom_release_evidence import ReleasedJob

    def releases(_db, _actor, identity):
        return [
            ReleasedJob(
                preparation_id=identity,
                result_sha256=digest,
                job_id=job,
                parent_part_number=PARENT,
                revision="B",
                packet=1,
                positions=(),
                released_on=date(2026, 10, 11),
                closed_on=date(2026, 10, 13),
                reference="Signed " + job,
            )
            for job, digest in (("STALE", "0" * 64), ("CLOSED", packets[0]["result_sha256"].hex()))
        ]

    result = review([packets[0]], releases)
    assert len(result.rows) == 2
    assert result.rows[1].release_id == "CLOSED" and result.rows[1].overlap == "earlier"
    assert "STALE" not in result.model_dump_json()
    assert any("did not match" in reason for reason in result.rows[0].evidence)


def test_repeated_child_paths_remain_independent_and_renumbered_items_need_review():
    from book_builder.service.bom_packet_occurrences import compare_instructions, occurrences

    child = dict(
        part_number="SUB",
        rev_level="B",
        children=[dict(part_number="SEAL", item_number="20", qty_per=2, uom="EA", refdesmemo="Retain", children=[])],
    )
    packet = dict(
        kind="individual_work_order",
        packets=[dict(part_number="FRAME", root=dict(rev_level="C", children=[child, child]))],
    )
    left, right = occurrences(packet, "SUB")
    assert left.positions == (1,) and right.positions == (2,)
    [difference] = compare_instructions(
        left.children, [dict(part_number="SEAL", item_number="30", reference="Check edge", quantity=2, unit="EA")]
    )
    assert difference["change"] == "review"
    assert set(difference["fields"]) == {"item_number", "reference"}


def test_completed_generation_is_separate_from_a_release_and_never_exposes_file_labels(packets):
    prepared = packets[0]
    view = json.loads(prepared["result"])["view"]
    command = GenerateBook(
        command_id=uuid4(),
        preparation_id=prepared["job_id"],
        preparation_result_sha256=prepared["result_sha256"].hex(),
        generation_id=prepared["generation_id"],
        business_date=prepared["business_date"],
        policy_revision=1,
        delivery_mode="pdf",
        accepted_warning_ids=tuple(view["warning_ids"]),
    )
    request = command.model_dump_json().encode()
    original = uuid4().hex
    payload = json.dumps(
        dict(
            schema="managed-book-originals-1",
            preparation_id=prepared["job_id"].hex,
            source=view["source"],
            delivery_mode="pdf",
            originals=[
                dict(
                    artifact=dict(
                        version=1,
                        artifact_id=original,
                        sha256="1" * 64,
                        byte_length=100,
                        page_count=1,
                        page_sizes=[[42, 42]],
                    ),
                    relative_path=f"originals/{original}.pdf",
                    section_names=["Misleading revision Z"],
                    staple=False,
                )
            ],
        )
    ).encode()
    generated = prepared | dict(
        operation="generate",
        job_id=uuid4(),
        command_id=command.command_id,
        request=request,
        request_sha256=sha256(request).digest(),
        result=payload,
        result_sha256=sha256(payload).digest(),
        related_preparation_id=prepared["job_id"],
    )
    result = review([prepared, generated])
    [row] = result.rows
    assert row.stage == "generated" and row.captured_revision == "B"
    assert row.generated_ids == (generated["job_id"].hex,) and row.release_id is None
    assert "Misleading" not in result.model_dump_json() and "originals/" not in result.model_dump_json()
    changed = review([prepared, generated | {"result_sha256": b"x" * 32}])
    assert changed.rows[0].stage == "prepared" and not changed.rows[0].generated_ids


def test_legacy_flat_book_does_not_inherit_the_current_revision_or_need_date(packets):
    prepared = packets[0]
    result = json.loads(prepared["result"])
    capture = json.loads(base64.b64decode(result["resource"]["data_base64"]))
    unit = capture["packets"][0][1]["units"][0]
    del unit["bom_review"]
    data = json.dumps(capture).encode()
    result["resource"].update(
        byte_length=len(data), sha256=sha256(data).hexdigest(), data_base64=base64.b64encode(data).decode()
    )
    payload = json.dumps(result).encode()
    [row] = review([prepared | dict(result=payload, result_sha256=sha256(payload).digest())]).rows
    assert row.captured_revision is None and row.need_by is None and row.overlap == "uncertain"
