"""Bounded read properties using the service code and synthetic rows, without a service or database."""

import json
from itertools import product
from uuid import UUID

import pytest

from book_builder.agent_protocol import AgentCall, AgentReply
from book_builder.service import agent_access
from book_builder.service.agent_access_records import read_records
from book_builder.service.store import Forbidden, StoreConflict
from pilot_tests.test_agent_authorization import ScriptedStore
from pilot_tests.test_service_policy import OPERATOR

DAY = "2026-10-08"
GENERATION = "a" * 64
STAMP = {"generation_id": GENERATION, "policy_revision": "2"}
KEY = str(UUID(int=11))
SEARCH = {"tool": "find_inventory", "query": "AX"}
DETAIL = {"tool": "part_details", "part_number": "ax-0"}
DEMAND = {"tool": "explain_demand", "part_number": "ax-0"}
WORK = {"tool": "work_order_components", "part_number": "ax-0"}


class Catalog:
    """Only inject the results of the worker calls. Use stable distinct quantities to catch row swaps."""

    def __init__(self, parts, labels, on_read=lambda: None):
        self.parts = parts
        self.labels = labels
        self.on_read = on_read
        self.stamp = STAMP
        self.unit_requests = []
        self.calls = 0

    def page(self, actor, **result):
        assert actor == OPERATOR
        self.calls += 1
        self.on_read()
        return {
            **STAMP,
            "freshness": {"is_stale": True, "offline": False, "last_load": None},
            "result": result,
        }

    def query(self, actor, query):
        assert not query.require_purchasing and not query.include_purchase_sizing
        rows = [
            {
                "partno": key,
                "descript": "Synthetic",
                "parttype": "Stock",
                "onhand": n - 2.5,
                "avail": n - 4.25,
                "lead_days": 1,
                "lead_source": "override",
                "pounit": "PRIVATE",
            }
            for n, key in enumerate(self.parts)
        ]
        return self.page(actor, items=rows[: query.limit], total=len(rows), planning={"as_of_date": DAY})

    def detail(self, actor, query):
        return self.page(
            actor,
            as_of_date=DAY,
            system_demand=3,
            on_hand=-2.5,
            allocated_supply=2,
            inventory_deficit=0,
            net_needed=1,
            evidence={
                "demands": [
                    {
                        "part_number": query.part_number,
                        "demand_id": f"demand:{n}",
                        "quantity": n + 0.75,
                        "note": "PRIVATE",
                    }
                    for n in range(len(self.parts))
                ]
            },
        )

    def work_order_components(self, actor, query):
        rows = [
            {"part_number": key, "description": "Item", "qty_per": n + 0.25, "on_hand": n - 2.5, "owner": "PRIVATE"}
            for n, key in enumerate(self.parts)
        ]
        return self.page(actor, part_number=query.part_number, rows=rows, total=len(rows), business_date=DAY)

    def stock_units(self, actor, query):
        assert actor == OPERATOR
        self.unit_requests.append(query.part_numbers)
        # The worker returns a mapping, not an order guaranteed to match the request.
        return {**self.stamp, "result": dict(reversed(list(self.labels.items())))}


def _answer(catalog, query):
    call = AgentCall.model_validate({"request_id": KEY, "query": query})
    answer = read_records(catalog, OPERATOR, call.query)
    wire = AgentReply(request_id=KEY, answer=answer, error=None).model_dump_json()
    assert "PRIVATE" not in wire
    reply = AgentReply.model_validate_json(wire)
    assert reply.matches(call)
    assert reply.answer.source.generation_id == GENERATION and reply.answer.source.is_stale
    return json.loads(wire)["answer"]["records"]


def test_inventory_units_and_row_identity_survive_reordering_repeats_and_the_page_boundary():
    units = [
        ("FT", "FT"),
        (" kg ", "kg"),
        ("m²", "m²"),
        (None, None),
        ("", None),
        ("  ", None),
        ("a" * 32, "a" * 32),
        ("b" * 33, None),
        ("X\u202eY", None),
        ("A\nB", None),
    ]
    for offset, count in product(range(len(units)), (0, 1, 2, 9, 10, 11, 22)):
        parts = [f"AX-{n + 1}" for n in range(count)]
        keys = ["AX-0", *parts]
        assignments = {key: units[(offset + n) % len(units)] for n, key in enumerate(keys)}
        raw = {key: value for key, (value, _) in assignments.items() if value is not None}
        expected = {key: label for key, (_, label) in assignments.items()}
        catalog = Catalog(parts, raw)
        found = _answer(catalog, SEARCH)
        assert catalog.unit_requests == ([tuple(parts[:10])] if count else [])
        assert [(row["part_number"], row["stock_unit"], row["on_hand"]) for row in found["items"]] == [
            (key, expected[key], n - 2.5) for n, key in enumerate(parts[:10])
        ]
        part = _answer(Catalog(["AX-0"], raw), DETAIL)
        assert (part["part_number"], part["stock_unit"], part["on_hand"], part["available"]) == (
            "AX-0",
            expected["AX-0"],
            -2.5,
            -4.25,
        )
        demand = _answer(Catalog(parts, raw), DEMAND)
        assert demand["stock_unit"] == expected["AX-0"]
        assert [(row["demand_id"], row["stock_unit"], row["quantity"]) for row in demand["demands"]] == [
            (f"demand:{n}", expected["AX-0"], n + 0.75) for n in range(min(count, 10))
        ]
        components = list(reversed(parts))
        if count > 1 and offset % 2:
            components[1] = components[0]
        assembly = Catalog(components, raw)
        work = _answer(assembly, WORK)
        assert work["assembly_stock_unit"] == expected["AX-0"]
        assert assembly.unit_requests == [tuple(dict.fromkeys(["AX-0", *components[:10]]))]
        assert [
            (r["line"], r["part_number"], r["stock_unit"], r["quantity_per"], r["on_hand"]) for r in work["components"]
        ] == [(n + 1, key, expected[key], n + 0.25, n - 2.5) for n, key in enumerate(components[:10])]
        for result in (work, demand, found):
            assert (result["total"], result["truncated"]) == (count, count > 10)


