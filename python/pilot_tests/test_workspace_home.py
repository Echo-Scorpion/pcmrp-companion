"""Authenticated desktop search and queue counts, using the purchasing owners' own states."""

import pytest

from book_builder.bridge_assertions import Rejected
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def test_workspace_uses_exact_ids_and_never_returns_restricted_queues_or_counts(users, orders, selection):  # noqa: F811
    send, save, _ = users
    draft = orders("save", selection)[1]["order"]
    purchase_id = draft["order_id"]
    quote_id = selection["lines"][0]["request_id"]
    assert purchase_id == quote_id
    orders("command", _at(draft, action="submit"))

    def look(identifier="", sid=OPERATOR.sid):
        code, value = send("/workspace/lookup", sid, body={"identifier": identifier})
        assert code == 200
        assert value["context"]["actor_sid"] == sid
        return value

    items = look(purchase_id)["matches"]
    assert {row["kind"] for row in items} == {"purchase", "quote"}
    assert {row["id"] for row in items} == {purchase_id}
    assert look("RFQ " + quote_id)["matches"] == [row for row in items if row["kind"] == "quote"]
    assert look("PO " + purchase_id)["matches"] == [row for row in items if row["kind"] == "purchase"]
    assert not look(purchase_id + "00001")["matches"]
    assert not look("99999999999999999999999")["matches"]
    assert not look("%")["matches"]
    assert {item["queue"]: item["count"] for item in look()["attention"]}["approval"] == 1
    assert look(purchase_id)["attention"] == []

    save(purchasing=True, approve_purchases=False, receive_purchases=False, release_boms=False)
    assert look(purchase_id, OTHER)["matches"]
    assert look("", OTHER)["attention"] == []
    assert save(expected=OTHER, revision="1", purchasing=False)[0] == 200
    assert look(purchase_id, OTHER)["matches"] == []
    assert look("", OTHER)["attention"] == []
    with pytest.raises(Rejected):
        look("x" * 257)
