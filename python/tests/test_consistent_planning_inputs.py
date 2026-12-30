"""Planning views must retain one active-backend configuration per operation."""

import pytest

from book_builder.main import IPCHandler
from tests.test_document_publication import publication_backends  # noqa: F401
from tests.test_production_planning_baseline import SanitizedPlanningReader, _rpc


@pytest.fixture
def consistent_handler(publication_backends, tmp_path):  # noqa: F811
    active, external = publication_backends
    handler = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(tmp_path / "device.db"),
        snapshot_db_path=str(tmp_path / "source.db"),
    )
    handler._replace_backend(active)
    handler.reader = SanitizedPlanningReader(
        {
            "PARTMAST": [
                {"PARTNO": "SYN-CAP-TOP", "PART_ASSY": "A", "PARTTYPE": "FAB", "LTIME": 0},
                {"PARTNO": "SYN-CAP-PART", "PART_ASSY": "A", "PARTTYPE": "PURCHASED", "LTIME": 0},
            ],
            "BOM": [{"BOMNO": "SYN-CAP-TOP", "PARTNO": "SYN-CAP-PART", "QTYPER": 2, "ITEMNO": "1"}],
            "SALES": [{"SONO": "SYN-CAP-SO", "PARTNO": "SYN-CAP-TOP", "ORQTYREQ": 1, "QTYSHIP": 0}],
        },
        tmp_path / "synthetic-source",
    )
    active.add_part_type("SYN-CAP-TYPE", default_lead_time_days=15, show_in_production_orders=True)
    active.set_override("SYN-CAP-PART", ticket_type="SYN-CAP-TYPE")
    _rpc(handler, "refresh_data")
    try:
        yield handler, external
    finally:
        handler.close()


def test_selected_backend_classification_is_not_overlaid_by_device_state(consistent_handler):
    handler, _external = consistent_handler
    handler._local_db.set_override("SYN-CAP-PART", ticket_type="FAB")
    item = _rpc(handler, "query_inventory", {"search": "SYN-CAP-PART"})["items"][0]
    assert item["parttype"] == "SYN-CAP-TYPE"
    assert (item["lead_days"], item["lead_source"]) == (15, "type_default")


def test_raw_classification_is_distinct_from_effective_override(consistent_handler):
    handler, _external = consistent_handler
    part = handler.snap_reader.get_part("SYN-CAP-PART")
    assert part.get("RAW_PARTTYPE") == "PURCHASED"
    item = _rpc(handler, "query_inventory", {"search": "SYN-CAP-PART"})["items"][0]
    assert item["parttype"] == "SYN-CAP-TYPE"


def test_captured_registry_preserves_existing_order_for_tied_custom_types(consistent_handler):
    handler, external = consistent_handler
    for name in ("SYN-Z-TYPE", "SYN-A-TYPE"):
        external.add_part_type(name, sort_order=99, is_work_order=True)
    existing_order = [row["name"] for row in handler.db.list_part_types()]
    captured = handler.db.capture_planning_inputs().configuration
    assert [row["name"] for row in captured.list_part_types()] == existing_order


def test_missing_child_override_cannot_change_parent_type_or_lead(consistent_handler):
    handler, external = consistent_handler
    handler.reader._tables["PARTMAST"][1]["PARTTYPE"] = ""
    handler.reader._tables["BOM"].append({"BOMNO": "SYN-CAP-PART", "PARTNO": "SYN-MISSING", "QTYPER": 1, "ITEMNO": "1"})
    external.set_override("SYN-CAP-PART", ticket_type="")
    external.set_override("SYN-MISSING", is_raw_material=True)
    external.update_part_type("FAB", default_lead_time_days=17)
    external.update_part_type("ASSEMBLY", default_lead_time_days=11)
    _rpc(handler, "refresh_data")
    item = _rpc(handler, "query_inventory", {"search": "SYN-CAP-PART"})["items"][0]
    book = _rpc(handler, "explode_bom", {"aerials": ["SYN-CAP-TOP"]})[0][0]
    report = next(
        row
        for row in _rpc(handler, "get_production_orders_data", {"aerials": ["SYN-CAP-TOP"]})["items"]
        if row["part_number"] == "SYN-CAP-PART"
    )
    assert item["parttype"] == book["ticket_type"] == report["ticket_type"] == "ASSEMBLY"
    assert item["lead_days"] == book["lead_days"] == report["lead_days"] == 11


