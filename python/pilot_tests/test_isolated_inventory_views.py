"""Actual Windows Job ownership and canonical Inventory over private file IPC."""

import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from threading import Event
from uuid import UUID

import pytest
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, baseline
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE

from book_builder.document_preparation import ReportSelectionError
from book_builder.production_catalog import PartNotFound
from book_builder.service.inventory import (
    FilterValuesQuery,
    InventoryQuery,
    InventoryService,
    PartQuery,
    WhereUsedQuery,
)
from book_builder.service.inventory_view import LocalInventoryViews, ViewUnavailable
from book_builder.service.isolated_views import IsolatedInventoryViews
from book_builder.service.report_queries import ProductionOrdersQuery, ReportPreparationQuery, ReportScopeQuery
from pcmrp.snapshot import SnapshotManager

ROOT = Path(__file__).resolve().parents[2]
HOST = ROOT / "scripts/service/inventory-worker/bin/Release/net481/Pcmrp.InventoryViewHost.exe"
ENTRY = ROOT / "scripts/service/inventory-worker/worker_entry.py"


@pytest.fixture
def views(tmp_path):
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built Windows InventoryViewHost required")
    workspace = tmp_path / "workers"
    workspace.mkdir()
    factory = IsolatedInventoryViews(HOST, Path(sys.executable), workspace, source_entry=ENTRY)
    try:
        yield factory
    finally:
        factory.close()


@pytest.fixture
def prepared(tmp_path):
    root = tmp_path / "generations"
    root.mkdir()
    return generation(root, stock=-2)


def receipts(factory):
    return [json.loads(path.read_bytes()) for path in factory.workspace.glob("*/process.json")]


@pytest.mark.skipif(os.name != "nt", reason="Windows directory notifications")
def test_directory_watch_survives_timeout_and_successive_atomic_publications(tmp_path):
    from book_builder.service.directory_changes import directory_changes

    pending, request = tmp_path / "request.pending", tmp_path / "request.json"
    with directory_changes(tmp_path) as changed:
        assert not changed(0)
        for n in range(5):
            pending.write_bytes(str(n).encode())
            assert changed(1000)
            pending.rename(request)
            assert changed(1000)
            assert request.read_bytes() == str(n).encode()
            request.unlink()
            assert changed(1000)
            assert not changed(0)
    tmp_path.rmdir()


def test_isolated_view_matches_all_canonical_reads_and_verifies_graceful_cleanup(views, prepared):
    queries = (
        ("query", InventoryQuery(search="COMP")),
        ("query", InventoryQuery(search="COMP", include_purchase_sizing=True)),
        ("detail", PartQuery(part_number="COMP")),
        ("filter_values", FilterValuesQuery(column="parttype")),
        ("where_used", WhereUsedQuery(part_number="COMP")),
        ("production_orders", ProductionOrdersQuery(aerials=("ROOT",))),
        ("report_inputs", ReportScopeQuery(sales_order=("SO1",), unit_types=("aerial",))),
    )
    with LocalInventoryViews().open(prepared, baseline(), date(2026, 10, 8)) as canonical:
        with views.open(prepared, baseline(), date(2026, 10, 8)) as isolated:
            for operation, query in queries:
                params = query.model_dump(mode="json")
                assert isolated.read(operation, params) == canonical.read(operation, params)
                if operation == "report_inputs":
                    result = isolated.read(operation, params)["result"]
                    assert result["aerial_parts"] == ["UTLN-TEST"]
                    assert result["items"][0]["part_number"] == "COMP"
                    assert result["items"][0]["net_needed"] == 7
            with pytest.raises(PartNotFound):
                isolated.read("detail", PartQuery(part_number="MISSING").model_dump(mode="json"))
            assert isolated.read("query", InventoryQuery().model_dump(mode="json"))["result"]["total"] == 2
    views.close()
    assert len(receipts(views)) == 1
    assert receipts(views)[0]["jobEmpty"] and not receipts(views)[0]["forcedStop"]
    assert receipts(views)[0]["exitCode"] == 0
    assert not list(views.workspace.glob("*/*.data"))


