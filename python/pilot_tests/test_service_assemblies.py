"""Bounded assembly selection preserves canonical classification and source facts."""

import os
from contextlib import closing
from datetime import date
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.inventory import AssemblySearchQuery
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.isolated_views import IsolatedInventoryViews
from book_builder.service.policy import Classification, ClassifyParts
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted as admitted
from pilot_tests.test_inventory_admission import signing_key as signing_key
from pilot_tests.test_inventory_api import call, context
from pilot_tests.test_inventory_api import operations as operations
from pilot_tests.test_isolated_inventory_views import HOST, receipts
from pilot_tests.test_isolated_inventory_views import prepared as prepared
from pilot_tests.test_isolated_inventory_views import views as views
from pilot_tests.test_service_inventory import inventory as inventory
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline
from pilot_tests.test_service_policy import policies as policies
from pilot_tests.test_source_publication import store as store


def test_assembly_selection_is_bounded_and_rebinds_policy_without_inventory_math(inventory, policies):  # noqa: F811
    selected = inventory.assemblies(OPERATOR, AssemblySearchQuery(limit=1))
    rows = selected["result"]["items"]
    assert [(row["partno"], row["part_assy"]) for row in rows] == [("COMP", "A")]
    assert selected["result"]["total"] == 2
    assert inventory.assemblies(OPERATOR, AssemblySearchQuery(offset=2))["result"]["items"] == []
    assert inventory.assemblies(OPERATOR, AssemblySearchQuery(query="missing"))["result"]["total"] == 0
    assert inventory.assemblies(OPERATOR, AssemblySearchQuery(query="comp"))["result"]["items"] == rows
    second = inventory.assemblies(OPERATOR, AssemblySearchQuery(offset=1, limit=1))["result"]["items"]
    assert [row["partno"] for row in second] == ["UTLN-TEST"]
    assert inventory.assemblies(OPERATOR, AssemblySearchQuery(query="%", limit=1))["result"]["items"] == rows
    inventory.policy.classify(
        ADMIN,
        ClassifyParts(
            command_id=uuid4(),
            expected_revision=1,
            parts=(Classification(part_number="COMP", ticket_type="FAB"),),
        ),
    )
    changed = inventory.assemblies(OPERATOR, AssemblySearchQuery())
    assert changed["generation_id"] == selected["generation_id"] and changed["policy_revision"] == "2"
    assert changed["result"]["items"][0]["parttype"] == "FAB"
    policies[3].execute("UPDATE companion_service.principals SET enabled=false")
    with pytest.raises(Forbidden):
        inventory.assemblies(OPERATOR, AssemblySearchQuery())


def test_paging_and_dynamic_type_filter_reuse_one_immutable_assembly_list(prepared, monkeypatch):  # noqa: F811
    with LocalInventoryViews().open(prepared, baseline(), date(2026, 10, 8)) as view:
        calls = []
        classify = view._catalog.search_assemblies

        def count(params):
            calls.append(params["query"])
            return classify(params)

        monkeypatch.setattr(view._catalog, "search_assemblies", count)

        def page(**params):
            return view.read("assemblies", AssemblySearchQuery(**params).model_dump(mode="json"))["result"]

        first = page(limit=1)
        original_type = first["items"][0]["parttype"]
        first["items"][0]["parttype"] = "CHANGED REPLY"
        rows = page()["items"]
        assert page(offset=1)["items"] == rows[1:]
        assert rows[0]["parttype"] == original_type
        matching = [row for row in rows if row["parttype"] == original_type]
        assert page(type_filter=original_type.lower())["items"] == matching
        assert page(type_filter="NO SUCH TYPE")["total"] == 0
        assert calls == [""]
        assert page(query="COMP", type_filter=original_type)["items"] == [rows[0]]