def test_live_and_detached_effectivity_reads_have_inclusive_boundaries(consistent_handler):
    handler, _external = consistent_handler
    handler.snapshot.conn.execute("UPDATE bom SET effdte='2026-09-01', effenddte='2026-09-30'")
    handler.snapshot.conn.commit()
    reader = handler.snap_reader
    dates = [None, "2026-08-31", "2026-09-01", "2026-09-30", "2026-10-01"]
    live = [reader.get_bom_components("SYN-CAP-TOP", ref_date) for ref_date in dates]
    assert [len(rows) for rows in live] == [1, 0, 1, 1, 0]
    with handler._production_planning.operation():
        assert [reader.get_bom_components("SYN-CAP-TOP", ref_date) for ref_date in dates] == live
        assert [reader.get_bom_components_batch(["SYN-CAP-TOP"], ref_date)["SYN-CAP-TOP"] for ref_date in dates] == live


def test_policy_change_updates_capture_identity_without_source_refresh(consistent_handler):
    handler, external = consistent_handler
    before = handler._capture_production_planning_snapshot()
    external.update_part_type("SYN-CAP-TYPE", default_lead_time_days=16)
    after = handler._capture_production_planning_snapshot()
    assert after.snapshot_id != before.snapshot_id
    assert after.purchase_supply == before.purchase_supply
    assert after.demands == before.demands


@pytest.mark.parametrize("method", ["explode_bom", "get_production_orders_data"])
def test_policy_commit_after_capture_applies_only_to_the_next_operation(consistent_handler, monkeypatch, method):
    handler, external = consistent_handler
    capture = handler._capture_production_planning_snapshot

    def capture_then_edit():
        value = capture()
        external.update_part_type("SYN-CAP-TYPE", default_lead_time_days=16)
        return value

    params = {"aerials": ["SYN-CAP-TOP"]}
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", capture_then_edit)
    during = _rpc(handler, method, params)
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", capture)
    after = _rpc(handler, method, params)

    def part(result):
        items = result[0] if method == "explode_bom" else result["items"]
        return next(item for item in items if item["part_number"] == "SYN-CAP-PART")

    assert part(during)["lead_days"] == 15
    assert part(after)["lead_days"] == 16


def test_filter_sort_and_distinct_values_use_current_captured_policy(consistent_handler):
    handler, external = consistent_handler
    external.add_part_type("SYN-CAP-NEW", default_lead_time_days=30)
    external.set_override("SYN-CAP-PART", ticket_type="SYN-CAP-NEW")
    result = _rpc(
        handler,
        "query_inventory",
        {
            "search": "SYN-CAP",
            "type_filter": "SYN-CAP-NEW",
            "column_filters": {"lead_days": {"type": "numeric", "min": 29}},
        },
    )
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "SYN-CAP-PART"
    ordered = _rpc(handler, "query_inventory", {"sort_field": "lead_days", "sort_dir": "desc", "limit": 1})
    assert ordered["items"][0]["partno"] == "SYN-CAP-PART"
    assert "SYN-CAP-NEW" in _rpc(handler, "get_filter_values", {"column": "parttype"})
    selected = _rpc(handler, "search_assemblies", {"query": "SYN-CAP-P_RT"})
    assert [(row["partno"], row["parttype"]) for row in selected] == [("SYN-CAP-PART", "SYN-CAP-NEW")]


def test_report_cache_recovers_a_previously_excluded_part(consistent_handler):
    handler, external = consistent_handler
    params = {"aerials": ["SYN-CAP-TOP"]}
    external.set_override("SYN-CAP-PART", ticket_type="PURCHASED")
    excluded = _rpc(handler, "get_production_orders_data", params)
    assert not any(item["part_number"] == "SYN-CAP-PART" for item in excluded["items"])
    external.set_override("SYN-CAP-PART", ticket_type="SYN-CAP-TYPE")
    included = _rpc(handler, "get_production_orders_data", params)
    assert any(item["part_number"] == "SYN-CAP-PART" for item in included["items"])
    assert included["planning"]["snapshot_id"] != excluded["planning"]["snapshot_id"]