def test_repeated_pages_skip_worker_ipc_without_sharing_mutations_or_stale_status(views, prepared, monkeypatch):
    with views.open(prepared, baseline(), date(2026, 10, 8)) as isolated:
        calls = []
        send = isolated._request

        def observed(operation, *args, **kwargs):
            calls.append(operation)
            return send(operation, *args, **kwargs)

        monkeypatch.setattr(isolated, "_request", observed)
        params = InventoryQuery(search="COMP").model_dump(mode="json")
        detail = PartQuery(part_number="COMP").model_dump(mode="json")
        page = isolated.read("query", params)
        page["result"]["items"][0]["to_make"] = 999
        original = isolated.read("detail", detail)
        original["result"]["evidence"]["demands"].clear()
        stale = not original["freshness"]["is_stale"]
        monkeypatch.setattr(SnapshotManager, "source_is_stale", staticmethod(lambda _: stale))
        assert isolated.read("query", params)["result"]["items"][0]["to_make"] == 7
        verified = isolated.read("detail", detail)
        assert calls == ["query", "detail"]
        assert verified["result"]["evidence"]["demands"]
        assert verified["freshness"]["is_stale"] is stale
        assert verified["result"]["freshness"]["is_stale"] is stale
        isolated.read("query", params | {"include_purchase_sizing": True})
        assert calls == ["query", "detail", "query"]
        isolated.stop.set()
        with pytest.raises(ViewUnavailable):
            isolated.read("query", params)


def test_live_policy_handoff_replans_material_changes_and_matches_fresh_views(views, prepared):
    day = date(2026, 10, 8)
    initial = baseline()
    purchased = initial.part_types[0].model_copy(update={"name": "PURCHASED", "sourcing": "buy"})
    root = initial.overrides[0].model_copy(update={"part_number": "UTLN-TEST", "ticket_type": "PURCHASED"})
    buy = initial.model_copy(
        update={"part_types": (*initial.part_types, purchased), "overrides": (*initial.overrides, root)}
    )
    params = InventoryQuery(include_demand_breakdown=True, include_purchase_sizing=True).model_dump(mode="json")
    scope = ReportScopeQuery(sales_order=("SO1",), unit_types=("aerial",)).model_dump(mode="json")
    with views.open(prepared, initial, day) as isolated:
        for policy, expected in ((buy, 0), (initial, 7)):
            isolated.reconfigure(policy)
            result = isolated.read("query", params)
            component = next(row for row in result["result"]["items"] if row["partno"] == "COMP")
            assert component["to_make"] == expected
            with LocalInventoryViews().open(prepared, policy, day) as cold:
                assert result == cold.read("query", params)
                assert isolated.read("report_inputs", scope) == cold.read("report_inputs", scope)
    views.close()
    assert len(receipts(views)) == 1
    assert receipts(views)[0]["jobEmpty"] and receipts(views)[0]["exitCode"] == 0


def test_response_identity_is_checked_and_failed_view_is_stopped(views, prepared):
    with views.open(prepared, baseline(), date(2026, 10, 8)) as isolated:
        (isolated.directory / "response.json").write_text(json.dumps({"attempt": "wrong"}), encoding="utf-8")
        with pytest.raises(ViewUnavailable):
            isolated.read("query", InventoryQuery().model_dump(mode="json"))
    views.close()
    assert receipts(views)[0]["jobEmpty"]


def test_report_preparation_binds_visible_rows_and_keeps_business_rejections_reusable(views, prepared):
    scope = ReportScopeQuery(sales_order=("SO1",), unit_types=("aerial",))
    policy = baseline()
    root = policy.overrides[0].model_copy(update={"part_number": "UTLN-TEST", "ticket_type": "FAB"})
    policy = policy.model_copy(update={"overrides": (*policy.overrides, root)})
    with views.open(prepared, policy, date(2026, 10, 8)) as isolated:
        table = isolated.read("report_inputs", scope.model_dump(mode="json"))["result"]
        selection = ReportPreparationQuery(
            sales_order=("SO1",),
            unit_types=("aerial",),
            visible_parts=("COMP",),
            table_id=table["table_id"],
            filter_needs_only=True,
            filter_types=("CNC Plasma",),
        )
        result = isolated.read("prepare_report", selection.model_dump(mode="json"))["result"]
        assert result["table_id"] == table["table_id"]
        assert [(row["part_number"], row["net_needed"]) for row in table["items"]] == [
            ("COMP", 7),
            ("UTLN-TEST", 1),
        ]
        assert result["items"] == [table["items"][0]]
        for changes, code in (
            ({"table_id": "0" * 64}, "stale_table"),
            ({"visible_parts": ("MISSING",)}, "invalid_rows"),
            ({"visible_parts": ("COMP", "COMP")}, "invalid_rows"),
            ({"sales_order": ("MISSING",)}, "no_units"),
        ):
            invalid = selection.model_copy(update=changes)
            with pytest.raises(ReportSelectionError) as rejected:
                isolated.read("prepare_report", invalid.model_dump(mode="json"))
            assert rejected.value.code == code
            assert isolated.read("query", InventoryQuery().model_dump(mode="json"))["result"]["total"] == 2
        empty = selection.model_copy(update={"visible_parts": ()})
        assert isolated.read("prepare_report", empty.model_dump(mode="json"))["result"]["items"] == []
    views.close()
    assert len(receipts(views)) == 1
    assert receipts(views)[0]["jobEmpty"] and not receipts(views)[0]["forcedStop"]
    assert receipts(views)[0]["exitCode"] == 0


