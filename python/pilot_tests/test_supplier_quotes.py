"""Exercise supplier requests and real competing offers through the authenticated service."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

REQUEST = {
    "lines": [
        {"part_number": "007", "description": "Bracket", "stock_unit": "EA", "quantity": "7"},
        {"part_number": "tube", "description": "Tube", "stock_unit": "FT", "quantity": "12.25"},
    ],
    "suppliers": [{"supplier_id": "V1", "name": "Supply"}, {"supplier_id": "manual:shop", "name": "Shop"}],
}
TERMS = {
    "price": "10.25",
    "currency": "USD",
    "price_basis": "unit",
    "units_per_pack": "1",
    "reference": "V-54",
    "lead_days": 3,
    "valid_until": "2027-01-05",
}


@pytest.fixture
def buyer(operations, signing_key):  # noqa: F811
    def send(path, body, *, sid=OPERATOR.sid, key=None):
        write = path in ("create", "create-batch", "reply", "reply-batch")
        if write:
            body = {"expected_context": context(operations, sid=sid), **body}
        return call(
            operations,
            signing_key,
            "/quotes/" + path,
            body,
            sid=sid,
            **({"command_id": key or str(uuid4())} if write else {}),
        )

    return send


def test_competing_offers_are_shared_decimal_and_durable(buyer, policies):  # noqa: F811
    key = str(uuid4())
    status, created = buyer("create", REQUEST, key=key)
    assert status == 200
    request = created["request"]
    request_id = request["request_id"]
    assert request["replies"] == [] and request["lines"][1]["part_number"] == "TUBE"
    assert buyer("create", REQUEST, key=key)[1] == created
    assert buyer("create", REQUEST | {"suppliers": [REQUEST["suppliers"][0]]}, key=key) == (
        409,
        {"error": "changed_command"},
    )
    body = {"request_id": request_id, "part_number": "007", "supplier_id": "V1", "expected_revision": None, **TERMS}
    reply_key = str(uuid4())
    reply = buyer("reply", body, key=reply_key)[1]["request"]["replies"][0]
    assert (reply["quoted_total"], reply["order_units"], reply["revision"]) == ("71.75", "7", "1")
    assert reply["valid_until"] == TERMS["valid_until"]
    assert buyer("reply", body, key=reply_key)[1]["request"]["replies"] == [reply]
    offer2 = body | {"supplier_id": "manual:shop", "price_basis": "pack", "price": "50", "units_per_pack": "6"}
    other = buyer("reply", offer2, sid=ADMIN.sid)[1]["request"]["replies"]
    assert (other[1]["quoted_total"], other[1]["order_units"]) == ("100", "2")
    offer3 = body | {"part_number": "TUBE", "price": "0.375", "reference": None, "valid_until": None}
    request_after = buyer("reply", offer3)[1]["request"]
    assert request_after["replies"][-1]["quoted_total"] == "4.59375"
    assert request_after["supplier_totals"] == [
        {"supplier_id": "V1", "currency": "USD", "quoted_lines": 2, "total_lines": 2, "quoted_total": "76.34375"},
        {"supplier_id": "manual:shop", "currency": "USD", "quoted_lines": 1, "total_lines": 2, "quoted_total": "100"},
    ]
    assert buyer("list", {"part_number": "tube"})[1]["requests"][0]["reply_count"] == 3
    assert buyer("list", {"part_number": "T"})[1]["requests"] == []
    assert (
        buyer("detail", {"request_id": request_id}, sid=ADMIN.sid)[1]["request"]["replies"]
        == (buyer("detail", {"request_id": request_id})[1]["request"]["replies"])
    )
    assert buyer("reply", body)[0] == 409
    updates = (body | {"expected_revision": "1", "price": p} for p in ("6.000005", "7.50"))
    with ThreadPoolExecutor(2) as workers:
        statuses = sorted(workers.map(lambda update: buyer("reply", update)[0], updates))
    assert statuses == [200, 409]
    assert buyer("reply", body, key=reply_key)[1]["request"]["replies"][0]["revision"] == "2"
    assert policies[3].execute("SELECT count(*) FROM companion_service.quote_replies").fetchone() == (4,)
    assert buyer("list", {})[1]["requests"][0]["reply_count"] == 3
    mixed = buyer("reply", offer3 | {"currency": "EUR", "supplier_id": "manual:shop"})[1]["request"]["supplier_totals"]
    assert [
        (entry["currency"], entry["quoted_lines"], entry["total_lines"])
        for entry in mixed
        if entry["supplier_id"] == "manual:shop"
    ] == [("EUR", 1, 2), ("USD", 1, 2)]


def test_requests_reject_invalid_replies_and_revoked_access(buyer, operations, users):  # noqa: F811
    _, save, _ = users
    assert save()[0] == 200
    key = str(uuid4())
    request_id = buyer("create", REQUEST, sid=OTHER, key=key)[1]["request"]["request_id"]
    assert save(expected=OTHER, revision="1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        buyer("create", REQUEST, sid=OTHER, key=key)
    with pytest.raises(Forbidden):
        buyer("detail", {"request_id": request_id}, sid=OTHER)
    with pytest.raises(ContextChanged):
        buyer("create", REQUEST | {"expected_context": context(operations, sid=ADMIN.sid)})
    duplicate = REQUEST["lines"][1] | {"part_number": "TuBe"}
    with pytest.raises(Rejected):
        buyer("create", REQUEST | {"lines": [duplicate, REQUEST["lines"][1]]})
    with pytest.raises(Rejected):
        buyer("create", REQUEST | {"suppliers": [REQUEST["suppliers"][0]] * 2})
    body = {"request_id": request_id, "part_number": "007", "supplier_id": "V1", "expected_revision": None, **TERMS}
    for invalid in (
        {"units_per_pack": "0"},
        {"price_basis": "unit", "units_per_pack": "5"},
        {"price": -3},
        {"price": "1e99"},
        {"lead_days": -1},
        {"currency": "$$"},
        {"part_number": "x\u0000y"},
        {"price_basis": "perthousand"},
    ):
        with pytest.raises(Rejected):
            buyer("reply", body | invalid)
    for mismatched in ({"part_number": "missing"}, {"supplier_id": "V2"}, {"request_id": "999999"}):
        assert buyer("reply", body | mismatched) == (404, {"error": "not_found"})
    assert buyer("detail", {"request_id": "999999"}) == (404, {"error": "not_found"})
    assert buyer("list", {})[1]["requests"][0]["reply_count"] == 0


def test_quote_list_finds_each_printed_rfq_number_within_the_existing_filters(buyer):
    ids = [buyer("create", REQUEST)[1]["request"]["request_id"] for _ in range(3)]
    for number in ids:
        for prefix in ("RFQ ", "rfq "):
            search = {"search": prefix + number, "limit": 1}
            assert [row["request_id"] for row in buyer("list", search)[1]["requests"]] == [number]
            assert buyer("list", search | {"before_id": number})[1]["requests"] == []
            assert buyer("list", search | {"part_number": "MISSING"})[1]["requests"] == []


def test_quote_list_cursor_and_exact_part_filter(buyer):
    ids = [buyer("create", REQUEST)[1]["request"]["request_id"] for _ in range(3)]
    page = buyer("list", {"part_number": "007", "limit": 2})[1]
    assert [row["request_id"] for row in page["requests"]] == ids[:0:-1]
    next_page = buyer("list", {"part_number": "007", "limit": 2, "before_id": page["next_before_id"]})[1]
    assert [row["request_id"] for row in next_page["requests"]] == ids[:1]
    assert next_page["next_before_id"] is None
    matching = buyer("list", {"search": "*brack* & *Supply*", "limit": 1})[1]
    assert [r["request_id"] for r in matching["requests"]] == ids[-1:]
    assert matching["next_before_id"] == ids[-1]
    assert buyer("list", {"search": "bracket & pneumatic"})[1]["requests"] == []


def test_runtime_cannot_rewrite_reply_history(operations):  # noqa: F811
    with operations.quotes.store.database.connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
        connection.execute("UPDATE companion_service.quote_replies SET terms='{}'")


@pytest.mark.parametrize(
    "route,fallback,destinations",
    [("quotes", "mrp", "quote_destinations"), ("bom-editor", "inventory", "bom_destinations")],
)
def test_previous_worker_reads_safe_routes_and_legacy_edits_follow_names(
    operations,  # noqa: F811
    signing_key,  # noqa: F811
    policies,  # noqa: F811
    route,
    fallback,
    destinations,
):
    def edit(path, revision, **data):
        return call(
            operations,
            signing_key,
            "/policy/part-types/" + path,
            {"expected_context": context(operations), "expected_revision": str(revision), **data},
            command_id=str(uuid4()),
        )[1]["status"]

    def policy():
        return call(operations, signing_key, "/policy")[1]

    assert edit("create", 1, value={"name": "outside", "color": "#abcdef", "shortage_destination": route}) == "applied"
    view = policy()
    assert view[destinations] == ["OUTSIDE"]
    assert next(t for t in view["values"]["part_types"] if t["name"] == "OUTSIDE")["shortage_destination"] == fallback
    assert edit("update", 2, name="OUTSIDE", changes={"show_in_mrp": False}) == "applied"
    assert policy()[destinations] == ["OUTSIDE"]
    assert edit("update", 3, name="OUTSIDE", changes={"new_name": "external"}) == "applied"
    assert policy()[destinations] == ["EXTERNAL"]
    assert edit("update", 4, name="EXTERNAL", changes={"shortage_destination": "mrp"}) == "applied"
    assert policy()[destinations] == []
    assert edit("update", 5, name="EXTERNAL", changes={"shortage_destination": route}) == "applied"
    assert edit("delete", 6, name="EXTERNAL") == "applied"
    assert policy()[destinations] == []
    assert edit("create", 7, value={"name": "external", "color": "#abcdef"}) == "applied"
    assert policy()[destinations] == []
    # Covers every retained pre-rollback policy projection, including intermediate revisions.
    for (prefs,) in policies[3].execute("SELECT preferences FROM companion_service.part_type_workflow_versions"):
        assert all(part.get("shortage_destination") != route for part in prefs.values())


def test_batch_splits_vendor_coverage_and_retries_atomically(buyer):
    first = {"lines": [REQUEST["lines"][0]], "suppliers": REQUEST["suppliers"]}
    second = {"lines": [REQUEST["lines"][1]], "suppliers": [REQUEST["suppliers"][0]]}
    batch = {"requests": [first, second]}
    key = str(uuid4())
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: buyer("create-batch", batch, key=key), range(2)))
    assert responses[0] == responses[1]
    status, response = responses[0]
    assert status == 200
    ids = response["request_ids"]
    assert len(set(ids)) == 2
    for group, request_id in zip(batch["requests"], ids, strict=True):
        detail = buyer("detail", {"request_id": request_id})[1]["request"]
        assert detail["suppliers"] == group["suppliers"]
        assert [line["part_number"] for line in detail["lines"]] == [
            line["part_number"].upper() for line in group["lines"]
        ]
    assert buyer("create-batch", {"requests": [second, first]}, key=key)[0] == 409
    with pytest.raises(Rejected):
        buyer("create-batch", {"requests": [first, first]})
    assert {row["request_id"] for row in buyer("list", {})[1]["requests"]} == set(ids)


def test_batch_rolls_back_first_request_when_second_insert_fails(buyer, policies):  # noqa: F811
    owner = policies[3]
    owner.execute("""
        CREATE FUNCTION companion_service.reject_fixture_line() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.lines @> '[{"part_number":"TUBE"}]'::jsonb THEN RAISE EXCEPTION 'fixture failure'; END IF;
          RETURN NEW; END; $$;
        CREATE TRIGGER reject_fixture BEFORE INSERT ON companion_service.quote_requests
            FOR EACH ROW EXECUTE FUNCTION companion_service.reject_fixture_line()
    """)
    batch = {"requests": [{"suppliers": REQUEST["suppliers"], "lines": [line]} for line in REQUEST["lines"]]}
    key = str(uuid4())
    with pytest.raises(psycopg.errors.RaiseException, match="fixture failure"):
        buyer("create-batch", batch, key=key)
    assert owner.execute("SELECT count(*) FROM companion_service.quote_requests").fetchone() == (0,)
    assert owner.execute("SELECT count(*) FROM companion_service.quote_commands").fetchone() == (0,)
    owner.execute("DROP TRIGGER reject_fixture ON companion_service.quote_requests")
    assert buyer("create-batch", batch, key=key)[0] == 200


def test_supplier_batch_saves_all_or_nothing_and_charges_each_shipment_once(buyer, users):  # noqa: F811
    _, save, _ = users
    request = buyer("create", REQUEST)[1]["request"]
    request_id = request["request_id"]
    body = {
        "request_id": request_id,
        "supplier_id": "V1",
        "lines": [
            TERMS
            | {
                "part_number": "007",
                "expected_revision": None,
                "price_basis": "pack",
                "price": "30",
                "units_per_pack": "10",
                "minimum_units": "1",
                "freight": "8.00",
                "lot_charge": "0",
                "payment_terms": "Net 30",
                "discount_percent": "10",
                "tax_percent": "5",
            },
            TERMS
            | {
                "part_number": "TUBE",
                "expected_revision": None,
                "price": "2",
                "freight": "8.00",
                "lot_charge": "0",
                "payment_terms": "Net 30",
                "discount_percent": "0",
                "tax_percent": "0",
            },
        ],
    }
    assert save(purchasing=False)[0] == 200
    with pytest.raises(Forbidden):
        buyer("reply-batch", body, sid=OTHER)
    key = str(uuid4())
    status, answer = buyer("reply-batch", body, key=key)
    assert status == 200
    assert buyer("reply-batch", body, key=key)[1] == answer
    request = answer["request"]
    first, second = request["replies"]
    assert first["revision"] == second["revision"] == "1"
    assert first["order_units"] == "1" and Decimal(first["quoted_total"]) == Decimal(27)
    charges = request["supplier_totals"][0]
    assert charges["freight"] == "8.00" and Decimal(charges["quoted_total"]) == Decimal("51.50")
    assert Decimal(charges["tax"]) == Decimal("1.35")
    assert Decimal(charges["delivered_total"]) == Decimal("60.85")
    late = body | {"lines": [body["lines"][0] | {"price": "33", "expected_revision": "1"}, body["lines"][1]]}
    assert buyer("reply-batch", late) == (409, {"error": "stale_quote"})
    assert buyer("detail", {"request_id": request_id})[1]["request"] == request
    with pytest.raises(Rejected):
        buyer("reply-batch", body | {"lines": [body["lines"][0]] * 2})
    with pytest.raises(Rejected):
        buyer("reply-batch", body | {"lines": [body["lines"][0] | {"discount_percent": "100.1"}]})
    assert (
        buyer(
            "reply",
            TERMS
            | {
                "supplier_id": "manual:shop",
                "request_id": request_id,
                "expected_revision": None,
                "part_number": "007",
                "minimum_units": "10",
                "freight": "0",
                "tax_percent": "0",
                "discount_percent": "0",
            },
        )[0]
        == 200
    )
    revised = buyer("detail", {"request_id": request_id})[1]["request"]
    price = next(row for row in revised["replies"] if row["supplier_id"] == "manual:shop")
    assert price["order_units"] == "10"
    partial = revised["supplier_totals"][1]
    assert partial.get("delivered_total") is None
