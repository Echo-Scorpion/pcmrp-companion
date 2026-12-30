"""Signed typed Inventory requests exercise the real retained service owners."""

import json
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api import ContextChanged, InventoryOperations, InventoryRow, PlanningDetail
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline, counts, policies  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from tests.test_source_generation import INSTANCE, prepare, source_files


@pytest.fixture
def operations(admitted, policies, policy_instance, signing_key):  # noqa: F811
    _, sources, root, _ = policies
    sources.publish(generation(root, stock=-2), expected_generation=None)
    with policy_instance.pooled() as database:
        # Pool startup runs on a worker. An empty disposable cluster may take
        # longer to open its first connection than one signed request may wait.
        # Only the fixture waits for readiness. Timed requests still get 2 s.
        database._pool.wait(timeout=15)
        value = InventoryOperations(
            signing_key.public_key(), database, generations=root, source_instance=UUID(INSTANCE)
        )
        try:
            yield value
        finally:
            value.close()


def call(operations, key, path, body=None, *, command_id="", cursor="", sid=ADMIN.sid):
    request = ServiceRequest(
        "GET" if body is None else "POST",
        path,
        b"" if body is None else body if isinstance(body, bytes) else json.dumps(body).encode(),
        "" if body is None else "application/json",
        CONTRACT,
        cursor,
        command_id,
    )
    return operations.execute(sign(key, operations.admission, request, changes={"sub": sid}), request)


def context(operations, *, sid=ADMIN.sid):
    return {"instance_id": str(operations.admission.instance_id), "actor_sid": sid}


def test_purchasing_and_detail_carry_the_same_stock_targets_without_growing_inventory_pages(tmp_path):
    files = source_files(tmp_path / "dbfs", stock=8, order_multiple=10, stock_targets=(5, 12))
    sealed = prepare(tmp_path / "generation", files)
    with LocalInventoryViews().open(sealed, baseline(), date(2026, 10, 8)) as view:
        rows = view.read("query", {"search": "COMP"})["result"]["items"]
        purchased = view.read("query", {"search": "COMP", "include_purchase_sizing": True})["result"]["items"][0]
        planning = view.read("detail", {"part_number": "COMP"})["result"]
        unconfigured = view.read("detail", {"part_number": "UTLN-TEST"})["result"]
        assembly_query = {"query": "COMP", "offset": 0, "limit": 1}
        old_picker = view.read("assemblies", assembly_query)["result"]["items"][0]
        new_picker = view.read("assemblies", {**assembly_query, "include_stock_targets": True})["result"]["items"][0]
    assert len(rows) == 1 and "stock_targets" not in rows[0]
    assert "stock_targets" not in unconfigured
    assert "stock_targets" not in old_picker and new_picker["stock_targets"] == planning["stock_targets"]
    item = InventoryRow.model_validate_json(json.dumps(purchased))
    detail = PlanningDetail.model_validate_json(json.dumps(planning))
    assert item.stock_targets == detail.stock_targets
    assert (detail.stock_targets.minimum, detail.stock_targets.maximum) == (5, 12)
    assert detail.stock_targets.shortage_to_minimum == 2
    assert item.to_make == detail.net_needed == detail.stock_targets.replenishment_quantity == 2