@pytest.mark.parametrize("worker", ["source", "frozen"])
def test_native_assembly_page_matches_shared_readonly_catalog_and_preserves_inventory(
    views,  # noqa: F811
    prepared,  # noqa: F811
    worker,
    tmp_path,
):
    if worker == "frozen":
        supplied = os.environ.get("COMPANION_FROZEN_SERVICE_PAYLOAD")
        if not supplied:
            pytest.skip("Explicit verified frozen service payload required")
        workspace = tmp_path / "frozen-views"
        workspace.mkdir()
        views = IsolatedInventoryViews(HOST, Path(supplied) / "InventoryViewWorker/InventoryViewWorker.exe", workspace)
    day = date(2026, 10, 8)
    with closing(views), LocalInventoryViews().open(prepared, baseline(), day) as canonical:
        with views.open(prepared, baseline(), day) as isolated:
            for query in (
                AssemblySearchQuery(limit=1),
                AssemblySearchQuery(offset=1),
                AssemblySearchQuery(query="utln"),
            ):
                params = query.model_dump(mode="json")
                assert isolated.read("assemblies", params) == canonical.read("assemblies", params)
                assert isolated.read("assemblies", params)["result"]["business_date"] == day.isoformat()
            assert (
                isolated.read("assemblies", AssemblySearchQuery(query="%" * 24 + "Z").model_dump(mode="json"))[
                    "result"
                ]["items"]
                == []
            )
            assert isolated.read("query", {"limit": 1, "offset": 0})["result"]["total"] == 2
            args = {"part_number": "UTLN-TEST", "offset": 0}
            assert isolated.read("work_order_components", args) == canonical.read("work_order_components", args)
            if worker == "source":
                page = isolated.read("sales_orders", {"query": "utln-test", "offset": 0, "limit": 1})
                assert page["result"]["items"][0]["sales_order"] == "SO1"
    assert len(receipts(views)) == 1 and receipts(views)[0]["jobEmpty"]


def test_public_assembly_selection_uses_authenticated_read_without_command(operations, signing_key):  # noqa: F811
    status, value = call(operations, signing_key, "/inventory/assemblies", {"limit": 1}, sid=OPERATOR.sid)
    assert status == 200 and value["context"] == context(operations, sid=OPERATOR.sid)
    assert value["role"] == "Operator" and value["result"]["items"][0]["partno"] == "COMP"
    assert value["result"]["items"][0]["parttype"]
    assert value["freshness"]["offline"] is False


def test_report_components_use_quantity_one_on_the_selected_source(operations, signing_key):  # noqa: F811
    def page(part, **params):
        return call(operations, signing_key, "/inventory/components", {"part_number": part, **params}, sid=OPERATOR.sid)

    status, result = page("UTLN-TEST")
    assert status == 200 and result["context"] == context(operations, sid=OPERATOR.sid)
    assert result["result"]["business_date"] and result["result"]["total"] == 1
    component = result["result"]["rows"][0]
    assert component["part_number"] == "COMP" and component["qty_per"] > 0
    assert "qty_required" in component and "on_hand" in component
    assert page("COMP")[1]["result"]["rows"] == []
    from book_builder.production_catalog import PartNotFound

    with pytest.raises(PartNotFound):
        page("MISSING")
    with pytest.raises(PartNotFound):
        page("UTLN-TEST", path=[999])


def test_cached_report_components_rebind_to_new_source_stock(inventory, policies):  # noqa: F811
    from book_builder.service.report_components import ReportComponentQuery
    from pilot_tests.test_source_publication import generation

    _, sources, root, _ = policies
    query = ReportComponentQuery(part_number="UTLN-TEST")
    before = inventory.report_components(OPERATOR, query)
    assert inventory.report_components(OPERATOR, query) == before
    sources.publish(generation(root, stock=20), expected_generation=before["generation_id"])
    after = inventory.report_components(OPERATOR, query)
    assert after["generation_id"] != before["generation_id"]
    first = before["result"]["rows"][0]
    second = after["result"]["rows"][0]
    assert first["part_number"] == second["part_number"] == "COMP"
    assert (first["on_hand"], second["on_hand"]) == (-2, 20)
    assert second["net_needed"] < first["net_needed"]


def test_manual_components_return_original_order_and_rebind_to_current_policy(operations, signing_key):  # noqa: F811
    def page(part, offset=0):
        status, reply = call(
            operations,
            signing_key,
            "/inventory/work-order-components",
            {"part_number": part, "offset": offset},
            sid=OPERATOR.sid,
        )
        assert status == 200 and reply["context"] == context(operations, sid=OPERATOR.sid)
        return reply

    before = page("utln-test")
    result = before["result"]
    assert result["part_number"] == "UTLN-TEST" and result["total"] == 1
    component = result["rows"][0]
    assert component["part_number"] == "COMP" and component["qty_per"] == component["qty_required"] == 10
    assert component["part_assy"] == "A" and result["business_date"]
    assert page("COMP")["result"]["rows"] == []
    operations.inventory.policy.classify(
        ADMIN,
        ClassifyParts(
            command_id=uuid4(), expected_revision=1, parts=(Classification(part_number="COMP", ticket_type="FAB"),)
        ),
    )
    after = page("UTLN-TEST")
    assert after["policy_revision"] != before["policy_revision"]
    assert after["result"]["rows"][0]["ticket_type"] == "FAB"


