"""Read-only Engineering review with a synthetic sealed projection and no native destination."""

import json
import sqlite3
from types import SimpleNamespace

import pytest

from book_builder.service.bom_source import EngineeringSource
from book_builder.service.bom_workspace import BomProblem
from book_builder.service.part_ecn_values import PartDecision
from book_builder.service.part_impact import affected_quantities
from book_builder.service.part_review import candidates, record_decision, reference_key, review_result


def source():
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE partmast(partno,descript,rev_level,uom,part_assy,raw_parttype,locate,model_no,onhand,area2qty);
        INSERT INTO partmast VALUES ('SEAL','Pump seal 1/2 in','C','EA','P','','','',24,0);
        INSERT INTO partmast VALUES ('OTHER','Pump seal 1/4 in','C','FT','P','','','',0,0);
        CREATE TABLE bom(bomno,partno,itemno,qtyper,refdesmemo,effdte,effenddte);
        CREATE TABLE source_purchase_history(po_number,item_number,part_number,unit,stock_unit,ordered,received,stock_open,status,due_date);
        INSERT INTO source_purchase_history VALUES
            ('ORDER-A','1','SEAL','PK','EA','4','2','12','partial','2026-12-04'),
            ('ORDER-A','2','SEAL','PK','EA','3','0','18','open',NULL),
            ('ORDER-A','3','SEAL','PK','EA','2','2',NULL,'closed',NULL);
        CREATE TABLE source_part_order_terms(part_number,stock_unit,purchase_unit,ratio,order_multiple,standard_order,unit_conflict,raw_stock_unit);
        INSERT INTO source_part_order_terms VALUES ('SEAL','EA','PK','6',NULL,NULL,0,'EA');
        CREATE TABLE sales(id,sono,partno,qtyord,qtyfill,datereq,complete);
        CREATE TABLE source_supplier_terms(part_number,terms);
    """)
    db.row_factory = sqlite3.Row
    db.execute(
        "INSERT INTO source_supplier_terms VALUES ('OTHER',?)",
        (
            json.dumps(
                {
                    "options": [
                        {
                            "vendor_part_number": "vendor-3",
                            "selectable": True,
                            "name": "Must stay private",
                            "price_breaks": [300],
                        }
                    ]
                }
            ),
        ),
    )
    return EngineeringSource(SimpleNamespace(snapshot=SimpleNamespace(conn=db))), db


def test_cross_number_matches_keep_source_unit_and_exclude_vendor_terms():
    reader, db = source()
    drafts = [
        dict(
            part_number="WIP",
            description="Spare shaft",
            unit="PK",
            status="preliminary",
            supplier_match=reference_key(" X-4 "),
        )
    ]
    matches = candidates(reader, "NEW", "Seal, PUMP 1/2 in", reference_key("x 4"), drafts)
    assert [(m["part_number"], m["unit"], m["match"]) for m in matches] == [
        ("WIP", "PK", "reference"),
        ("SEAL", "EA", "description"),
    ]
    assert not candidates(reader, "SEAL", "Pump seal 1/2 in", None, drafts)
    match = candidates(reader, "NEW", "Not close", reference_key("Vendor / 3"), drafts)
    assert len(match) == 1 and match[0]["part_number"] == "OTHER"
    assert "Must stay private" not in str(match) and "price" not in str(match) and "vendor-3" not in str(match)
    db.close()


def test_verified_master_is_visible_before_capture_and_is_not_counted_twice_after_capture():
    reader, db = source()
    seal = dict(
        part_number="SEAL",
        description="Pump seal 1/2 in",
        unit="EA",
        status="verified",
        supplier_match=reference_key("seal-101"),
    )
    item = seal | dict(part_number="NEW-SEAL", description="Casing gasket", supplier_match=None)
    before = candidates(reader, "NEW", "Casing gasket", None, [item])
    assert len(before) == 1 and before[0]["status"] == "verified"
    after = candidates(reader, "NEW", "Pump seal 1/2 in", reference_key("Seal 101"), [seal])
    assert len(after) == 1 and after[0]["status"] == "released" and after[0]["match"] == "reference"
    assert not candidates(reader, "NEW", "Different", None, [seal])
    db.close()


def test_impact_has_distinct_occurrences_and_uses_the_original_purchase_unit():
    reader, db = source()
    for number in ("A", "B", "C"):
        db.execute("INSERT INTO bom VALUES (?, 'SEAL', '001', 2, 'Left', NULL, NULL)", (number,))
    db.execute("INSERT INTO sales VALUES (1,'SO 1','SEAL',20,8,'2026-12-03','N')")
    quantities, labels = affected_quantities(reader, "SEAL", "EA", {}, purchasing=False)
    assert not labels
    assert [q["quantity"] for q in quantities if q["kind"] == "balance"] == ["24"]
    supply = [q for q in quantities if q["kind"] == "supply"]
    assert [(q["quantity"], q["unit"], q["stock_quantity"]) for q in supply] == [("2", "PK", "12"), ("3", "PK", "18")]
    assert [q["quantity"] for q in quantities if q["kind"] == "demand"] == ["12"]
    assert len([q for q in quantities if q["kind"] == "parent"]) == 3
    assert len({q["id"] for q in quantities}) == len(quantities) and "ORDER-A" not in str(quantities)
    displayed, labels = affected_quantities(reader, "SEAL", "EA", {}, purchasing=True)
    assert displayed == quantities and "ORDER-A" in str(labels)
    db.close()


def test_each_resolution_binds_to_its_evidence_and_missing_values_cannot_be_confirmed():
    reader, db = source()
    payload = {"part_number": "SEAL", "before": {"unit": "EA"}, "proposed": {"unit": "BOX"}}
    rows, _ = affected_quantities(reader, "SEAL", "EA", {}, purchasing=False)
    review = review_result(payload, [], rows)
    resolved = PartDecision(
        digest=review["digest"],
        confirmed=tuple(r["id"] for r in rows),
        resolution="Unit label only. Verified with Stores.",
    )
    assert record_decision(review, resolved)["complete"]
    assert not record_decision(review, None)["complete"]
    db.execute("UPDATE partmast SET onhand=NULL WHERE partno='SEAL'")
    db.execute("UPDATE source_part_order_terms SET ratio=NULL")
    rows, _ = affected_quantities(reader, "SEAL", "EA", {}, purchasing=False)
    assert len([row for row in rows if row["unresolved"]]) == 3
    assert rows[0]["quantity"] is None
    changed = review_result(payload, [], rows)
    with pytest.raises(BomProblem):
        record_decision(changed, resolved)
    with pytest.raises(BomProblem):
        record_decision(changed, resolved.model_copy(update={"digest": changed["digest"]}))
    db.close()


def test_duplicate_requires_explicit_distinction_and_cannot_reuse_it_for_other_numbers():
    review = review_result({"part_number": "NEW"}, [{"part_number": "SEAL"}], [])
    with pytest.raises(BomProblem):
        record_decision(review, None)
    decision = PartDecision(digest=review["digest"], distinction="Different material")
    assert record_decision(review, decision)["distinction"] == "Different material"
    with pytest.raises(BomProblem):
        record_decision(review_result({"part_number": "ANOTHER"}, [{"part_number": "SEAL"}], []), decision)


def test_sealed_source_keeps_blank_on_hand_distinct_from_zero_without_changing_planning(tmp_path):
    from pilot_tests.test_engineering_bom import source as generation

    (tmp_path / "generations").mkdir()
    prepared = generation(
        tmp_path / "generations",
        quantity=2,
        stock=0,
        extra_parts=[
            dict(PARTNO="GAP", DESCRIPT="No recorded quantity", PART_ASSY="P", UNIT="EA", POUNIT="EA", PORATIO=1),
        ],
    )
    with prepared.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot)
        rows, _ = affected_quantities(reader, "ROOT", "FT", {}, purchasing=False)
        assert not rows
        gap, _ = affected_quantities(reader, "GAP", "EA", {}, purchasing=False)
        assert gap[0]["quantity"] is None and gap[0]["unresolved"]
        assert snapshot.snapshot.conn.execute("SELECT onhand FROM partmast WHERE partno='GAP'").fetchone()[0] == 0
        supplies, _ = affected_quantities(reader, "COMP", "EA", {}, purchasing=False)
        assert any(r["kind"] == "supply" and r["unit"] == "EA" and not r["unresolved"] for r in supplies)


def test_older_zero_filled_captures_require_a_fresh_balance_before_a_unit_change():
    reader, db = source()
    db.execute("UPDATE partmast SET onhand=0 WHERE partno='SEAL'")
    quantities, _ = affected_quantities(reader, "SEAL", "EA", {}, purchasing=False)
    balance = quantities[0]
    assert balance["kind"] == "balance" and balance["quantity"] is None
    assert balance["unresolved"] and "refresh" in balance["unresolved"].lower()
    db.execute("CREATE TABLE source_missing_onhand(part_number TEXT PRIMARY KEY)")
    fresh, _ = affected_quantities(reader, "SEAL", "EA", {}, purchasing=False)
    assert all(row["kind"] != "balance" for row in fresh)
    db.close()


def test_replacement_creation_cannot_submit_a_prior_numbers_distinction(monkeypatch):
    from book_builder.service import part_review
    from book_builder.service.bom_design import DesignSource

    reader, db = source()
    reader = DesignSource(reader, {}, {})
    key = reference_key("vendor-3")
    monkeypatch.setattr(part_review, "_supplier_key", lambda *_: key)
    monkeypatch.setattr(part_review, "_drafts", lambda *_: [])
    ecn = dict(mode="create", part_number="OLD", proposed={"description": "Pump seal 1/2 in"}, before=None)
    old = part_review.creation_review(db, reader, ecn, key)
    ecn.update(part_number="NEW")
    current = part_review.creation_review(db, reader, ecn, key)
    assert current["total_matches"] == 2 and current["digest"] != old["digest"]
    assert part_review.public_review(current)["matches"][0]["match"] == "candidate"
    for review in (None, part_review.public_review(current), old | {"distinction": "For a different number"}):
        with pytest.raises(BomProblem) as failed:
            part_review.require_resolved(db, reader, ecn | {"review": review})
        assert failed.value.code == (
            "part_review_changed" if review and review["distinction"] else "part_review_required"
        )
    decision = PartDecision(digest=current["digest"], distinction="New material")
    part_review.require_resolved(db, reader, ecn | {"review": record_decision(current, decision)})
    db.close()


def moved_stock_capture(root, *, location, received):
    from uuid import uuid4

    from tests.test_source_generation import prepare, source_files, write_table

    files = source_files(root.parent / uuid4().hex)
    folder = root.parent / uuid4().hex
    folder.mkdir()
    write_table(
        folder,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "UNIT C(6); POUNIT C(6); PORATIO N(10,2); LOCATE C(6)",
        [
            dict(PARTNO="UTLN-TEST", DESCRIPT="Test rack", PART_ASSY="A", ONHAND=0, UNIT="EA", POUNIT="EA", PORATIO=1),
            dict(
                PARTNO="COMP",
                DESCRIPT="Stop",
                PART_ASSY="P",
                ONHAND=22 + received,
                ONORDER=7 - received,
                AREA2QTY=0,
                UNIT="EA",
                POUNIT="EA",
                PORATIO=1,
                LOCATE=location,
            ),
        ],
    )
    write_table(
        folder,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); COMPLETE C(1); "
        "UNIT C(6); DLRYDATE C(10); DRVSONO C(6); DRVITEMNO C(4)",
        [dict(PONO="000001", ITEMNO="0001", PARTNO="COMP", ONORDER=7, QTYREC=received, COMPLETE="N", UNIT="EA")],
    )
    files.update({path.name: path.read_bytes() for path in folder.iterdir()})
    return prepare(root / uuid4().hex, files, capture=uuid4().hex)


def test_current_master_and_fresh_receipts_must_be_reviewed_together(tmp_path, monkeypatch):
    from uuid import uuid4

    from book_builder.service import bom_bulk_review, part_review
    from book_builder.service.part_ecn import check_proposal_source, source_master
    from book_builder.service.part_ecn_values import ReadPartReview, SavePart

    root = tmp_path / "generations"
    root.mkdir()
    monkeypatch.setattr(part_review, "authorize_permission", lambda *_: None)
    monkeypatch.setattr(part_review, "_supplier_key", lambda *_: None)
    monkeypatch.setattr(bom_bulk_review, "_parents", lambda *_: ([], {}))

    def review(location, received):
        with moved_stock_capture(root, location=location, received=received).open_reader() as (snapshot, _):
            reader = EngineeringSource(snapshot)
            current, fingerprint = source_master(reader, "COMP")
            assert current["location"] == location
            q = SavePart(
                action="save_part",
                mode="edit",
                part_number="COMP",
                source_fingerprint=fingerprint,
                fields=current | {"unit": "EACH"},
            )
            query = ReadPartReview(action="part_review", mode="edit", part_number="COMP", fields=q.fields)
            data = part_review.part_review(None, reader, None, query)["review"]
            assert not any(r["unresolved"] for r in data["impacts"])
            labels = {r["label"]: r["quantity"] for r in data["impacts"]}
            assert labels["Supply line 1"] == str(7 - received) and labels["Stores on hand"] == str(22 + received)
            decision = PartDecision(
                digest=data["digest"],
                confirmed=tuple(r["id"] for r in data["impacts"]),
                resolution="EA and EACH count individual stops.",
            )
            return q.model_copy(update={"decision": decision}), data

    old, _ = review("A1", 2)
    current, data = review("B2", 3)
    previous = dict(status="preliminary", source_fingerprint=old.source_fingerprint, proposal_id=str(uuid4()))
    checked = current.model_copy(update={"rebase_from": previous["proposal_id"]})
    for invalid in (
        old,
        current,
        checked.model_copy(update={"rebase_from": str(uuid4())}),
        checked.model_copy(update={"decision": None}),
    ):
        with pytest.raises(BomProblem):
            check_proposal_source(previous, invalid, current.source_fingerprint)
    with pytest.raises(BomProblem):
        check_proposal_source(previous | {"status": "submitted"}, checked, current.source_fingerprint)
    check_proposal_source(previous, checked, current.source_fingerprint)
    with pytest.raises(BomProblem):
        record_decision(data, old.decision)
    assert record_decision(data, checked.decision)["complete"]
    later, updated = review("B2", 4)
    assert later.source_fingerprint == current.source_fingerprint
    with pytest.raises(BomProblem):
        record_decision(updated, checked.decision)
