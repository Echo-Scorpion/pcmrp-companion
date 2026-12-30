"""Exercise the enrolled packet bridge without installing the optional schemas or opening a database."""

import json
import sys
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace as Obj
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Actor
from book_builder.service import report_service
from book_builder.service.report_work import ReportJob
from book_builder.service.store import Forbidden

ACTOR = Actor("S-1-5-21-1-2-3-1001", uuid4())
INSTANCE, DOCUMENT = uuid4(), uuid4()
SOURCE = "b" * 64
JOB = "WO-0123456789ABCDEF"
PREPARATION = "7" * 32
DATE = date(2026, 12, 24)
NOW = datetime.now(UTC) - timedelta(seconds=2)
RELEASED = NOW - timedelta(hours=2)
WHEN = NOW - timedelta(minutes=2)


class Database:
    def __init__(self):
        self.calls = []
        self.history = []
        self.releases = [
            {
                "job_id": JOB,
                "generation_id": SOURCE,
                "quantity": Decimal(8),
                "released_at": RELEASED,
                "required_on": DATE,
                "release_version": 1,
                "occurred_at": RELEASED,
                "kind": "release",
                "actor_sid": ACTOR.sid,
            }
        ]

    def execute(self, query, params):
        assert query.lstrip().startswith("SELECT ")
        if "dispatch_jobs" in query:
            assert params == (DOCUMENT.hex, "BRKT")
            self.calls.append("link")
            return Obj(fetchall=lambda: self.releases)
        assert "pick_journal" in query and params == (JOB,)
        self.calls.append("history")
        return Obj(fetchall=lambda: self.history)


class Store:
    database = Obj(instance_id=INSTANCE)

    def __init__(self, db):
        self.db = db

    @contextmanager
    def transaction(self, *, write=False):
        assert not write
        self.db.calls.append("read")
        yield self.db

    def state(self, db):
        assert db is self.db
        db.calls.append("enrollment")
        return {"instance_id": INSTANCE}


def operation(operation_id, state, good, scrap, work, unresolved="0", replacements="0"):
    return Obj(
        operation_id=operation_id,
        status=state,
        good=good,
        scrap=scrap,
        in_process=work,
        remaining=str(8 - int(good)),
        unresolved_scrap=unresolved,
        replacements=replacements,
    )


def event(kind, operation_id=2):
    return Obj(at=WHEN, action=Obj(kind=kind, operation_id=operation_id))


class Records:
    def __init__(self):
        self.db = Database()
        self.access = {"dispatch", "picking"}
        self.document = ReportJob(DOCUMENT, "generate", SOURCE, 3, DATE, "completed", 4, None)
        self.link = Obj(
            job_id=DOCUMENT.hex, preparation_id=PREPARATION, artifact_id="c" * 32, sha256="e" * 64, page_count=2
        )
        artifact = Obj(artifact_id=self.link.artifact_id, sha256=self.link.sha256, page_count=2)
        packet = Obj(part_number="BRKT", qty=8, artifact=artifact)
        self.pdf = Obj(preparation_id=PREPARATION, packets=[packet])
        child = Obj(part_number="CLIP", item_number="10", uom="EA", qty_required=1.25, qty_per=1.25, description="Clip")
        root = Obj(rev_level="R1", children=[child])
        self.prepared = Obj(preparation_id=PREPARATION, packets=[Obj(part_number="BRKT", qty=8, root=root)])
        self.component = Obj(
            line_id="CLIP-A", part_number="CLIP", item_number="10", unit="EA", per_assembly="1.25", quantity="10"
        )
        self.source = Obj(
            packet=self.link,
            part_number="BRKT",
            revision="R1",
            quantity="8",
            unit="EA",
            generation_id=SOURCE,
            policy_revision="3",
            build_on=DATE,
            required_on=DATE,
            components=[self.component],
        )
        self.route = Obj(
            revision="R-7",
            operations=[
                Obj(name="Cut", work_center="SAW", line_ids=()),
                Obj(name="Weld", work_center="CELL-2", line_ids=("CLIP-A",)),
            ],
        )
        self.snapshot = Obj(source=self.source, route=self.route, released_by=Obj(sid=ACTOR.sid))
        self.progress = Obj(
            status="active",
            pending_version=None,
            finished_at=None,
            operations=[operation(1, "finished", "8", "0", "0"), operation(2, "active", "5", "1", "2", "1")],
        )
        self.ledger = Obj(
            events=[event("finish", 1), event("start"), event("report")],
            released_at=RELEASED,
            progress=lambda now: self.progress,
        )
        self.service = Obj(instance_id=INSTANCE, _dispatch=None, _pick_lists=None, _work_order_store=Store(self.db))

    def guard(self, db, actor, system, *, supervise=False):
        assert db is self.db and actor == ACTOR
        assert supervise == (system == "dispatch")
        db.calls.append(system)
        if system not in self.access:
            raise Forbidden("not granted")

    def load_job(self, db, job_id, sid, supervisor):
        assert db is self.db and job_id == JOB and sid == ACTOR.sid and supervisor
        db.calls.append("replay")
        return self.snapshot, self.ledger

    def inspect(self):
        return report_service.ReportService.inspect_packet(
            self.service, ACTOR, self.document, self.pdf, self.prepared, 1
        )