@pytest.mark.parametrize(
    "extra",
    [
        {"quantity": 999},
        {"server_path": "untrusted.pdf"},
        {"actor_sid": "S-1-5-21-1-2-3-1001"},
    ],
    ids=["caller-quantity", "caller-path", "caller-identity"],
)
@pytest.mark.parametrize("operation", ["production_orders", "report_inputs", "prepare_report"])
def test_report_calculation_refuses_caller_quantity_paths_and_identity(views, prepared, extra, operation):
    query = (
        ReportPreparationQuery(aerials=("UTLN-TEST",))
        if operation == "prepare_report"
        else ProductionOrdersQuery(aerials=("UTLN-TEST",))
    )
    params = query.model_dump(mode="json") | extra
    with pytest.raises(ViewUnavailable):
        with views.open(prepared, baseline(), date(2026, 10, 8)) as isolated:
            isolated.read(operation, params)
    views.close()
    proof = receipts(views)
    assert len(proof) == 1 and proof[0]["jobEmpty"]
    assert proof[0]["exitCode"] == 1 and not proof[0]["forcedStop"]


def test_bad_prepared_artifact_never_returns_ready_and_owned_job_finishes(views, prepared):
    with (prepared.directory / "snapshot.db").open("ab") as output:
        output.write(b"tampered")
    with pytest.raises(ViewUnavailable):
        with views.open(prepared, baseline(), date(2026, 10, 8)):
            pytest.fail("Changed source became ready")
    views.close()
    assert receipts(views)[0]["jobEmpty"] and receipts(views)[0]["exitCode"] == 1


def test_drained_factory_refuses_new_processes(views, prepared):
    views.close()
    with pytest.raises(ViewUnavailable):
        with views.open(prepared, baseline(), date(2026, 10, 8)):
            pytest.fail("Closed process owner admitted work")
    assert not list(views.workspace.iterdir())


def test_actual_service_publishes_and_reuses_isolated_views(views, prepared, service_database):  # noqa: F811
    with service_database.pooled() as database:
        service = InventoryService(
            database, generations=prepared.directory.parent, source_instance=UUID(INSTANCE), views=views
        )
        try:
            first = service.publish_refresh(prepared, expected_generation=None)
            assert first.cursor == 1
            response = service.query(ADMIN, InventoryQuery(search="COMP"))
            assert response["role"] == "Administrator" and response["result"]["items"][0]["to_make"] == 7
            from pcmrp.production_planning import BomLineSnapshot, planning_as_of_date

            day = date.fromisoformat(planning_as_of_date())
            lines = {"UTLN-TEST": (BomLineSnapshot("UTLN-TEST", "COMP", 12, "001"),)}
            # Hold the worker just like a slow Material Impact calculation.
            # An authorized hit must finish before the calculation is released.
            with ThreadPoolExecutor(2) as pool:
                with service._entry((prepared.generation_id, 1, day)):
                    hot = pool.submit(service.query, ADMIN, InventoryQuery(search="COMP"))
                    assert hot.result(timeout=2) == response
                    hot.result()["result"]["items"].clear()
                    cold = pool.submit(service.query, ADMIN, InventoryQuery(search="UTLN"))
                    assert not cold.done()
                assert cold.result(timeout=3)["result"]["items"][0]["partno"] == "UTLN-TEST"
            assert service.material_impact("other-source", 1, day, lines) is None
            assert service.material_impact(prepared.generation_id, 2, day, lines) is None
            assert service.material_impact(prepared.generation_id, 1, date(2001, 1, 2), lines) is None
            (impact,) = service.material_impact(prepared.generation_id, 1, day, lines)
            assert impact["before"]["to_make"] == 7 and impact["after"]["to_make"] == 9
            assert (
                service.material_impact(prepared.generation_id, 1, day, {"UTLN-TEST": lines["UTLN-TEST"] * 20000})
                is None
            )
            assert service.query(ADMIN, InventoryQuery(search="COMP")) == response
            changed = generation(prepared.directory.parent, stock=4)
            service.publish_refresh(changed, expected_generation=prepared.generation_id)
            response = service.query(ADMIN, InventoryQuery(search="COMP"))
            assert response["generation_id"] == changed.generation_id and response["result"]["items"][0]["to_make"] == 1
            assert len(list(views.workspace.iterdir())) == 2
        finally:
            service.close()
    views.close()
    assert len(receipts(views)) == 2 and all(row["jobEmpty"] and not row["forcedStop"] for row in receipts(views))


