"""Pure contract and retained Inventory checks. No server, enrollment or cluster required."""

import json
from datetime import date
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.agent_protocol import MAX_ANSWER_BYTES, AgentDemand, AgentFind, AgentPart, AgentWork
from book_builder.bridge_assertions import Rejected
from book_builder.production_catalog import PartNotFound
from book_builder.service.admission import CONTRACT, PLANNING_ROUTES, ServiceRequest
from book_builder.service.agent_access_records import read_records
from book_builder.service.agent_access_values import AgentConnect, AgentRead
from book_builder.service.api import openapi
from book_builder.service.api_contract import parse_body
from book_builder.service.inventory import StockUnitsQuery
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.store import StoreConflict
from pilot_tests.test_service_policy import OPERATOR, baseline
from tests.test_source_generation import prepare, source_files


class FixtureInventory:
    """The same typed read inputs the real InventoryService forwards to its selected view."""

    def __init__(self, view, generation_id):
        self.view = view
        self.generation_id = generation_id

    def read(self, actor, operation, query):
        assert actor == OPERATOR
        page = self.view.read(operation, query.model_dump(mode="json"))
        return page | {"generation_id": self.generation_id, "policy_revision": "2"}

    def query(self, actor, query):
        assert query.limit <= 10 and not query.require_purchasing and not query.include_purchase_sizing
        return self.read(actor, "query", query)

    def detail(self, actor, query):
        return self.read(actor, "detail", query)

    def work_order_components(self, actor, query):
        return self.read(actor, "work_order_components", query)

    def stock_units(self, actor, query):
        assert isinstance(query, StockUnitsQuery)
        return self.read(actor, "stock_units", query)


@pytest.fixture
def inventory(tmp_path):
    files = source_files(
        tmp_path / "synthetic",
        stock=-2,
        stock_targets=(3, 10),
        extra_parts=[
            dict(PARTNO="WIRE-FT", PART_ASSY="P", UNIT="FT", POUNIT="REEL", PORATIO=100, ONHAND=2.5),
            dict(PARTNO="WIRE-UNKNOWN", PART_ASSY="P", UNIT="", POUNIT="BOX", PORATIO=10, ONHAND=1),
        ],
        extra_bom_lines=[
            dict(BOMNO="UTLN-TEST", PARTNO="WIRE-FT", ITEMNO="002", QTY=12.5),
            dict(BOMNO="UTLN-TEST", PARTNO="WIRE-UNKNOWN", ITEMNO="003", QTY=4),
        ],
    )
    sealed = prepare(tmp_path / "generation", files)
    with LocalInventoryViews().open(sealed, baseline(), date(2026, 10, 8)) as view:
        yield FixtureInventory(view, sealed.generation_id)


def test_read_only_queries_match_the_employee_views_and_cite_the_same_generation(inventory):
    rows = [
        read_records(inventory, OPERATOR, query)
        for query in (
            AgentFind(tool="find_inventory", query="COM"),
            AgentPart(tool="part_details", part_number="comp"),
            AgentDemand(tool="explain_demand", part_number="COMP"),
            AgentWork(tool="work_order_components", part_number="UTLN-TEST"),
        )
    ]
    assert all(row.source == rows[0].source for row in rows)
    assert rows[0].source.generation_id == inventory.generation_id and rows[0].source.last_load
    assert rows[0].source.business_date == date(2026, 10, 8)
    found, part, demand, work = (row.records for row in rows)
    assert found.total == 1 and found.items[0].part_number == part.part_number == "COMP"
    assert found.items[0].on_hand == part.on_hand == -2
    assert part.lead_days == 12 and part.part_type == "CNC Plasma"
    assert demand.net_needed == 10 and demand.inventory_deficit == 2
    by_id = {line.demand_id: line for line in demand.demands}
    line = by_id["demand:SO1:UTLN-TEST:1/001:COMP"]
    assert (line.quantity, line.need_by_date, line.kind) == (10, date(2026, 10, 20), "order")
    assert by_id["minimum-stock:COMP"].quantity == 3
    assert work.part_number == "UTLN-TEST"
    assert found.items[0].stock_unit == part.stock_unit == demand.stock_unit == work.assembly_stock_unit == "EA"
    assert all(row.stock_unit == "EA" for row in demand.demands)
    assert {item.part_number: (item.quantity_per, item.stock_unit) for item in work.components} == {
        "COMP": (10, "EA"),
        "WIRE-FT": (12.5, "FT"),
        "WIRE-UNKNOWN": (4, None),
    }
    for row in rows:
        text = row.model_dump_json()
        assert len(text.encode()) <= MAX_ANSWER_BYTES
        assert not any(
            private in text for private in ("supplier", "pcmrp-po-line", "actor_sid", "session", "retain this", "path")
        )
    with pytest.raises(PartNotFound):
        read_records(inventory, OPERATOR, AgentPart(tool="part_details", part_number="COM"))