@pytest.fixture
def facts(monkeypatch):
    records = Records()
    monkeypatch.setitem(sys.modules, "book_builder.service.systems", Obj(require_system=records.guard))
    monkeypatch.setitem(
        sys.modules,
        "book_builder.service.dispatch_repository",
        Obj(clock=lambda db: datetime.now(UTC), load_job=records.load_job, DispatchConflict=ValueError),
    )
    monkeypatch.setitem(sys.modules, "book_builder.service.picking_values", None)
    return records


def test_lazy_dispatch_and_authority_before_packet_lookup(facts, monkeypatch):
    facts.access.clear()
    denied = facts.inspect()
    assert denied.state == "unverified" and denied.release is denied.progress is denied.materials is None
    assert facts.db.calls == ["read", "enrollment", "dispatch"]
    facts.db.calls.clear()
    monkeypatch.setitem(sys.modules, "book_builder.service.dispatch_repository", None)
    assert facts.inspect().state == "unconnected"
    assert not facts.db.calls


def test_only_an_authorized_empty_search_can_confirm_preparation(facts):
    facts.db.releases.clear()
    assert facts.inspect().state == "preparation_only"
    assert facts.db.calls == ["read", "enrollment", "dispatch", "link"]


@pytest.mark.parametrize(
    ("name", "field", "value"),
    [
        ("link", "sha256", "1" * 64),
        ("link", "job_id", "1" * 32),
        ("link", "preparation_id", "1" * 32),
        ("link", "artifact_id", "1" * 32),
        ("link", "page_count", 1),
        ("source", "revision", ""),
        ("source", "part_number", "OTHER"),
        ("source", "revision", "R2"),
        ("source", "build_on", date(2026, 12, 25)),
        ("source", "quantity", "10"),
        ("source", "generation_id", "1" * 64),
        ("source", "policy_revision", "7"),
        ("source", "packet", None),
        ("component", "per_assembly", "0.5"),
        ("component", "quantity", "12"),
    ],
)
def test_a_similar_packet_does_not_unlock_dispatch_or_materials(facts, name, field, value):
    setattr(getattr(facts, name), field, value)
    result = facts.inspect()
    assert result.state == "unverified" and result.release is result.materials is None
    assert "picking" not in facts.db.calls


@pytest.mark.parametrize(
    "damage",
    [
        {"kind": "start"},
        {"release_version": 2},
        {"actor_sid": "OTHER"},
        {"occurred_at": WHEN},
        {"job_id": "OTHER"},
        {"quantity": Decimal(9)},
    ],
)
def test_corrupt_release_header_is_not_an_unreleased_packet(facts, damage):
    facts.db.releases[0].update(damage)
    assert facts.inspect().state == "unverified"