def test_purchasing_breakdown_links_the_bom_order_floor_and_purchase_once(tmp_path):
    files = source_files(tmp_path / "dbfs", stock=-2, ordered=7, stock_targets=(3, 10))
    sealed = prepare(tmp_path / "generation", files)
    with LocalInventoryViews().open(sealed, baseline(), date(2026, 10, 8)) as view:
        page = view.read("query", {"search": "COMP", "include_demand_breakdown": True, "include_purchase_sizing": True})
        detail = view.read("detail", {"part_number": "COMP"})["result"]

    (item,) = page["result"]["items"]
    assert detail["snapshot_id"] == page["result"]["planning"]["snapshot_id"]
    assert (item["order_demand"], item["shelf_demand"], item["to_make"]) == (10, 3, 10)
    assert detail["net_needed"] == item["to_make"]
    evidence = detail["evidence"]
    assert all(row["part_number"] == "COMP" for rows in evidence.values() for row in rows)
    root = "demand:SO1:UTLN-TEST:1"
    component = f"{root}/001:COMP"
    floor = "minimum-stock:COMP"
    demands = {row["demand_id"]: row for row in evidence["demands"]}
    assert set(demands) == {component, floor}
    assert (demands[component]["planning_demand_id"], demands[component]["need_by_date"]) == (root, "2026-10-20")
    assert (demands[component]["quantity"], demands[floor]["quantity"]) == (10, 3)
    assert demands[floor]["kind"] == "minimum_stock"
    (purchase,) = (row for row in evidence["supply"] if row["kind"] == "purchase_line")
    assert purchase["supply_id"] == "pcmrp-po-line:000001:0001"
    assert (purchase["quantity"], purchase["remaining_quantity"], purchase["available_date"]) == (5, 0, None)
    (allocation,) = evidence["allocations"]
    assert (allocation["demand_id"], allocation["supply_id"], allocation["quantity"]) == (
        floor,
        purchase["supply_id"],
        5,
    )
    (deficit,) = evidence["inventory_deficits"]
    assert (deficit["demand_id"], deficit["quantity"]) == (floor, 2)
    (shortage,) = evidence["shortages"]
    assert (shortage["demand_id"], shortage["quantity"]) == (component, 10)


def test_filtered_purchasing_nets_a_negative_only_row(operations, signing_key, policies):  # noqa: F811
    _, sources, root, _ = policies
    query = {
        "type_filter": "CNC Plasma",
        "include_purchase_sizing": True,
        "include_demand_breakdown": True,
        "column_filters": {"to_make": {"type": "numeric", "min": 0, "nonZero": True}},
    }
    for outstanding in (0, 2):
        files = source_files(
            root.parent / uuid4().hex,
            stock=-2,
            ordered=2 + outstanding,
            aggregate_on_order=outstanding,
            sales_quantity=0,
        )
        sealed = prepare(root / uuid4().hex, files, capture=uuid4().hex)
        sources.publish(sealed, expected_generation=sources.current().generation.generation_id)
        status, purchased = call(operations, signing_key, "/inventory/query", query, sid=OPERATOR.sid)
        assert status == 200 and purchased["generation_id"] == sealed.generation_id
        status, detail = call(operations, signing_key, "/inventory/detail", {"part_number": "COMP"}, sid=OPERATOR.sid)
        assert status == 200 and detail["generation_id"] == sealed.generation_id
        planning = detail["result"]
        assert (planning["system_demand"], planning["inventory_deficit"], planning["net_needed"]) == (
            0,
            2,
            2 - outstanding,
        )
        assert planning["allocated_purchase_supply"] == outstanding
        items = purchased["result"]["items"]
        if outstanding == 0:
            (item,) = items
            assert (item["partno"], item["order_demand"], item["shelf_demand"]) == ("COMP", 0, 0)
            assert (item["planning_eligible_on_hand"], item["to_make"]) == (-2, 2)
            assert item["purchase_sizing"]["status"] == "make_in_house"
        else:
            assert items == []


def test_material_impact_uses_only_a_matching_ready_plan_after_engineering_authorization(
    operations,
    signing_key,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
):
    from book_builder.service.bom_source import EngineeringSource
    from book_builder.service.bom_values import EngineeringBomLine

    actor = OPERATOR.sid
    parent = {"parent_part_number": "UTLN-TEST"}
    status, opened = call(operations, signing_key, "/engineering/bom/open", parent, sid=actor)
    assert status == 200
    header = opened["bom"]
    row = {k: header["source_lines"][0][k] for k in EngineeringBomLine.model_fields}
    scenario = {
        **parent,
        "mode": "planning",
        "source_fingerprint": header["source_fingerprint"],
        "lines": [row | {"quantity": 12}],
    }
    path = "/engineering/bom/analysis"
    status, expected = call(operations, signing_key, path, scenario, sid=actor)
    assert status == 200
    (changed,) = expected["analysis"]["materials"]
    assert changed["before"]["to_make"] == 7 and changed["after"]["to_make"] == 9
    assert call(operations, signing_key, "/inventory/query", {"limit": 2}, sid=actor)[0] == 200
    cold = EngineeringSource.compare_materials
    calls = []

    def observe(reader, lines, as_of):
        calls.append(as_of)
        return cold(reader, lines, as_of)

    monkeypatch.setattr(EngineeringSource, "compare_materials", observe)
    assert call(operations, signing_key, path, scenario, sid=actor) == (status, expected)
    assert calls == []
    other_day = "2001-01-02"
    assert call(operations, signing_key, path, scenario | {"as_of": other_day}, sid=actor)[0] == 200
    assert calls == [date.fromisoformat(other_day)]
    assert call(operations, signing_key, path, scenario | {"source_fingerprint": "a" * 64}, sid=actor)[0] == 409
    owner = policies[3]
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (actor,))
    with pytest.raises(Forbidden):
        call(operations, signing_key, path, scenario, sid=actor)