def test_request_deadline_stops_only_its_owned_hung_worker(views, prepared, tmp_path, monkeypatch):
    script = tmp_path / "hung.py"
    script.write_text(
        "import hashlib,json,time\nfrom pathlib import Path\n"
        "b=Path('view.json').read_bytes();v=json.loads(b)\n"
        "Path('ready.json').write_text(json.dumps({'attempt':v['attempt'],"
        "'configuration_sha256':hashlib.sha256(b).hexdigest(),'ready':True}))\n"
        "time.sleep(60)\n",
        encoding="utf-8",
    )
    views.arguments = subprocess.list2cmdline(["-I", str(script)])
    monkeypatch.setattr("book_builder.service.isolated_views.REQUEST_SECONDS", 0.1)
    with views.open(prepared, baseline(), date(2026, 10, 8)) as isolated:
        with pytest.raises(ViewUnavailable):
            isolated.read("query", InventoryQuery().model_dump(mode="json"))
    views.close()
    assert receipts(views)[0]["jobEmpty"] and receipts(views)[0]["forcedStop"]
    assert not list(views.workspace.glob("*/*.data"))


def test_late_process_creation_after_cancel_remains_owned(views, prepared, monkeypatch):
    entered, release = Event(), Event()
    original = subprocess.Popen

    def delayed(*args, **kwargs):
        entered.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(subprocess, "Popen", delayed)
    monkeypatch.setattr("book_builder.service.isolated_views.CLEANUP_SECONDS", 0.1)

    def open_view():
        with views.open(prepared, baseline(), date(2026, 10, 8)):
            pytest.fail("Cancelled late worker was admitted")

    with ThreadPoolExecutor(1) as executor:
        pending = executor.submit(open_view)
        assert entered.wait(10)
        try:
            with pytest.raises(ViewUnavailable, match="cleanup is unverified"):
                views.close()
        finally:
            # Restore the real helper's termination allowance before releasing
            # CreateProcess. Capacity must stay owned until its receipt exists.
            monkeypatch.setattr("book_builder.service.isolated_views.CLEANUP_SECONDS", 8)
            release.set()
        with pytest.raises(ViewUnavailable):
            pending.result()
    views.close()
    assert len(receipts(views)) == 1 and receipts(views)[0]["jobEmpty"]


def test_worker_failure_discards_the_cached_proxy_before_retry(views, prepared, service_database):  # noqa: F811
    with service_database.pooled() as database:
        service = InventoryService(
            database, generations=prepared.directory.parent, source_instance=UUID(INSTANCE), views=views
        )
        try:
            service.publish_refresh(prepared, expected_generation=None)
            owner = next(iter(views._owners))
            owner.stop.set()
            assert owner.done.wait(10)
            with pytest.raises(ViewUnavailable):
                service.query(ADMIN, InventoryQuery(search="COMP"))
            assert service.query(ADMIN, InventoryQuery(search="COMP"))["result"]["items"][0]["to_make"] == 7
            assert len(list(views.workspace.iterdir())) == 2
        finally:
            service.close()


def test_unverified_cleanup_retains_capacity(views, prepared, monkeypatch):
    import book_builder.service.isolated_views as process_module

    original = process_module.ViewMessages.read

    def changed_receipt(messages, name, limit):
        result = original(messages, name, limit)
        return result | {"attempt": "wrong"} if name == "process.json" else result

    monkeypatch.setattr(process_module.ViewMessages, "read", changed_receipt)
    with views.open(prepared, baseline(), date(2026, 10, 8)):
        pass
    with pytest.raises(ViewUnavailable, match="cleanup is unverified"):
        views.close()
    assert len(views._owners) == 1
    # The real independent receipt is valid and the process is stopped. Restore
    # only this test's synthetic read corruption so fixture teardown can verify.
    owner = next(iter(views._owners))
    real = original(owner.messages, "process.json", 4096)
    assert real["jobEmpty"] and real["attempt"] == owner.identity["attempt"]
    owner.verified = True
    views.released(owner)