def test_dispatch_without_picking_exposes_only_the_matching_operation_and_current_release(facts):
    facts.access.remove("picking")
    status = facts.inspect()
    assert status.state == "verified" and status.materials is None
    assert status.release.job_id == JOB and status.release.routing_revision == "R-7"
    assert [step.state for step in status.release.operations] == ["complete", "in_progress"]
    assert (status.progress.operation_id, status.progress.good, status.progress.scrap) == ("2", "5", "1")
    assert status.progress.in_process == "2" and status.progress.remaining_good == "3"
    assert status.progress.replacement_decision == "pending" and status.progress.replacement_quantity == "1"
    assert ACTOR.sid not in status.model_dump_json()
    assert facts.db.calls == ["read", "enrollment", "dispatch", "link", "replay", "picking"]


def test_no_inferred_output_on_start_or_during_correction(facts):
    facts.ledger.events.pop()
    assert facts.inspect().progress is None
    facts.ledger.events.append(event("report"))
    facts.progress.status, facts.progress.pending_version = "correction_review", "4"
    current = facts.inspect()
    assert current.release.state == "correction_review" and current.progress is None
    facts.progress.status, facts.progress.pending_version = "active", None
    facts.progress.operations[1] = operation(2, "active", "5", "1", "3", replacements="1")
    facts.ledger.events.append(event("replace"))
    approved = facts.inspect()
    assert approved.progress.replacement_decision == "approved" and approved.progress.replacement_quantity == "1"


def test_unknown_routing_occurrence_and_unconfirmed_operation_totals_fail_closed(facts):
    facts.progress.operations[1].remaining = "0"
    partial = facts.inspect()
    assert partial.release.state == "in_progress" and partial.progress is None
    facts.route.operations[1].line_ids = ("UNKNOWN",)
    assert facts.inspect().state == "unverified"


def test_duplicate_release_or_packet_never_selects_the_first_match(facts):
    facts.db.releases.append(facts.db.releases[0].copy())
    assert facts.inspect().state == "unverified"
    assert "replay" not in facts.db.calls
    facts.db.calls.clear()
    facts.pdf.packets.append(facts.pdf.packets[0])
    facts.prepared.packets.append(facts.prepared.packets[0])
    assert facts.inspect().state == "unverified"
    assert not facts.db.calls


def record(revision, action, quantity, reference=None, **change):
    move = {
        "job_id": JOB,
        "job_digest": "d" * 64,
        "part_number": "CLIP",
        "line_id": "CLIP-A",
        "quantity": quantity,
        "action": action,
        "reference": reference,
        "unit": "EA",
        "area": "STORES",
        "stock_change": {"gather": "-" + quantity, "return": quantity}.get(action, "0"),
        "bin": "A",
        "lot": None,
        "serial": None,
        "scan_id": None,
        "reason": "PRIVATE",
        "unit_cost": "3.50",
        "uses": [],
        **change,
    }
    return {"revision": revision, "recorded_at": WHEN + timedelta(seconds=revision), "movement": move}


class FakeMovement:
    @staticmethod
    def model_validate_json(raw):
        data = json.loads(raw)
        return Obj(**(data | {"uses": [Obj(**use) for use in data["uses"]]}))


def fake_job(**values):
    return Obj(**(values | {"components": tuple(Obj(**c) for c in values["components"])}))


def digest(job):
    assert (job.job_id, job.part_number, job.quantity, job.revision) == (JOB, "BRKT", "8", "R1")
    assert job.released_at == RELEASED.isoformat().replace("+00:00", "Z")
    assert job.required_on == DATE.isoformat() and job.released_unit == "EA"
    assert job.components[0].line_id == "CLIP-A"
    return "d" * 64


@pytest.fixture
def picked(facts, monkeypatch):
    monkeypatch.setitem(sys.modules, "book_builder.service.picking_domain", Obj(job_digest=digest))
    monkeypatch.setitem(
        sys.modules, "book_builder.service.picking_values", Obj(PickJob=fake_job, PickMovement=FakeMovement)
    )
    facts.db.history = [
        record(1, "gather", "6"),
        record(2, "stage", "6", "1"),
        record(3, "issue", "6", "2"),
        record(4, "return", "1", "3"),
    ]
    return facts


