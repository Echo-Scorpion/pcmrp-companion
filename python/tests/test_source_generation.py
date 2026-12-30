"""Prepare real DBF generations and preserve the last complete read lease."""

import hashlib
import io
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from types import MappingProxyType

import dbf
import pytest

from book_builder.production_planning_service import ProductionPlanning
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration
from pcmrp.purchase_supply import PurchaseSourceError
from pcmrp.reader import PcmrpReader
from pcmrp.snapshot import SnapshotManager
from pcmrp.snapshot_reader import SnapshotReader
from pcmrp.source_capture import CaptureError
from pcmrp.source_generation import prepare_source_generation

INSTANCE = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
SID = "S-1-5-21-1-2-3-1001"


class Policy:
    def capture_planning_inputs(self):
        return CompanionPlanningInputs(PlanningConfiguration(MappingProxyType({}), (), ()), (), ())


def write_table(root, name, fields, rows):
    table = dbf.Table(str(root / (name + ".DBF")), fields)
    table.open(dbf.READ_WRITE)
    for row in rows:
        table.append(row)
    table.close()


def source_files(
    root,
    *,
    stock=-2,
    ordered=7,
    aggregate_on_order=5,
    driver="",
    bad_bom=False,
    sales_quantity=1,
    root_description="",
    order_multiple=None,
    stock_targets=None,
    extra_parts=(),
    extra_bom_lines=(),
):
    root.mkdir()
    write_table(
        root,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); "
        "AREA2QTY N(12,2); PORATIO N(12,4); UNIT C(6); POUNIT C(6); LTIME N(8,2)"
        + ("; ORDMULT N(9,2)" if order_multiple is not None else "")
        + ("; MINQTY N(13,3); MAXQTY N(13,3)" if stock_targets is not None else ""),
        [
            dict(PARTNO="UTLN-TEST", DESCRIPT=root_description, PART_ASSY="A", PORATIO=1, UNIT="EA", POUNIT="EA"),
            dict(
                PARTNO="COMP",
                PART_ASSY="A",
                ONHAND=stock,
                ONORDER=aggregate_on_order,
                PORATIO=1,
                UNIT="EA",
                POUNIT="EA",
                LTIME=12,
            )
            | ({"ORDMULT": order_multiple} if order_multiple is not None else {})
            | ({"MINQTY": stock_targets[0], "MAXQTY": stock_targets[1]} if stock_targets is not None else {}),
            *extra_parts,
        ],
    )
    write_table(
        root,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4)" + ("" if bad_bom else "; QTY N(12,2)"),
        [dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="001") | ({} if bad_bom else {"QTY": 10}), *extra_bom_lines],
    )
    write_table(
        root,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
        [dict(SONO="SO1", PARTNO="UTLN-TEST", ORQTYREQ=sales_quantity, COMPLETE="N", DATEREQ="10/20/2026")],
    )
    write_table(
        root,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); "
        "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
        [
            dict(
                PONO="000001",
                ITEMNO="0001",
                PARTNO="COMP",
                ONORDER=ordered,
                QTYREC=2,
                COMPLETE="N",
                UNIT="EA",
                DRVSONO=driver,
            )
        ],
    )
    return {path.name: path.read_bytes() for path in root.iterdir()}


def receipt(data, *, capture="a" * 32):
    return json.dumps(
        {
            "schema": "pcmrp-source-capture-2",
            "instanceId": INSTANCE,
            "captureId": capture,
            "sid": SID,
            "logonType": 4,
            "sessionId": 0,
            "elevated": False,
            "sourceWriteAccessRequested": False,
            "twoReadPassesMatched": True,
            "transactionalSnapshot": False,
            "backendPublished": False,
            "capturedAtUtc": "2026-10-07T20:37:03.5965212Z",
            "limitation": "Observational capture",
            "files": [
                {
                    "name": name,
                    "bytes": len(raw),
                    "sha256": hashlib.sha256(raw).hexdigest().upper(),
                    "lastWriteUtcTicks": 639270019445714197,
                }
                for name, raw in data.items()
            ],
        }
    ).encode()