def test_engineering_reuses_inventory_verification_but_authorizes_its_own_reader(operations, policies):  # noqa: F811
    _, _, _, owner = policies
    inventory = operations.inventory.policy.read(ADMIN)
    engineering = operations.bom_editor.policy.read(OPERATOR)
    assert inventory.role == "Administrator" and engineering.role == "Operator"
    assert inventory.values is engineering.values
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        operations.bom_editor.policy.read(OPERATOR)
    assert operations.inventory.policy.read(ADMIN).values is inventory.values


def test_session_info_has_authorized_badges_and_check_without_other_parts_overrides(operations, signing_key):  # noqa: F811
    query = {"search": "COMP", "limit": 1}

    def read(body):
        status, page = call(operations, signing_key, "/inventory/query", body, sid=OPERATOR.sid)
        assert status == 200
        return page

    original = read(query)
    full = call(operations, signing_key, "/policy", sid=OPERATOR.sid)[1]
    page = read(query | {"include_session_info": True})
    assert "type_registry" not in original and "source_check" not in original
    registry = page.pop("type_registry")
    assert set(registry) == {"part_types", "quote_destinations", "bom_destinations"}
    assert registry["part_types"] == full["values"]["part_types"]
    assert registry["quote_destinations"] == full["quote_destinations"]
    assert registry["bom_destinations"] == full["bom_destinations"]
    assert page.pop("source_check")["outcome"] == "unverified"
    assert page == original
    assert full["policy_revision"] == page["policy_revision"]
    assert full["values"]["overrides"]


@pytest.mark.parametrize(("count", "description"), [(257, None), (6, "D" * 16384)], ids=["many-types", "large-types"])
def test_oversized_badges_fall_back_to_settings_without_hiding_inventory(
    operations,
    signing_key,  # noqa: F811
    monkeypatch,
    count,
    description,
):
    values = baseline()
    parts = values.part_types
    copy = values.model_copy(
        update={
            "part_types": parts
            + tuple(
                parts[1].model_copy(update={"name": f"Extra {i}", "description": description, "sort_order": i})
                for i in range(len(parts), count)
            )
        }
    )
    monkeypatch.setattr(operations.inventory.policy, "_read_values", lambda *_: copy)
    status, page = call(
        operations,
        signing_key,
        "/inventory/query",
        {"search": "COMP", "limit": 1, "include_session_info": True},
        sid=OPERATOR.sid,
    )
    assert status == 200
    assert "type_registry" not in page and "source_check" in page
    assert page["result"]["items"][0]["partno"] == "COMP"
    full = call(operations, signing_key, "/policy", sid=OPERATOR.sid)[1]
    assert len(full["values"]["part_types"]) == count


def test_operator_source_check_preserves_inventory_capture(operations, signing_key, tmp_path):  # noqa: F811
    query = {"search": "COMP", "limit": 1}
    _, original = call(operations, signing_key, "/inventory/query", query, sid=OPERATOR.sid)
    assert "source_check" not in original
    path = tmp_path / "source-check-status.json"
    operations.source_check_file = path
    checked = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    path.write_text(
        json.dumps(
            {
                "schema": "companion-source-check-status-1",
                "instanceId": original["context"]["instance_id"],
                "sourceInstanceId": INSTANCE,
                "lastSuccess": {
                    "generationId": original["generation_id"],
                    "cursor": original["cursor"],
                    "checkedAtUtc": checked,
                    "outcome": "unchanged",
                },
                "failedAtUtc": None,
            }
        )
    )
    requested = query | {"include_source_check": True}
    status, answer = call(operations, signing_key, "/inventory/query", requested, sid=OPERATOR.sid)
    assert status == 200
    assert answer.pop("source_check") == {
        "outcome": "unchanged",
        "checked_at": checked,
        "last_success_at": checked,
        "overdue": False,
    }
    assert answer == original
    with pytest.raises(Forbidden):
        call(operations, signing_key, "/inventory/query", requested, sid="S-1-5-21-77-88-99-1701")


