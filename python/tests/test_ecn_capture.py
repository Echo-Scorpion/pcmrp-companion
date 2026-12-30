"""Capture time alone cannot establish a native match."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from book_builder.service.bom_editor import _digest, source_structure
from book_builder.service.bom_source import EngineeringSource
from book_builder.service.ecn_capture import (
    eligible,
    manual_evidence,
    matches_bom,
    matches_copy,
    matches_part,
    observed_bom,
)
from book_builder.service.part_ecn import official_fields, source_master
from pilot_tests.test_engineering_bom import source


def test_receipt_must_match_revision_and_full_native_occurrences(tmp_path):
    folder = tmp_path / "generations"
    folder.mkdir()
    rows = [
        dict(
            BOMNO="ROOT",
            PARTNO="SUB",
            BOMDESCRI="Root",
            ITEMNO=10,
            QTY=1.25,
            PART_ASSY="P",
            STAGEBIN="bin",
            KEYID="1" * 32,
        )
    ]
    plan = source(
        folder, quantity=1, native_rows=rows, routing=[{"BOMNO": "ROOT", "COMMENT1": "Cut"}], captured_now=True
    )
    with plan.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, plan.directory / "source" / "BOM.DBF")
        header, lines = source_structure(reader, "ROOT")
        native = observed_bom(reader, "ROOT")
        assert native["rows"][0]["STAGEBIN"] == "bin"
        verified = dict(operation_id=str(uuid4()), native_readback_sha256=_digest(native), kind="P")
        assert matches_bom(reader, "ROOT", "R1", verified, plan.generation_id)
        assert not matches_bom(reader, "ROOT", "R2", verified, plan.generation_id)
        assert not matches_bom(
            reader, "ROOT", "R1", verified | dict(native_readback_sha256="0" * 64), plan.generation_id
        )
        manual = dict(generation="earlier", observation=manual_evidence(header), kind="P")
        assert matches_bom(reader, "ROOT", "R1", manual, plan.generation_id)
        assert not matches_bom(reader, "ROOT", "R1", manual | dict(observation="0" * 64), plan.generation_id)
        assert not matches_copy(reader, {"branches": []})
    changed = source(
        folder,
        quantity=1,
        native_rows=[rows[0] | dict(STAGEBIN="other")],
        routing=[{"BOMNO": "ROOT", "COMMENT1": "Cut"}],
        captured_now=True,
    )
    with changed.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, changed.directory / "source" / "BOM.DBF")
        assert not matches_bom(reader, "ROOT", "R1", verified, changed.generation_id)


def test_master_needs_the_exact_unit_revision_and_journaled_target(tmp_path):
    folder = tmp_path / "generations"
    folder.mkdir()
    plan = source(folder, quantity=2)
    with plan.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, plan.directory / "source" / "BOM.DBF")
        current, _ = source_master(reader, "ROOT")
        prior = current | dict(unit="EA")
        ecn = dict(
            status="verified",
            before=prior,
            proposed=current,
            part_number="ROOT",
            revision=2,
            source_fingerprint=_digest(["ROOT", "R1", prior]),
            operation_id=str(uuid4()),
            proposal_id=str(uuid4()),
        )
        target = official_fields(current)
        assert matches_part(reader, ecn, target)
        assert not matches_part(reader, ecn, target | dict(unit="PK"))
        assert not matches_part(reader, ecn | dict(source_fingerprint=_digest(["ROOT", "R2", prior])), target)
        assert not matches_part(reader, ecn | dict(operation_id=None), target)


def test_only_active_verified_evidence_with_a_real_time_window_is_eligible():
    now = datetime.now(UTC)
    release = dict(
        action="verify",
        saved_at=now - timedelta(hours=1),
        details={"native_observed_at": (now - timedelta(hours=1)).isoformat()},
    )
    assert not eligible(release, "g", now - timedelta(hours=2), now)
    assert not eligible(release, "g", now + timedelta(hours=1), now)
    assert eligible(release, "g", now - timedelta(minutes=30), now)
    assert eligible(release | dict(details=dict(generation="g")), "g", now - timedelta(hours=2), now)
    assert not eligible(release | dict(details=dict(native_observed_at="incomplete")), "g", now, now)
    assert not eligible(release | dict(details=dict(native_observed_at="2026-12-01T12:00:00")), "g", now, now)


def test_missing_native_bom_evidence_does_not_delay_an_independent_part_receipt(tmp_path, monkeypatch):
    from book_builder.service.ecn_plan_ledger import _confirmed
    from pilot_tests.test_service_policy import baseline

    folder = tmp_path / "generations"
    folder.mkdir()
    master = dict(PARTNO="SEAL", DESCRIPT="Pump seal", PART_ASSY="P", UNIT="EA", POUNIT="EA", PORATIO=1, ONHAND=0)
    generation = source(folder, quantity=1, extra_parts=[master], captured_now=True)
    fields = dict(description="Pump seal", location="", unit="EA", part_kind="P", part_type="")
    ecn = dict(
        part_number="SEAL",
        status="verified",
        before=None,
        proposed=fields,
        operation_id=str(uuid4()),
        revision=1,
        proposal_id=str(uuid4()),
    )
    part = dict(
        kind="part",
        parent_part_number="SEAL",
        revision=1,
        details=dict(ecn=ecn),
        intent=official_fields(fields),
    )
    bom = dict(
        kind="bom",
        parent_part_number="ROOT",
        source_revision="R1",
        details=dict(native_readback_sha256="a" * 64),
        intent=None,
    )
    incomplete = dict(kind="copy", parent_part_number="COPY", details={}, intent={"unknown": 1})

    def unavailable(self, parents):
        raise ValueError("No native occurrence keys")

    monkeypatch.setattr(EngineeringSource, "copy_records", unavailable)
    assert _confirmed(generation, baseline(), [bom, part]) == [part]
    assert _confirmed(generation, baseline(), [incomplete, part]) == [part]


def test_copy_needs_every_branch_and_its_native_occurrence_keys(tmp_path):
    from uuid import uuid5

    folder = tmp_path / "generations"
    folder.mkdir()
    branch = uuid4()
    key = uuid5(branch, "0").hex.upper()
    rows = [dict(BOMNO="COPY", PARTNO="SUB", BOMDESCRI="New", ITEMNO=10, QTY=1.25, PART_ASSY="P", KEYID=key)]
    master = dict(PARTNO="COPY", DESCRIPT="New", PART_ASSY="A", UNIT="FT", POUNIT="FT", PORATIO=1, ONHAND=0)
    plan = source(folder, quantity=1, native_rows=rows, routing=[], extra_parts=[master])
    with plan.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, plan.directory / "source" / "BOM.DBF")
        native = observed_bom(reader, "COPY", reader.copy_records({"COPY"}))
        item = dict(
            parent="COPY",
            branch_id=str(branch),
            expected=dict(kind="A", revision=""),
            desired=dict(rows=native["rows"], header=None),
            new_master=dict(description="New", unit="FT"),
        )
        assert matches_copy(reader, dict(branches=[item]))
        assert not matches_copy(reader, dict(branches=[item, item | dict(parent="MISSING")]))
        assert not matches_copy(reader, dict(branches=[item | dict(branch_id=str(uuid4()))]))


def test_real_plan_is_warmed_before_a_publication_receipt_can_be_recorded(tmp_path):
    from contextlib import contextmanager
    from types import SimpleNamespace

    from book_builder.service.ecn_plan_ledger import EcnPlanLedger
    from book_builder.service.inventory import InventoryService
    from book_builder.service.policy import PolicySnapshot
    from pilot_tests.test_service_policy import baseline

    folder = tmp_path / "generations"
    folder.mkdir()
    before = datetime.now(UTC) - timedelta(minutes=30)
    rows = [dict(BOMNO="ROOT", PARTNO="SUB", BOMDESCRI="Root", ITEMNO=10, QTY=1.25, PART_ASSY="P", KEYID="1" * 32)]
    generation = source(
        folder,
        quantity=1,
        native_rows=rows,
        routing=[{"BOMNO": "ROOT", "COMMENT1": "Cut"}],
        captured_now=True,
        assemblies=("ROOT",),
    )
    with generation.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, generation.directory / "source" / "BOM.DBF")
        observed = observed_bom(reader, "ROOT")
    record = dict(
        event_id=uuid4(),
        proposal_id=str(uuid4()),
        parent_part_number="ROOT",
        source_revision="R1",
        revision=1,
        saved_at=before,
        kind="bom",
        action="verify",
        intent={"expected": observed},
        details={
            "kind": "A",
            "operation_id": str(uuid4()),
            "native_observed_at": before.isoformat(),
            "native_readback_sha256": _digest(observed),
        },
    )
    active = {"active_generation": None, "policy_revision": 1}
    receipts = {}

    class Evidence:
        @contextmanager
        def transaction(self, *, write=False):
            yield self

        def state(self, connection, *, lock=False):
            return active

        def execute(self, statement, params=None):
            if params is None:
                return SimpleNamespace(fetchall=lambda: [record])
            key, body, verified = params
            assert verified == record["event_id"] and active["active_generation"] == generation.generation_id
            receipts.setdefault(key, body.obj)

    def publish(candidate, **_):
        assert not receipts
        active["active_generation"] = candidate.generation_id
        return SimpleNamespace(cursor=7)

    inventory = InventoryService(SimpleNamespace(instance_id=uuid4()), generations=folder, source_instance=uuid4())
    inventory._sources = SimpleNamespace(
        validate_prepared=lambda item: item, publish=publish, retained=lambda _: SimpleNamespace(generation=generation)
    )
    inventory.plan_observer = EcnPlanLedger(Evidence(), inventory._sources)
    inventory.policy = SimpleNamespace(
        for_refresh=lambda: PolicySnapshot(baseline(), 1, 7, active["active_generation"])
    )
    try:
        inventory.publish_refresh(generation, expected_generation=None)
        assert len(receipts) == 1
        first = next(iter(receipts.values()))
        assert first["capture"]["generation_id"] == generation.generation_id and first["capture"]["cursor"] == "7"
        inventory.prepare_current()
        assert list(receipts.values()) == [first]
    finally:
        inventory.close()