def test_inventory_label_lookup_cannot_mix_generation_or_policy_on_any_read():
    for query, generation, policy in product((SEARCH, DETAIL, DEMAND, WORK), (GENERATION, "b" * 64), ("2", "3")):
        catalog = Catalog(["AX-0"], {"AX-0": "FT"})
        catalog.stamp = {"generation_id": generation, "policy_revision": policy}
        if (generation, policy) == (GENERATION, "2"):
            _answer(catalog, query)
        else:
            with pytest.raises(StoreConflict, match="selection changed"):
                _answer(catalog, query)


def test_agent_reservation_and_release_state_machine_at_each_read_limit(monkeypatch):
    monkeypatch.setattr(agent_access, "planning_as_of_date", lambda: DAY)
    for recent, total, repeated in product((0, 9, 10, 11), (0, 29, 30, 31), (False, True)):
        # Minute counts are per employee, the total is per connection.
        gate = ScriptedStore(GENERATION)
        gate.usage.update(recent=recent, total=total, repeated=repeated)
        catalog = Catalog(["AX-0"], {"AX-0": "kg"})
        status, body = gate.read(catalog, request_id=KEY, query=SEARCH)
        if repeated:
            assert (status, body) == (409, {"error": "agent_replay"})
            expected = ["replayed"]
        elif recent >= 10 or total >= 30:
            assert (status, body) == (503, {"error": "capacity"})
            expected = ["limited"]
        else:
            assert status == 200 and body["request_id"] == KEY
            expected = ["started", "released"]
        assert [row[6] for row in gate.audit] == expected
        assert catalog.calls == int(status == 200) and gate.locks == len(expected)
        assert all(str(row[4]) == KEY and row[5] == SEARCH["tool"] for row in gate.audit)
        assert [row[7] for row in gate.audit] == [GENERATION if event == "released" else None for event in expected]


def test_agent_authority_is_intersected_at_reservation_and_again_before_release(monkeypatch):
    changes = (
        ("principal", "enabled", False),
        ("system", "mode", "off"),
        ("system", "members", []),
        ("grant", "action", "revoke"),
        ("grant", "live", False),
        ("grant", "session_tag", "another-signin"),
        ("grant", "scopes", ["part_details"]),
        ("versions", "access_revision", 2),
        ("versions", "system_revision", 2),
    )
    for change, phase, stale, expired in product(changes + (None,), ("before", "during"), (False, True), (False, True)):
        gate = ScriptedStore(GENERATION)
        now = [0]
        monkeypatch.setattr(agent_access, "monotonic", lambda now=now: now[0])
        monkeypatch.setattr(agent_access, "planning_as_of_date", lambda: DAY)

        def mutate(change=change, gate=gate):
            if change:
                row, field, value = change
                getattr(gate, row)[field] = value

        def during(gate=gate, phase=phase, stale=stale, expired=expired, now=now, mutate=mutate):
            assert not gate.locked and [row[6] for row in gate.audit] == ["started"]
            if phase == "during":
                mutate()
            if stale:
                gate.selection["policy_revision"] = 3
            now[0] = 6 if expired else 5.999

        if phase == "before":
            mutate()
        catalog = Catalog(["AX-0"], {"AX-0": "FT"}, during)
        if change:
            with pytest.raises(Forbidden):
                gate.read(catalog, request_id=KEY, query=SEARCH)
            final = "denied"
        else:
            status, body = gate.read(catalog, request_id=KEY, query=SEARCH)
            if stale:
                assert (status, body) == (409, {"error": "agent_changed"})
                final = "changed"
            elif expired:
                assert (status, body) == (503, {"error": "unavailable"})
                final = "unavailable"
            else:
                assert status == 200 and body["answer"]["records"]["items"][0]["stock_unit"] == "FT"
                final = "released"
        blocked_at_entry = change is not None and phase == "before"
        assert catalog.calls == int(not blocked_at_entry)
        assert [row[6] for row in gate.audit] == ([] if blocked_at_entry else ["started"]) + [final]
        assert gate.audit[-1][7] == (GENERATION if final == "released" else None)