def prepare(path, data, *, capture="a" * 32, encoded=None, streams=None):
    return prepare_source_generation(
        path,
        receipt(data, capture=capture) if encoded is None else encoded,
        {name: io.BytesIO(raw) for name, raw in data.items()} if streams is None else streams,
        expected_instance=INSTANCE,
        expected_capture=capture,
        expected_sid=SID,
    )


def make_plan(reader, supply):
    return ProductionPlanning(
        snapshot_reader=reader, db=Policy(), as_of=date(2026, 10, 8), source_purchase_supply=supply
    )


@pytest.mark.parametrize("field,value", [("REVLEVEL", "A"), ("REV_LEVEL", "B"), ("REVLEVEL", "")])
def test_native_part_revision_survives_projected_generation(tmp_path, field, value):
    folder = tmp_path / "input"
    data = source_files(folder)
    projection = tmp_path / "revision"
    projection.mkdir()
    write_table(
        projection,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(10,2); "
        "ONORDER N(10,2); AREA2QTY N(10,2); UNIT C(6); POUNIT C(6); PORATIO N(10,2); " + field + " C(3)",
        [
            dict(PARTNO="ROOT", DESCRIPT="Test", PART_ASSY="A", ONHAND=0, ONORDER=0, AREA2QTY=0) | {field: value},
        ],
    )
    data["PARTMAST.DBF"] = (projection / "PARTMAST.DBF").read_bytes()
    generation = prepare(tmp_path / "generation", data)

    with sqlite3.connect((generation.directory / "snapshot.db").as_uri() + "?mode=ro", uri=True) as db:
        assert db.execute("SELECT rev_level FROM partmast WHERE partno='ROOT'").fetchone() == (value,)


def test_native_generation_retains_both_shelf_targets_for_planning(tmp_path):
    data = source_files(tmp_path / "input", stock_targets=(5, 12.625))
    prepared = prepare(tmp_path / "generation", data)
    assert prepared.metadata()["partMasterProjection"] == "partmast-native-revision-v3"
    with prepared.open_reader() as (reader, _):
        part = next(row for row in reader.get_all_parts() if row["PARTNO"] == "COMP")
        assert (part["MINQTY"], part["MAXQTY"]) == (5, 12.625)
        assert reader.get_part("COMP")["MAXQTY"] == reader.get_parts_batch(["COMP"])["COMP"]["MAXQTY"] == 12.625


def test_previous_snapshot_preserves_historical_rows_and_upgrades_on_an_unchanged_source(tmp_path):
    source_dir = tmp_path / "input"
    source_files(source_dir, stock_targets=(5, 12.75))
    raw = PcmrpReader(str(source_dir))
    local = str(tmp_path / "old.db")
    snapshot = SnapshotManager(local)
    snapshot.init_schema()
    snapshot.full_load(raw)
    # Recreate the stored shape and source fingerprint from the previous decoder.
    current_fingerprint = json.loads(snapshot._saved_fingerprint("PARTMAST"))
    snapshot.conn.execute("ALTER TABLE partmast DROP COLUMN maxqty")
    snapshot._save_fingerprint("PARTMAST", json.dumps(current_fingerprint[1]))
    snapshot.conn.commit()
    snapshot.close()

    historical = SnapshotReader(local, readonly=True)
    try:
        part = next(row for row in historical.get_all_parts() if row["PARTNO"] == "COMP")
        assert part["MINQTY"] == 5 and "MAXQTY" not in part
        assert "MAXQTY" not in historical.get_part("COMP")
        assert "MAXQTY" not in historical.get_parts_batch(["COMP"])["COMP"]
    finally:
        historical.snapshot.close()
    current = SnapshotReader(local)
    try:
        assert current.get_part("COMP")["MAXQTY"] is None
        current.snapshot.full_load(raw)
        assert current.get_part("COMP")["MAXQTY"] == 12.75
        assert json.loads(current.snapshot._saved_fingerprint("PARTMAST")) == current_fingerprint
    finally:
        current.snapshot.close()