def test_adapter_capture_cannot_mix_a_concurrent_policy_supply_and_peg_commit(consistent_handler, monkeypatch):
    from pcmrp import planning_inputs

    handler, external = consistent_handler
    external.execute(
        "INSERT INTO schedule_orders (id, sales_order, aerial_id, model) VALUES (411, 'OLD', 'SYN-CAP-TOP', 'FIXTURE')"
    )
    external.execute(
        "INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered, order_id) VALUES ('SYN-PO', 'FIXTURE', 'SYN-CAP-PART', 2, 411)"
    )
    read = planning_inputs.read_planning_inputs

    def interleaved(query):
        def after_first_read(sql):
            rows = query(sql)
            if "FROM overrides" in sql:
                external.update_part_type("SYN-CAP-TYPE", default_lead_time_days=30)
                external.execute("UPDATE schedule_orders SET sales_order='NEW' WHERE id=411")
                external.execute("UPDATE purchase_orders SET qty_ordered=9 WHERE po_number='SYN-PO'")
            return rows

        return read(after_first_read)

    with monkeypatch.context() as patcher:
        patcher.setattr(planning_inputs, "read_planning_inputs", interleaved)
        before = handler.db.capture_planning_inputs()
    after = handler.db.capture_planning_inputs()

    def values(capture):
        return (
            next(
                row["default_lead_time_days"]
                for row in capture.configuration.part_types
                if row["name"] == "SYN-CAP-TYPE"
            ),
            capture.schedule_orders[0]["sales_order"],
            capture.purchase_orders[0]["qty_ordered"],
        )

    assert values(before) == (15, "OLD", 2)
    assert values(after) == (30, "NEW", 9)
    with pytest.raises(TypeError):
        before.configuration.overrides["SYN-CAP-PART"]["ticket_type"] = "FAB"


def test_failed_adapter_capture_releases_its_transaction(consistent_handler, monkeypatch):
    from pcmrp import planning_inputs

    handler, external = consistent_handler
    read = planning_inputs.read_planning_inputs

    def failure(query):
        query("SELECT part_number FROM overrides")
        raise RuntimeError("synthetic capture failure")

    with monkeypatch.context() as patcher:
        patcher.setattr(planning_inputs, "read_planning_inputs", failure)
        with pytest.raises(RuntimeError, match="synthetic capture failure"):
            handler.db.capture_planning_inputs()
    external.update_part_type("SYN-CAP-TYPE", default_lead_time_days=31)
    recovered = handler.db.capture_planning_inputs()
    assert (
        next(
            row["default_lead_time_days"] for row in recovered.configuration.part_types if row["name"] == "SYN-CAP-TYPE"
        )
        == 31
    )
    assert planning_inputs.read_planning_inputs is read


def test_sqlite_capture_reuses_only_its_read_handle_and_closes_with_owner(tmp_path, monkeypatch):
    import sqlite3
    from concurrent.futures import ThreadPoolExecutor

    from pcmrp import planning_inputs
    from pcmrp.db import LocalDB

    db = LocalDB(str(tmp_path / "capture.db"))
    external = db.open_connection()
    try:
        db.capture_planning_inputs()
        reader = db._planning_read_conn
        assert not reader.in_transaction
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            reader.execute("DELETE FROM part_types")
        reader.rollback()
        with monkeypatch.context() as patcher:

            def fail_after_read(query):
                query("SELECT name FROM part_types")
                raise RuntimeError("synthetic read failure")

            patcher.setattr(planning_inputs, "read_planning_inputs", fail_after_read)
            with pytest.raises(RuntimeError, match="synthetic read failure"):
                db.capture_planning_inputs()
        assert not reader.in_transaction
        external.update_part_type("FAB", default_lead_time_days=29)
        with ThreadPoolExecutor(max_workers=2) as workers:
            captured = list(workers.map(lambda _: db.capture_planning_inputs(), range(4)))
        assert db._planning_read_conn is reader and not reader.in_transaction
        assert all(
            next(row for row in item.configuration.part_types if row["name"] == "FAB")["default_lead_time_days"] == 29
            for item in captured
        )
    finally:
        external.close()
        db.close()
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        reader.execute("SELECT 1")
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        db.capture_planning_inputs()
    assert db._planning_read_conn is None


