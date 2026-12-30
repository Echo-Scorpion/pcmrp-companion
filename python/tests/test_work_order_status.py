"""No packet, print, stock or transfer can substitute for released job evidence."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from book_builder.bridge_assertions import Actor
from book_builder.service.api_contract import DocumentNotFound
from book_builder.service.individual_api import IndividualStatusQuery
from book_builder.service.work_order_evidence import (
    DispatchSnapshot,
    JobOperation,
    JobRelease,
    MaterialEvidence,
    MaterialEvidenceLine,
    MaterialMovement,
    OperationEvidence,
)
from book_builder.service.work_order_status import inspect_packet

NOW = datetime(2026, 12, 24, 12, tzinfo=UTC)
STAMP = {"observed_at": NOW - timedelta(seconds=15), "valid_until": NOW + timedelta(minutes=2)}
JOB = {"job_id": "JOB-87", "release_id": "REL-3", "routing_revision": "ROUTE-42"}
EVIDENCE = JOB | STAMP | {"corrections_approved": True}
ACTOR = Actor("S-1-5-21-1-2-3-1001", uuid4())
INSTANCE = uuid4()
DOCUMENT = UUID("11111111-2222-3333-4444-555555555555")
PREPARED = "a" * 32


def sample(revision="R1"):
    component = SimpleNamespace(part_number="CLIP", item_number="10", uom="EA", qty_required=2, description="Clip")
    root = SimpleNamespace(rev_level=revision, children=[component])
    item = dict(part_number="BRKT", qty=8)
    pdf = SimpleNamespace(
        preparation_id=PREPARED,
        packets=[SimpleNamespace(**item, artifact=SimpleNamespace(sha256="b" * 64))],
    )
    reviewed = SimpleNamespace(preparation_id=PREPARED, packets=[SimpleNamespace(**item, root=root)])
    return pdf, reviewed


def release(**changes):
    return JobRelease.model_validate({
        **JOB, "part_number": "BRKT", "revision": "R1", "target": "8", "state": "in_progress",
        "operations": (
            JobOperation(operation_id="10", name="Cut", work_center="SAW", state="complete"),
            JobOperation(operation_id="20", name="Weld", work_center="CELL-2", state="in_progress"),
        ),
        **changes,
    })


def progress(**changes):
    return OperationEvidence.model_validate({
        **EVIDENCE, "operation_id": "20", "confirmed_at": NOW - timedelta(minutes=1),
        "good": "5", "scrap": "1", "in_process": "2",
        "replacement_decision": "pending", "replacement_quantity": "1", **changes,
    })


def movement(identity="M1", quantity="6", parent=None, **changes):
    return MaterialMovement.model_validate({
        "movement_id": identity, "kind": "return" if parent else "issue", "quantity": quantity,
        "original_issue_id": parent, "posted_at": NOW - timedelta(minutes=1), **changes,
    })


def line(*movements, **changes):
    return MaterialEvidenceLine.model_validate({
        "component_number": 1, "item_number": "10", "part_number": "CLIP", "uom": "EA",
        "required": "10", "movements": tuple(movements), **changes,
    })


def materials(*lines, **changes):
    return MaterialEvidence.model_validate({
        **EVIDENCE, "complete": True,
        "lines": tuple(lines) or (line(movement(), movement("M2", "1", "M1")),), **changes,
    })


class Reader:
    def __init__(self, *, no_release=False, job=None, actuals=None, ledger=None, **changes):
        self.job = None if no_release else job or release()
        self.actuals = actuals
        self.ledger = ledger
        self.changes = changes
        self.reads = []

    def read_dispatch(self, actor, packet):
        assert actor is ACTOR and packet.document_job_id == DOCUMENT.hex and packet.instance_id == str(INSTANCE)
        self.reads.append(packet)
        return DispatchSnapshot.model_validate({
            **STAMP, "packet": packet, "release": self.job, "progress": self.actuals, **self.changes,
        })

    def read_materials(self, actor, packet, job):
        assert actor is ACTOR and packet == self.reads[0] and job == self.job
        self.reads.append(job)
        return self.ledger


def inspect(reader=None, *, revision="R1", pick_lists=True):
    return inspect_packet(
        ACTOR, INSTANCE, DOCUMENT, *sample(revision), 1,
        dispatch=reader, pick_lists=reader if pick_lists else None, now=NOW,
    )


def test_document_and_unconnected_adapters_never_claim_release_or_material():
    status = inspect()
    assert status.reference == "WO-11111111-22223333-44445555-55555555-001"
    assert status.packet.preparation_id == PREPARED and status.packet.artifact_sha256 == "b" * 64
    assert status.packet.quantity == 8 and status.components[0].packet_required == "16"
    assert status.state == "unconnected" and status.release is status.progress is status.materials is None
    reader = Reader(no_release=True, ledger=materials())
    status = inspect(reader)
    assert status.state == "preparation_only" and len(reader.reads) == 1
    assert status.release is status.progress is status.materials is None


def test_identify_generated_document_and_ordinal_before_touching_either_provider():
    reader = Reader()
    for number in (0, 2):
        with pytest.raises(DocumentNotFound):
            inspect_packet(ACTOR, INSTANCE, DOCUMENT, *sample(), number, dispatch=reader, pick_lists=reader, now=NOW)
    pdf, review = sample()
    for key, value in (("part_number", "OTHER"), ("qty", 9)):
        pdf, review = sample()
        setattr(pdf.packets[0], key, value)
        with pytest.raises(DocumentNotFound):
            inspect_packet(ACTOR, INSTANCE, DOCUMENT, pdf, review, 1, dispatch=reader, pick_lists=reader, now=NOW)
    assert not reader.reads
    for extra in ({"compare_book_id": PREPARED}, {"released": True}, {"movements": []}, {"actor": "OTHER"}):
        with pytest.raises(ValidationError):
            IndividualStatusQuery.model_validate({"job_id": DOCUMENT.hex, "packet_number": 1, **extra})


def test_approved_job_progress_and_original_movements_are_independent_of_the_paper_quantity():
    reader = Reader(actuals=progress(), ledger=materials())
    status = inspect(reader)
    assert status.state == "verified" and status.release == reader.job
    assert status.release.operations[-1].name == "Weld" and status.progress.operation_id == "20"
    assert (status.progress.good, status.progress.scrap, status.progress.in_process) == ("5", "1", "2")
    assert status.progress.remaining_good == "3" and status.progress.replacement_decision == "pending"
    assert status.progress.replacement_quantity == "1"
    [balance] = status.materials.lines
    assert (balance.required, balance.issued, balance.returned, balance.outstanding) == ("10", "6", "1", "5")
    assert balance.movements[-1].original_issue_id == balance.movements[0].movement_id
    public = json.loads(status.model_dump_json())
    assert ACTOR.sid not in str(public) and "labor" not in str(public) and len(reader.reads) == 2


@pytest.mark.parametrize("change", [
    {"valid_until": NOW}, {"observed_at": NOW + timedelta(seconds=1)},
    {"job": release(revision="R2")}, {"job": release(part_number="OTHER")},
    {"packet": inspect().packet.model_copy(update={"packet_number": 2})},
])
def test_stale_or_unrelated_dispatch_never_unlocks_material_lookups(change):
    reader = Reader(**change)
    status = inspect(reader)
    assert status.state == "unverified" and status.release is status.progress is status.materials is None
    assert len(reader.reads) == 1


def test_missing_revision_cannot_verify_a_release_and_denied_or_absent_authority_stays_unknown():
    assert inspect(Reader(), revision="").state == "unverified"

    class Unavailable(Reader):
        def read_dispatch(self, actor, packet):
            raise PermissionError("private provider detail")

    assert inspect(Unavailable()).state == "unverified"
    status = inspect(Reader(), pick_lists=False)
    assert status.state == "verified" and status.progress is status.materials is None


@pytest.mark.parametrize("change", [
    {"job_id": "OTHER"}, {"release_id": "OLD"}, {"routing_revision": "OLD"},
    {"valid_until": NOW}, {"corrections_approved": False},
])
def test_missing_approval_stale_or_unrelated_actuals_do_not_replace_the_verified_release(change):
    status = inspect(Reader(actuals=progress(**change), ledger=materials(**change)))
    assert status.state == "verified" and status.progress is status.materials is None


def test_approved_progress_must_identify_a_confirmed_step_and_use_the_released_target():
    for change in ({"operation_id": "30"}, {"confirmed_at": NOW}):
        assert inspect(Reader(actuals=progress(**change))).progress is None
    status = inspect(Reader(job=release(target="4"), actuals=progress()))
    assert status.progress.remaining_good == "0" and status.progress.over_target == "1"
    assert status.packet.quantity == 8 and status.release.target == "4"


@pytest.mark.parametrize("ledger", [
    materials(complete=False), materials(line(movement(), part_number="OTHER")),
    materials(line(movement(), item_number="OTHER")), materials(line(movement(), uom="BOX")),
    materials(line(movement(), component_number=2)), materials(line(movement(), movement())),
    materials(line(movement("M2", "1", "missing"))),
    materials(line(movement(), movement("M2", "5", "M1"), movement("M3", "2", "M1"))),
    materials(line(movement(posted_at=NOW))), materials(line(movement()), line(movement("M2"))),
])
def test_partial_duplicate_unmatched_or_excess_returns_keep_the_requirement_unresolved(ledger):
    status = inspect(Reader(actuals=progress(), ledger=ledger))
    assert status.materials is None and status.progress.remaining_good == "3"


def test_explicit_empty_ledger_and_excess_issues_are_distinct_from_unknown_and_keep_decimal_precision():
    empty = inspect(Reader(ledger=materials(line()))).materials.lines[0]
    assert (empty.issued, empty.returned, empty.outstanding) == ("0", "0", "10")
    exact = materials(line(movement(quantity="10.3"), movement("M2", "0.1", "M1")))
    extra = inspect(Reader(ledger=exact)).materials.lines[0]
    assert extra.excess == "0.2" and extra.outstanding == "0"
    for bad in ({"quantity": "0"}, {"quantity": "-4"}, {"kind": "transfer"}, {"employee": "name"}):
        with pytest.raises(ValidationError):
            movement(**bad)


def test_scrap_reopens_a_requirement_without_fabricating_a_return_or_exceeding_the_issue():
    issue = movement()
    returned = movement("M2", "1", "M1")
    scrap = movement("M3", "2", "M1", kind="scrap")
    with_scrap = inspect(Reader(ledger=materials(line(issue, returned, scrap))))
    [balance] = with_scrap.materials.lines
    assert (balance.issued, balance.returned, balance.scrapped, balance.outstanding) == ("6", "1", "2", "7")
    invalid = scrap.model_copy(update={"quantity": "6"})
    assert inspect(Reader(ledger=materials(line(issue, returned, invalid)))).materials is None
    with pytest.raises(ValidationError):
        movement("M4", "1", kind="scrap")