def test_book_policy_subset_uses_the_same_leads_and_types_as_the_full_catalog(tmp_path, monkeypatch):
    from pcmrp import classifier

    data = source_files(tmp_path / "input")
    prepared = prepare(tmp_path / "generation", data)
    classified = []
    classify = classifier.classify

    def count(part, *args, **kwargs):
        classified.append(part["PARTNO"].strip())
        return classify(part, *args, **kwargs)

    monkeypatch.setattr(classifier, "classify", count)
    with prepared.open_reader() as (reader, supply):
        planning = make_plan(reader, supply)
        with planning.operation():
            selected = {"COMP", "ABSENT"}
            narrowed = planning.resolved_parts(selected)
            assert classified == ["COMP"]
            assert set(narrowed) == {"COMP"}
            complete = planning.resolved_parts()
            assert len(complete) > 1 and narrowed["COMP"] == complete["COMP"]
            classified.clear()
            assert planning.resolved_parts(selected) == narrowed
            assert not classified


def test_preparation_reuses_canonical_math_and_keeps_all_source_bytes(tmp_path):
    data = source_files(tmp_path / "input")
    prepared = prepare(tmp_path / "generation", data)
    before = {path.name: path.read_bytes() for path in (tmp_path / "input").iterdir()}
    with prepared.open_reader() as (reader, supply):
        planning = make_plan(reader, supply)
        part = planning.inventory().part("COMP")
        assert part["to_make"] == 7  # Demand 10 + deficit 2 - unreceived purchases 5.
        assert supply[0].available_date is None
        purchase = next(item for item in part["evidence"]["supply"] if item["kind"] == "purchase_line")
        assert purchase["timing_warnings"][0]["reason_codes"] == ["purchase_delivery_date_missing"]
        assert planning.resolved_parts()["COMP"]["lead_days"] == 12
        assert reader.get_snapshot_time() == prepared.captured_at
        assert reader.snapshot.conn.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            reader.snapshot.conn.execute("UPDATE partmast SET onhand=1000")
        with pytest.raises(ValueError, match="read-only"):
            reader.snapshot.full_load(None)
        with pytest.raises(ValueError, match="read-only"):
            reader.snapshot.recover_observations(None)
    assert before == data
    assert {path.name: path.read_bytes() for path in (prepared.directory / "source").iterdir()} == data
    manifest = json.loads((prepared.directory / "generation.json").read_text())
    assert manifest["backendPublished"] is False
    assert manifest["purchases"]["open"] == 1
    assert manifest["receipt"]["receiptSha256"] == prepared.receipt_sha256
    assert not (prepared.directory / "snapshot.db-wal").exists()
    assert not (prepared.directory / "snapshot.db-shm").exists()


def test_old_lease_survives_concurrent_preparation_and_failed_next_generation(tmp_path):
    old_data = source_files(tmp_path / "old-source")
    new_data = source_files(tmp_path / "new-source", stock=3, ordered=9)
    invalid = source_files(tmp_path / "invalid-source", driver="PEGGED")
    old = prepare(tmp_path / "old", old_data)
    with old.open_reader() as (reader, supply), ThreadPoolExecutor(1) as pool:
        planning = make_plan(reader, supply)
        first = planning.capture()
        building = pool.submit(prepare, tmp_path / "new", new_data, capture="b" * 32)
        assert planning.inventory().part("COMP")["to_make"] == 7
        new = building.result()
        assert planning.capture() == first
        failed = pool.submit(prepare, tmp_path / "failed", invalid, capture="c" * 32)
        with pytest.raises(PurchaseSourceError, match="unresolved"):
            failed.result()
        assert planning.capture() == first
        with new.open_reader() as (new_reader, new_supply):
            assert make_plan(new_reader, new_supply).inventory().part("COMP")["to_make"] == 0
    assert not (tmp_path / "failed" / "generation.json").exists()