def test_stock_units_follow_each_part_on_lookups_and_demand_without_substituting_purchase_labels(inventory):
    items = read_records(inventory, OPERATOR, AgentFind(tool="find_inventory", query="WIRE")).records.items
    assert {item.part_number: (item.on_hand, item.stock_unit) for item in items} == {
        "WIRE-FT": (2.5, "FT"),
        "WIRE-UNKNOWN": (1, None),
    }
    for item in items:
        part = read_records(inventory, OPERATOR, AgentPart(tool="part_details", part_number=item.part_number))
        demand = read_records(inventory, OPERATOR, AgentDemand(tool="explain_demand", part_number=item.part_number))
        assert part.records.stock_unit == demand.records.stock_unit == item.stock_unit
        assert demand.records.demands
        assert all(line.stock_unit == item.stock_unit for line in demand.records.demands)
        for answer in (part, demand):
            assert answer.model_dump(mode="json")["records"]["stock_unit"] == item.stock_unit
            assert "REEL" not in answer.model_dump_json() and "BOX" not in answer.model_dump_json()


@pytest.mark.parametrize("moved", [{"generation_id": "b" * 64}, {"policy_revision": "3"}])
def test_stock_units_cannot_be_mixed_across_selections(inventory, moved, monkeypatch):
    read = inventory.stock_units
    monkeypatch.setattr(inventory, "stock_units", lambda *args: read(*args) | moved)
    with pytest.raises(StoreConflict, match="stock unit lookup"):
        read_records(inventory, OPERATOR, AgentFind(tool="find_inventory", query="WIRE"))


def test_unit_projection_is_worker_only_and_capped_at_one_assembly_and_ten_rows():
    from book_builder.service.view_worker import _QUERIES

    assert _QUERIES["stock_units"] is StockUnitsQuery
    assert all("stock_units" not in name for name in openapi()["paths"])
    assert len(StockUnitsQuery(part_numbers=("ITEM",) * 11).part_numbers) == 11
    with pytest.raises(ValidationError):
        StockUnitsQuery(part_numbers=("ITEM",) * 12)


def test_pages_are_bounded_and_do_not_forward_private_or_unknown_fields(inventory, monkeypatch):
    original = inventory.query

    def oversized(actor, query):
        page = original(actor, query)
        row = page["result"]["items"][0]
        items = [row | {"supplier": "private", "descript": "\u202e" + "A" * 9000, "hidden": "private"}] * 12
        page["result"].update(items=items, total=123)
        return page

    monkeypatch.setattr(inventory, "query", oversized)
    result = read_records(inventory, OPERATOR, AgentFind(tool="find_inventory", query="COM"))
    assert len(result.records.items) == 10 and result.records.total == 123 and result.records.truncated
    assert all(len(row.description) == 160 for row in result.records.items)
    assert "private" not in result.model_dump_json() and "\u202e" not in result.model_dump_json()


@pytest.mark.parametrize("bad", ["", " ", "a", "*", "%", "../secret", r"C:\secret", "//share", "a\nb", "x" * 65])
def test_search_needs_a_bounded_plain_inventory_term(bad):
    with pytest.raises(ValidationError):
        AgentFind(tool="find_inventory", query=bad)


def test_no_unknown_routes_actors_paths_repeated_fields_or_scope_widening():
    context = {"actor_sid": OPERATOR.sid, "instance_id": str(uuid4())}
    call = {
        "expected_context": context,
        "connection_id": str(uuid4()),
        "request_id": str(uuid4()),
        "query": {"tool": "explain_demand", "part_number": "COMP"},
    }
    assert parse_body(json.dumps(call).encode(), AgentRead).query.part_number == "COMP"
    for bad in (
        {"actor_sid": OPERATOR.sid},
        {"supervise": True},
        {"query": call["query"] | {"file": "anything"}},
        {"query": {"tool": "inventory_sql", "sql": "invalid"}},
        {"query": {"tool": "read_file", "path": "hidden"}},
        {"query": {"tool": "work_order_components", "employee": "another person"}},
        {"request_id": "00000000-0000-0000-0000-000000000000"},
    ):
        with pytest.raises(Rejected):
            parse_body(json.dumps(call | bad).encode(), AgentRead)
    with pytest.raises(Rejected):
        parse_body(json.dumps(call).replace('"part_number":', '"part_number":"X","part_number":').encode(), AgentRead)
    for scopes in ([], ["part_details"] * 2, ["approve"]):
        with pytest.raises(ValidationError):
            AgentConnect(
                expected_context=context,
                expected_revision="0",
                expected_system_revision="1",
                expected_access_revision="1",
                scopes=tuple(scopes),
            )


def test_only_consent_and_revocation_take_command_ids():
    paths = openapi()["paths"]
    assert "/agent-tools/read" in PLANNING_ROUTES
    for operation in ("connections", "read", "connect", "revoke"):
        write = operation in ("connect", "revoke")
        path = "/agent-tools/" + operation
        spec = paths[path]["post"]
        assert ("X-PCMRP-Command-Id" in {item["name"] for item in spec["parameters"]}) == write
        for command in ("", str(uuid4())):
            request = ServiceRequest("POST", path, b"{}", "application/json", CONTRACT, "", command)
            if bool(command) == write:
                request.validate()
            else:
                with pytest.raises(Rejected):
                    request.validate()
    with pytest.raises(Rejected):
        ServiceRequest("POST", "/agent-tools/query", b"{}", "application/json", CONTRACT, "", "").validate()