def test_waiting_sqlite_capture_cannot_reopen_a_closed_owner(tmp_path):
    import sqlite3
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from pcmrp.db import LocalDB

    db = LocalDB(str(tmp_path / "closed-capture.db"))
    started = threading.Event()

    def waiting_capture():
        started.set()
        return db.capture_planning_inputs()

    with ThreadPoolExecutor(max_workers=1) as worker:
        with db._planning_read_lock:
            pending = worker.submit(waiting_capture)
            assert started.wait(timeout=5)
            db.close()
        with pytest.raises(sqlite3.ProgrammingError, match="closed"):
            pending.result(timeout=5)
    assert db._planning_read_conn is None


def test_in_memory_capture_does_not_read_or_commit_uncommitted_inputs():
    from pcmrp.db import LocalDB

    db = LocalDB(":memory:")
    try:
        before = db.capture_planning_inputs()
        db.conn.execute("UPDATE part_types SET default_lead_time_days=31")
        with pytest.raises(RuntimeError, match="uncommitted"):
            db.capture_planning_inputs()
        assert db.conn.in_transaction
        db.conn.rollback()
        assert db.capture_planning_inputs() == before
        assert not db.conn.in_transaction
    finally:
        db.close()


def test_nested_operation_releases_source_reads_and_retains_all_records(consistent_handler):
    handler, external = consistent_handler
    owner = handler._production_planning
    with pytest.raises(RuntimeError, match="synthetic abort"):
        with owner.operation() as before:
            assert not handler.snap_reader.snapshot.conn.in_transaction
            assert not getattr(getattr(handler.db, "conn", None), "in_transaction", False)
            external.update_part_type("SYN-CAP-TYPE", default_lead_time_days=30)
            handler.reader._tables["PARTMAST"][1]["DESCRIPT"] = "NEW SOURCE DESCRIPTION"
            handler.reader._tables["BOM"][0]["QTYPER"] = 7
            _rpc(handler, "refresh_data")
            with owner.operation() as nested:
                assert nested is before
                assert handler.snap_reader.get_part("SYN-CAP-PART")["DESCRIPT"] != "NEW SOURCE DESCRIPTION"
                assert handler.snap_reader.get_bom_components("SYN-CAP-TOP")[0]["QTYPER"] == 2
                assert owner.resolved_parts()["SYN-CAP-PART"]["lead_days"] == 15
            raise RuntimeError("synthetic abort")
    with owner.operation() as after:
        assert after.snapshot_id != before.snapshot_id
        assert handler.snap_reader.get_part("SYN-CAP-PART")["DESCRIPT"] == "NEW SOURCE DESCRIPTION"
        assert handler.snap_reader.get_bom_components("SYN-CAP-TOP")[0]["QTYPER"] == 7
        assert owner.resolved_parts()["SYN-CAP-PART"]["lead_days"] == 30


def test_legacy_replica_retains_unknown_raw_fact_until_successful_refresh(consistent_handler, monkeypatch):
    handler, _external = consistent_handler
    handler.snapshot.conn.execute("ALTER TABLE partmast DROP COLUMN raw_parttype")
    handler.snapshot.conn.commit()
    handler.snapshot.init_schema()
    assert handler.snap_reader.get_part("SYN-CAP-PART")["RAW_PARTTYPE"] is None
    assert _rpc(handler, "query_inventory", {"search": "SYN-CAP-PART"})["items"][0]["parttype"] == "SYN-CAP-TYPE"
    load = handler.reader._load_table

    def failed(table, *args, **kwargs):
        if table == "PARTMAST":
            raise OSError("synthetic source unavailable")
        return load(table, *args, **kwargs)

    with monkeypatch.context() as patcher:
        patcher.setattr(handler.reader, "_load_table", failed)
        assert _rpc(handler, "refresh_data")["offline"]
    assert handler.snap_reader.get_part("SYN-CAP-PART")["RAW_PARTTYPE"] is None
    _rpc(handler, "refresh_data")
    assert handler.snap_reader.get_part("SYN-CAP-PART")["RAW_PARTTYPE"] == "PURCHASED"