def test_all_read_routes_validate_real_canonical_results(operations, signing_key):  # noqa: F811
    status, query = call(operations, signing_key, "/inventory/query", {"search": "COMP"}, sid=OPERATOR.sid)
    assert status == 200 and query["context"] == context(operations, sid=OPERATOR.sid)
    assert query["role"] == "Operator"
    assert query["contract"] == CONTRACT and query["policy_revision"] == "1" and query["cursor"] == "1"
    assert query["result"]["items"][0]["to_make"] == 7
    assert "purchase_sizing" not in query["result"]["items"][0]
    assert "planning_eligible_on_hand" not in query["result"]["items"][0]
    assert "order_demand" not in query["result"]["items"][0]
    assert "shelf_demand" not in query["result"]["items"][0]
    _, purchasing = call(
        operations,
        signing_key,
        "/inventory/query",
        {"include_purchase_sizing": True, "include_demand_breakdown": True, "type_filter": "CNC Plasma"},
        sid=OPERATOR.sid,
    )
    assert purchasing["generation_id"] == query["generation_id"] and purchasing["policy_revision"] == "1"
    item = purchasing["result"]["items"][0]
    assert (item["order_demand"], item["shelf_demand"]) == (10, 0)
    assert (
        item["partno"],
        item["system_demand"],
        item["planning_eligible_on_hand"],
        item["open_purchase_supply"],
        item["to_make"],
    ) == ("COMP", 10, -2, 5, 7)
    assert item["purchase_sizing"]["status"] == "make_in_house" and item["purchase_sizing"]["purchase_quantity"] is None
    assert query["freshness"]["offline"] is False
    _, detail = call(operations, signing_key, "/inventory/detail", {"part_number": "COMP"})
    assert detail["generation_id"] == query["generation_id"]
    assert detail["role"] == "Administrator"
    assert detail["result"]["net_needed"] == 7 and detail["result"]["inventory_deficit"] == 2
    purchase = next(row for row in detail["result"]["evidence"]["supply"] if row["kind"] == "purchase_line")
    assert purchase["timing_warnings"][0]["reason_codes"] == ["purchase_delivery_date_missing"]
    _, filters = call(operations, signing_key, "/inventory/filters", {"column": "parttype"})
    assert "CNC Plasma" in filters["result"]["items"]
    assert filters["role"] == "Administrator"
    _, usage = call(operations, signing_key, "/inventory/where-used", {"part_number": "COMP"})
    assert usage["result"]["items"] == [{"part_number": "UTLN-TEST", "description": ""}]
    assert usage["role"] == "Administrator"
    _, policy = call(operations, signing_key, "/policy")
    assert policy["values"]["overrides"][0]["ticket_type"] == "CNC Plasma"
    assert policy["role"] == "Administrator"
    _, events = call(operations, signing_key, "/events", cursor="0")
    assert events["events"][0]["kind"] == "source_published" and events["next_cursor"] == "1"
    assert not events["resync"]


def test_role_metadata_is_current_even_when_inventory_selection_is_cached(operations, signing_key, policies):  # noqa: F811
    _, first = call(operations, signing_key, "/inventory/query", {"search": "COMP"})
    policies[3].execute("UPDATE companion_service.principals SET role='Operator' WHERE sid=%s", (ADMIN.sid,))
    _, current = call(operations, signing_key, "/inventory/query", {"search": "COMP"})
    assert first["role"] == "Administrator" and current["role"] == "Operator"
    assert first["result"] == current["result"]
    assert first["generation_id"] == current["generation_id"] and first["policy_revision"] == current["policy_revision"]
    _, policy = call(operations, signing_key, "/policy")
    assert policy["role"] == "Operator"
    policies[3].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
    with pytest.raises(Forbidden):
        call(operations, signing_key, "/policy")