def test_pick_history_includes_only_verified_issue_and_linked_return(picked):
    status = picked.inspect()
    assert picked.db.calls == ["read", "enrollment", "dispatch", "link", "replay", "picking", "history"]
    [line] = status.materials.lines
    assert (line.required, line.issued, line.returned, line.outstanding) == ("10", "6", "1", "5")
    issue, back = line.movements
    assert issue.movement_id == back.original_issue_id == "#3" and back.movement_id == "#4"
    public = status.model_dump_json()
    assert all(secret not in public for secret in (ACTOR.sid, "PRIVATE", "unit_cost", "3.50", "job_digest"))
    picked.access.remove("picking")
    assert picked.inspect().materials is None
    assert picked.db.calls.count("history") == 1


def test_reversal_removes_only_the_original_and_reopened_scrap_increases_outstanding(picked):
    picked.db.history.append(record(5, "reverse", "1", "4", stock_change="-1"))
    line = picked.inspect().materials.lines[0]
    assert line.returned == "0" and line.outstanding == "4" and len(line.movements) == 1
    picked.db.history.append(record(6, "scrap", "2", "3"))
    line = picked.inspect().materials.lines[0]
    assert (line.scrapped, line.returned, line.outstanding) == ("2", "0", "6")
    assert line.movements[-1].original_issue_id == "#3"


def test_empty_authorized_journal_and_staging_are_distinct_from_an_issue(picked):
    for count in (2, 0):
        picked.db.history = picked.db.history[:count]
        line = picked.inspect().materials.lines[0]
        assert (line.issued, line.returned, line.outstanding, line.movements) == ("0", "0", "10", ())


@pytest.mark.parametrize(
    "damage",
    [
        {"job_id": "OTHER"},
        {"unit": "BOX"},
        {"job_digest": "0" * 64},
        {"line_id": "OTHER"},
        {"part_number": "OTHER"},
        {"reference": "1"},
        {"area": "AREA2"},
        {"lot": "OTHER"},
        {"serial": "OTHER"},
        {"bin": "OTHER"},
        {"stock_change": "0"},
        {"quantity": "7", "stock_change": "7"},
    ],
)
def test_corrupt_movement_hides_only_material_evidence(picked, damage):
    picked.db.history[3]["movement"].update(damage)
    status = picked.inspect()
    assert status.state == "verified" and status.materials is None and status.progress.good == "5"


def test_no_returns_against_consumed_issues_or_reversals_out_of_order(picked):
    picked.db.history.append(record(5, "reverse", "1", "4", stock_change="-1", serial="OTHER"))
    assert picked.inspect().materials is None
    picked.db.history.pop()
    picked.db.history.append(record(5, "reverse", "6", "3"))
    assert picked.inspect().materials is None
    picked.db.history[-1] = record(
        5, "output", "4", line_id=None, part_number="BRKT", stock_change="4", uses=[{"reference": "3", "quantity": "5"}]
    )
    assert picked.inspect().materials.lines[0].outstanding == "5"
    picked.db.history.append(record(6, "return", "1", "3"))
    assert picked.inspect().materials is None


def test_repeated_parts_need_exact_occurrences_and_compatible_stock_units(picked):
    original = picked.prepared.packets[0].root.children[0]
    other = Obj(**(vars(original) | {"item_number": "20"}))
    picked.prepared.packets[0].root.children.insert(0, other)
    picked.source.components.append(Obj(**(vars(picked.component) | {"item_number": "20", "line_id": "CLIP-B"})))
    first, second = picked.inspect().materials.lines
    assert first.issued == "0" and second.component_number == 2 and second.issued == "6"
    other.item_number = "10"
    assert picked.inspect().materials is None
    other.item_number = "20"
    original.uom = "BOX"
    [only] = picked.inspect().materials.lines
    assert only.component_number == 1 and only.issued == "0"


def test_blank_packet_unit_stays_blank_while_exact_released_occurrence_proves_stock_unit(picked):
    component = picked.prepared.packets[0].root.children[0]
    component.uom = ""
    result = picked.inspect()
    assert result.components[0].uom == ""
    assert result.materials.lines[0].uom == "EA"
    assert result.materials.lines[0].outstanding == "5"
    component.uom = "BOX"
    assert picked.inspect().materials is None
    picked.component.unit = ""
    component.uom = ""
    picked.db.history.clear()
    assert picked.inspect().materials is None
