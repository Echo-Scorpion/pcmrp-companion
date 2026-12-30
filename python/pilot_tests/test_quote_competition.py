"""Separate vendor documents for one shopping list must compete for the same requirement."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401

VENDOR = {"supplier_id": "V2", "name": "Second Supply"}
BATCH = {
    "requests": [
        {"lines": REQUEST["lines"], "suppliers": REQUEST["suppliers"][:1]},
        {
            "lines": [
                REQUEST["lines"][0],
                {"part_number": "HOSE", "description": "Hose", "quantity": "4", "stock_unit": "FT"},
            ],
            "suppliers": [VENDOR],
        },
    ]
}


def reply(send, number, vendor, part="007", **terms):
    body = TERMS | {
        "valid_until": "2090-04-01",
        "request_id": number,
        "supplier_id": vendor,
        "part_number": part,
        "expected_revision": None,
    }
    assert send("reply", body | terms)[0] == 200


def draft(number, vendor, part="007"):
    return {
        "supplier_id": vendor,
        "terms": "Net 30",
        "ship_to": "Receiving",
        "delivery_date": "2089-12-31",
        "lines": [{"request_id": number, "part_number": part, "reply_revision": "1"}],
    }


@pytest.fixture
def bids(buyer, orders):  # noqa: F811
    orders.catalog["007"]["options"].append(VENDOR | {"selectable": True})
    key = str(uuid4())
    status, result = buyer("create-batch", BATCH, key=key)
    assert status == 200
    first, second = result["request_ids"]
    reply(buyer, first, "V1")
    reply(buyer, second, "V2", price="8")
    assert buyer("create-batch", BATCH, key=key) == (200, result)
    return first, second


def test_concurrent_buyers_cannot_award_one_bracket_requirement_twice(bids, orders):  # noqa: F811
    proposals = [draft(bids[0], "V1"), draft(bids[1], "V2")]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda i: orders("save", proposals[i], sid=[OPERATOR.sid, ADMIN.sid][i]), range(2)))
    assert sorted(status for status, _ in results) == [200, 409]
    loser = next(i for i, result in enumerate(results) if result[0] == 409)
    assert results[loser][1] == {"error": "quote_already_ordered"}
    saved = results[1 - loser][1]["order"]
    assert len(orders("list")[1]["orders"]) == 1
    assert orders("command", _at(saved, action="cancel", reason="Switch bid"))[0] == 200
    assert orders("save", proposals[loser])[0] == 200


def test_identical_later_shopping_list_other_parts_and_deliberate_reorder_stay_independent(bids, orders, buyer):  # noqa: F811
    first, second = bids
    original = orders("save", draft(second, "V2"))[1]["order"]
    assert orders("save", draft(first, "V1"))[0] == 409
    reply(buyer, first, "V1", "TUBE")
    assert orders("save", draft(first, "V1", "TUBE"))[0] == 200
    related = orders("list", {"request_id": second})[1]["orders"]
    assert [row["order_id"] for row in related] == [original["order_id"]]
    shared = orders("list", {"request_id": first, "part_number": "007"})[1]["orders"]
    assert [row["order_id"] for row in shared] == [original["order_id"]]
    assert orders("save", draft(second, "V2") | {"copy_of": original["order_id"]})[0] == 200
    later = buyer("create-batch", BATCH)[1]["request_ids"]
    reply(buyer, later[0], "V1")
    assert orders("save", draft(later[0], "V1"))[0] == 200
    assert len(orders("list", {"request_id": first})[1]["orders"]) == 3


def test_awards_are_shared_across_more_than_two_supplier_groups_and_survive_replays(buyer, orders):  # noqa: F811
    groups = [BATCH["requests"][0], BATCH["requests"][1]]
    groups.append({"lines": [REQUEST["lines"][0]], "suppliers": [REQUEST["suppliers"][1]]})
    _, second, third = buyer("create-batch", {"requests": groups})[1]["request_ids"]
    orders.catalog["007"]["options"].append(VENDOR | {"selectable": True})
    reply(buyer, second, "V2")
    reply(buyer, third, "manual:shop")
    key = str(uuid4())
    status, result = orders("save", draft(second, "V2"), key=key)
    assert status == 200
    assert orders("save", draft(third, "manual:shop")) == (409, {"error": "quote_already_ordered"})
    assert orders("save", draft(second, "V2"), key=key) == (200, result)


def test_only_matching_lines_from_the_same_batch_are_compared_and_latest_terms_win(bids, buyer):  # noqa: F811
    first, second = bids
    reply(buyer, second, "V2", "HOSE", price="500")
    reply(buyer, second, "V2", expected_revision="1", price="21", price_basis="pack", units_per_pack="6")
    other = buyer("create-batch", BATCH)[1]["request_ids"][1]
    reply(buyer, other, "V2", price="99")
    plain = buyer("detail", {"request_id": first})[1]["request"]
    assert "comparisons" not in plain
    assert [item["supplier_id"] for item in plain["suppliers"]] == ["V1"]
    query = {"request_id": first, "include_comparisons": True}
    compared = buyer("detail", query, sid=ADMIN.sid)[1]["request"]
    (result,) = compared.pop("comparisons")
    assert compared == plain
    assert result["request_id"] == second and result["suppliers"] == [VENDOR]
    assert result["line_count"] == 2
    assert [line["part_number"] for line in result["lines"]] == ["007"]
    (other_bid,) = result["replies"]
    assert (other_bid["revision"], other_bid["quoted_total"]) == ("2", "42")


def test_comparisons_remain_under_purchasing_access(bids, buyer, users):  # noqa: F811
    save = users[1]
    assert save(purchasing=False)[0] == 200
    with pytest.raises(Forbidden):
        buyer("detail", {"request_id": bids[0], "include_comparisons": True}, sid=OTHER)