def test_named_edits_replay_and_refresh_are_coherent(operations, signing_key, policies):  # noqa: F811
    key = str(uuid4())
    body = {
        "expected_context": context(operations),
        "expected_revision": "1",
        "parts": [{"part_number": "comp", "ticket_type": "FAB"}],
    }
    changed = call(operations, signing_key, "/policy/classifications", body, command_id=key)
    assert changed[0] == 200 and changed[1]["policy_revision"] == "2"
    lead = {"expected_context": context(operations), "expected_revision": "2", "part_number": "COMP", "days": 2.5}
    assert call(operations, signing_key, "/policy/part-lead", lead, command_id=str(uuid4()))[0] == 200
    default = {"expected_context": context(operations), "expected_revision": "3", "name": "FAB", "days": 6}
    assert call(operations, signing_key, "/policy/type-default", default, command_id=str(uuid4()))[0] == 200
    assert call(operations, signing_key, "/policy/classifications", body, command_id=key) == changed
    stale = call(operations, signing_key, "/policy/part-lead", lead, command_id=str(uuid4()))
    assert stale[0] == 409 and stale[1]["status"] == "stale_revision"
    _, query = call(operations, signing_key, "/inventory/query", {"search": "COMP"})
    assert query["policy_revision"] == "4"
    assert (query["result"]["items"][0]["parttype"], query["result"]["items"][0]["lead_days"]) == ("FAB", 2.5)
    _, events = call(operations, signing_key, "/events", cursor="1")
    assert [row["policy_revision"] for row in events["events"]] == ["2", "3", "4"]
    assert events["cursor"] == "4" and events["next_cursor"] == "4"
    owner = policies[3]
    assert owner.execute("SELECT DISTINCT actor_sid FROM companion_service.policy_audit").fetchall() == [(ADMIN.sid,)]


@pytest.mark.parametrize(
    "body",
    [
        b'{"limit":1,"limit":2}',
        b"[]",
        b'{"role":"Administrator"}',
        b'{"limit":true}',
        b'{"column_filters":{"onhand":{"type":"numeric","min":NaN}}}',
    ],
)
def test_invalid_query_cannot_reach_inventory(operations, signing_key, body, monkeypatch):  # noqa: F811
    monkeypatch.setattr(operations.inventory, "query", lambda *args: pytest.fail("Invalid query reached owner"))
    with pytest.raises(Rejected, match="request_json"):
        call(operations, signing_key, "/inventory/query", body)


def test_command_preconditions_and_roles_do_not_mutate_policy(operations, signing_key, policies):  # noqa: F811
    owner = policies[3]
    before = counts(owner)
    body = {"expected_context": context(operations), "expected_revision": "1", "name": "FAB", "days": 10}
    body["expected_context"]["instance_id"] = str(uuid4())
    with pytest.raises(ContextChanged):
        call(operations, signing_key, "/policy/type-default", body, command_id=str(uuid4()))
    body["expected_context"] = context(operations, sid=OPERATOR.sid)
    with pytest.raises(Forbidden):
        call(operations, signing_key, "/policy/type-default", body, command_id=str(uuid4()), sid=OPERATOR.sid)
    assert counts(owner) == before


def test_unrepresentable_response_is_rejected_before_delivery(operations, signing_key, monkeypatch):  # noqa: F811
    original = operations.inventory.query

    def bad_output(*args):
        value = original(*args)
        value["result"]["items"][0]["to_make"] = float("inf")
        return value

    monkeypatch.setattr(operations.inventory, "query", bad_output)
    with pytest.raises(ValueError):
        call(operations, signing_key, "/inventory/query", {"search": "COMP"})


def test_published_schema_matches_runtime_and_requires_context():
    from pathlib import Path

    from book_builder.service.admission import READ_ROUTES, WRITE_ROUTES
    from book_builder.service.api import openapi

    specification = openapi()
    assert set(specification["paths"]) == READ_ROUTES | WRITE_ROUTES | {"/policy", "/events", "/events/poll"}
    schema = specification["components"]["schemas"]
    assert {"context", "contract", "generation_id", "policy_revision", "cursor", "freshness", "result"} <= set(
        schema["InventoryResponse"]["required"]
    )
    assert {"expected_context", "expected_revision", "parts"} <= set(schema["ClassifyBody"]["required"])
    assert schema["ClassifyBody"]["additionalProperties"] is False
    artifact = Path(__file__).parents[2] / "contracts/service/openapi.json"
    assert json.loads(artifact.read_text(encoding="utf-8")) == specification