def test_manual_component_pages_keep_every_occurrence_and_fraction(tmp_path):
    from book_builder.production_catalog import PartNotFound
    from tests.test_source_generation import prepare, source_files, write_table

    source = source_files(tmp_path / "source")
    fixture = tmp_path / "long-bom"
    fixture.mkdir()
    quantities = [index + 0.25 for index in range(203)]
    write_table(
        fixture,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)",
        [
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO=f"{index:04}", QTY=value)
            for index, value in enumerate(quantities)
        ],
    )
    source["BOM.DBF"] = (fixture / "BOM.DBF").read_bytes()
    generation = prepare(tmp_path / "generation", source)
    with LocalInventoryViews().open(generation, baseline(), date(2026, 10, 8)) as view:

        def page(offset):
            return view.read("work_order_components", {"part_number": "UTLN-TEST", "offset": offset})["result"]

        pages = [page(offset) for offset in (0, 100, 200)]
        assert [len(value["rows"]) for value in pages] == [100, 100, 3]
        assert all(value["total"] == 203 for value in pages)
        rows = [row for value in pages for row in value["rows"]]
        assert [row["qty_required"] for row in rows] == quantities
        assert all(row["part_number"] == "COMP" and row["qty_per"] == row["qty_required"] for row in rows)
        with pytest.raises(PartNotFound):
            page(203)


def test_component_pages_reuse_only_successful_results_on_their_own_view(tmp_path):
    from unittest.mock import patch

    from book_builder.production_catalog import PartNotFound
    from tests.test_source_generation import prepare, source_files

    generation = prepare(tmp_path / "generation", source_files(tmp_path / "source"))
    params = {"part_number": "UTLN-TEST", "path": [], "offset": 0}
    with LocalInventoryViews().open(generation, baseline(), date(2026, 10, 8)) as view:
        view.COMPONENT_CACHE_PAGES = 2
        with patch.object(view._components, "page", wraps=view._components.page) as calculate:
            first = view.read("report_components", params)["result"]
            first["rows"][0]["qty_per"] = -999
            view.read("report_components", {**params, "part_number": "COMP"})
            assert view.read("report_components", params)["result"]["rows"][0]["qty_per"] == 10
            assert calculate.call_count == 2
            view.read("work_order_components", params)
            view.read("report_components", {**params, "part_number": "COMP"})
            assert calculate.call_count == 3
            with pytest.raises(PartNotFound):
                view.read("report_components", {**params, "path": [999]})
            assert len(view._component_pages) == 2

    with LocalInventoryViews().open(generation, baseline(), date(2026, 10, 9)) as later:
        later.COMPONENT_CACHE_BYTES = 1
        page = later.read("report_components", params)["result"]
        assert page["business_date"] == "2026-10-09"
        assert not later._component_pages


def test_public_sales_order_search_preserves_order_context_and_open_lines(operations, signing_key):  # noqa: F811
    def search(**params):
        status, page = call(operations, signing_key, "/sales-orders/search", params, sid=OPERATOR.sid)
        assert status == 200
        assert page["context"] == context(operations, sid=OPERATOR.sid)
        return page["result"]

    first = search(limit=1)["items"][0]
    assert first["sales_order"] == "SO1" and first["part_number"] == "UTLN-TEST"
    assert first in search(query="utln-test")["items"]
    assert first in search(query="so1")["items"]
    assert search(query="missing") == {"items": [], "total": 0}


@pytest.mark.parametrize(
    "change",
    [
        {"limit": 0},
        {"limit": 501},
        {"offset": -1},
        {"offset": 1000001},
        {"limit": True},
        {"query": "x" * 257},
        {"actor_sid": ADMIN.sid},
    ],
)
def test_assembly_query_rejects_unbounded_or_caller_authority_inputs(change):
    with pytest.raises(ValidationError):
        AssemblySearchQuery.model_validate(change)