def test_book_packets_and_appended_report_keep_one_capture_while_rendering(consistent_handler, monkeypatch, tmp_path):
    from pypdf import PdfReader

    from book_builder import make_report
    from book_builder.book_assembler import BookAssembler
    from pcmrp.models import flatten_bom_nodes

    handler, external = consistent_handler
    handler.reader._tables["PARTMAST"].append({"PARTNO": "SYN-CAP-TOP2", "PART_ASSY": "A", "PARTTYPE": "FAB"})
    handler.reader._tables["BOM"].append(
        {"BOMNO": "SYN-CAP-TOP2", "PARTNO": "SYN-CAP-PART", "QTYPER": 3, "ITEMNO": "1"}
    )
    handler.reader._tables["SALES"].append(
        {"SONO": "SYN-CAP-SO2", "PARTNO": "SYN-CAP-TOP2", "ORQTYREQ": 1, "QTYSHIP": 0}
    )
    _rpc(handler, "refresh_data")
    external.update_part_type("SYN-CAP-TYPE", is_work_order=True)
    external.set_config("output_path", str(tmp_path / "output"))
    external.set_config("drawings_path", str(tmp_path / "drawings"))
    external.set_config("templates_path", str(tmp_path / "templates"))
    for folder in ("drawings", "templates"):
        (tmp_path / folder).mkdir()
    render = BookAssembler.generate_sections
    report = make_report.generate_make_report
    observed = []
    report_metadata = []

    def render_then_edit(assembler, *args, **kwargs):
        assert not handler.snap_reader.snapshot.conn.in_transaction
        observed.append(
            [str(node.ticket_type) for node in flatten_bom_nodes(args[0]) if node.part_number == "SYN-CAP-PART"]
        )
        result = render(assembler, *args, **kwargs)
        assert any(section["name"] == "wo_SYN-CAP-PART" for section in result[0])
        external.update_part_type("SYN-CAP-TYPE", default_lead_time_days=30, is_work_order=False)
        external.set_override("SYN-CAP-PART", ticket_type="PURCHASED")
        return result

    def report_after_edit(*args, **kwargs):
        assert not handler.snap_reader.snapshot.conn.in_transaction
        report_metadata.append(kwargs["planning_metadata"])
        assert any(item["part_number"] == "SYN-CAP-PART" for item in kwargs["production_order_items"])
        return report(*args, **kwargs)

    monkeypatch.setattr(BookAssembler, "generate_sections", render_then_edit)
    monkeypatch.setattr(make_report, "generate_make_report", report_after_edit)
    request = {
        "aerials": ["SYN-CAP-TOP", "SYN-CAP-TOP2"],
        "sections": {
            "cover": False,
            "bom": True,
            "work_orders": True,
            "checklist": False,
            "shortage": False,
            "production_orders_report": True,
        },
    }
    reviewed = _rpc(handler, "preflight_check", request)
    result = _rpc(
        handler,
        "deliver_production_book",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "consistent-book",
            "preparation_id": reviewed["preparation_id"],
            "accepted_warning_ids": reviewed["warning_ids"],
        },
    )
    assert result["status"] == "completed", result
    assert observed == [["SYN-CAP-TYPE"], ["SYN-CAP-TYPE"]]
    assert len(report_metadata) == 1
    assert report_metadata[0]["snapshot_id"] == result["planning"]["snapshot_id"]
    assert result["planning"]["snapshot_id"] in PdfReader(result["output_path"]).metadata.subject
    assert handler._production_planning.capture().snapshot_id != result["planning"]["snapshot_id"]