@pytest.mark.parametrize("fault", ["changed", "missing", "wrong-capture", "path", "old-schema"])
def test_invalid_capture_has_no_completion_manifest(tmp_path, fault):
    data = source_files(tmp_path / "input")
    encoded = receipt(data)
    if fault == "changed":
        data["SALES.DBF"] = data["SALES.DBF"][:-1] + b"?"
    elif fault == "missing":
        data.pop("PURCHASE.DBF")
    elif fault == "wrong-capture":
        encoded = receipt(data, capture="b" * 32)
    elif fault == "path":
        data["../SALES.DBF"] = data.pop("SALES.DBF")
    else:
        encoded = encoded.replace(b"pcmrp-source-capture-2", b"pcmrp-source-capture-1")
    with pytest.raises(CaptureError):
        prepare(tmp_path / "generation", data, encoded=encoded)
    assert not (tmp_path / "generation" / "generation.json").exists()


def test_input_handles_are_consumed_once_and_remain_caller_owned(tmp_path):
    data = source_files(tmp_path / "input")

    class ShortReads(io.BytesIO):
        def read(self, size):
            return super().read(min(size, 19))

        def seek(self, *_args):
            raise AssertionError("Input must never be reopened/rewound during staging")

    streams = {name: ShortReads(raw) for name, raw in data.items()}
    prepared = prepare(tmp_path / "generation", data, streams=streams)
    assert all(not stream.closed and stream.tell() == len(data[name]) for name, stream in streams.items())
    with prepared.open_reader() as (reader, supply):
        assert make_plan(reader, supply).inventory().part("COMP")["to_make"] == 7


def test_no_existing_directory_is_adopted_or_overwritten(tmp_path):
    data = source_files(tmp_path / "input")
    path = tmp_path / "generation"
    path.mkdir()
    (path / "preserve.txt").write_text("existing")
    with pytest.raises(FileExistsError):
        prepare(path, data)
    assert [item.name for item in path.iterdir()] == ["preserve.txt"]


def test_missing_bom_quantity_is_not_silently_zero_demand(tmp_path):
    data = source_files(tmp_path / "input", bad_bom=True)
    with pytest.raises(CaptureError, match="required source columns"):
        prepare(tmp_path / "generation", data)


@pytest.mark.parametrize("target", ["snapshot.db", "generation.json"])
def test_changed_retained_generation_is_never_served(tmp_path, target):
    prepared = prepare(tmp_path / "generation", source_files(tmp_path / "input"))
    with (prepared.directory / target).open("ab") as changed:
        changed.write(b" ")
    with pytest.raises(CaptureError, match="changed"), prepared.open_reader():
        pytest.fail("Modified artifacts must fail before a reader escapes")


def test_descriptor_cannot_swap_in_another_snapshot_digest(tmp_path):
    prepared = prepare(tmp_path / "generation", source_files(tmp_path / "input"))
    forged = replace(prepared, snapshot_sha256="0" * 64)
    with pytest.raises(CaptureError, match="descriptor"), forged.open_reader():
        pytest.fail("Descriptor must match the retained manifest")


def test_read_only_reader_never_creates_a_missing_source(tmp_path):
    missing = tmp_path / "missing.db"
    reader = SnapshotReader(str(missing), readonly=True)
    with pytest.raises(sqlite3.OperationalError):
        reader.get_all_parts()
    assert not missing.exists()


def test_failed_final_flush_does_not_leave_completion_marker(tmp_path, monkeypatch):
    from pcmrp import source_generation

    data = source_files(tmp_path / "input")
    destination = tmp_path / "generation"
    flush = source_generation.os.fsync

    def failed_final_flush(descriptor):
        if (destination / "generation.pending").exists():
            raise OSError("Synthetic final flush failure")
        flush(descriptor)

    monkeypatch.setattr(source_generation.os, "fsync", failed_final_flush)
    with pytest.raises(OSError, match="final flush"):
        prepare(destination, data)
    assert not (destination / "generation.json").exists()
    assert (destination / "generation.pending").exists()


def test_source_freshness_uses_utc_acquisition_not_decode_time():
    assert not SnapshotManager.source_is_stale(datetime.now(UTC).isoformat())
    assert SnapshotManager.source_is_stale((datetime.now(UTC) - timedelta(days=2)).isoformat())
