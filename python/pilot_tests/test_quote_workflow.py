"""Signed, synthetic requests through the shared quote and purchase journals."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_orders import orders  # noqa: F401
from pilot_tests.test_quote_competition import draft
from pilot_tests.test_service_policy import (
    ADMIN,
    policies,  # noqa: F401
)
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401

SPEC = {"document": "BR-007", "revision": "C"}
FOLLOW_UP = {"response_due": "2031-05-02", "owner": "Buyer desk"}
LINE = REQUEST["lines"][0] | {
    "quantity": "12",
    "needs": [{"need_by": "2031-05-08", "quantity": "4"}, {"need_by": "2031-05-18", "quantity": "8"}],
    "specification": SPEC,
    "reviewed_for": ["V1"],
}
RFQ = {"lines": [LINE], "suppliers": REQUEST["suppliers"][:1], "follow_up": FOLLOW_UP}


def price(number, **updates):
    return (
        TERMS
        | {
            "request_id": number,
            "part_number": "007",
            "supplier_id": "V1",
            "expected_revision": None,
            "price": "12",
            "valid_until": "2090-06-30",
            "specification": SPEC,
            "arrival_date": "2031-05-12",
        }
        | updates
    )


def test_reviewed_request_keeps_its_deadline_build_needs_and_specification(buyer, orders):  # noqa: F811
    created = buyer("create", RFQ)[1]["request"]
    number = created["request_id"]
    assert created["follow_up"] == FOLLOW_UP
    assert created["lines"] == [LINE]
    assert buyer("list", {})[1]["requests"][0]["follow_up"] == FOLLOW_UP
    for line in (
        LINE | {"reviewed_for": ["V2"]},
        LINE | {"reviewed_for": []},
        LINE | {"needs": [{"need_by": "2031-05-01", "quantity": "13"}]},
    ):
        with pytest.raises(Rejected):
            buyer("create", RFQ | {"lines": [line]})

    wrong = price(number, specification=SPEC | {"revision": "B"})
    saved = buyer("reply", wrong)[1]["request"]
    assert saved["replies"][0]["award_block"] == "specification"
    assert saved["supplier_totals"] == []
    assert orders("save", draft(number, "V1")) == (409, {"error": "stale_quote"})
    current = buyer("reply", price(number, expected_revision="1"))[1]["request"]
    assert current["replies"][0]["arrival_date"] == "2031-05-12"
    assert current["supplier_totals"][0]["quoted_total"] == "144"
    selected = draft(number, "V1")
    selected["lines"][0]["reply_revision"] = "2"
    order = orders("save", selected)[1]["order"]["document"]
    assert order["lines"][0]["offer"]["specification"] == SPEC
    assert buyer("detail", {"request_id": number})[1]["request"]["lines"] == [LINE]


def activity(number, kind, **updates):
    return {
        "request_id": number,
        "supplier_id": "V1",
        "lines": [
            {
                "part_number": "007",
                "expected_revision": None,
                "expected_activity": None,
                "kind": kind,
                "evidence": "Confirmed by supplier",
            }
            | updates
        ],
    }


def history(send, number):
    query = {"request_id": number, "history": {"part_number": "007", "supplier_id": "V1"}}
    return send("detail", query)[1]["request"]["history"]["entries"]


def test_declines_require_evidence_and_silence_stays_open(buyer):  # noqa: F811
    three = REQUEST | {
        "follow_up": FOLLOW_UP,
        "suppliers": [*REQUEST["suppliers"], {"supplier_id": "V2", "name": "Second Supply"}],
    }
    number = buyer("create", three)[1]["request"]["request_id"]

    def summary():
        return buyer("list", {})[1]["requests"][0]

    assert summary()["follow_up_count"] == 3
    with pytest.raises(Rejected):
        buyer("reply-batch", activity(number, "decline", evidence="  "))
    refusal = activity(number, "decline")
    refusal["lines"].append(refusal["lines"][0] | {"part_number": "TUBE"})
    key = str(uuid4())
    saved = buyer("reply-batch", refusal, key=key)[1]["request"]
    assert buyer("reply-batch", refusal, key=key)[1]["request"] == saved
    assert [entry["kind"] for entry in saved["activities"]] == ["decline", "decline"]
    assert saved["replies"] == [] and saved["supplier_totals"] == []
    assert buyer("reply", price(number, supplier_id="V2"))[0] == 200
    assert summary()["follow_up_count"] == 2 and summary()["reply_count"] == 1
    assert buyer("reply", price(number)) == (409, {"error": "stale_quote"})
    event = saved["activities"][0]["event_id"]
    assert buyer("reply", price(number, expected_activity=event))[0] == 200
    assert [item["kind"] for item in history(buyer, number)] == ["reply", "decline"]


def test_counter_never_changes_an_award_and_withdrawn_price_cannot_be_used(buyer, orders):  # noqa: F811
    number = buyer("create", RFQ)[1]["request"]["request_id"]
    proposal = activity(number, "counter", counter_price="11", expected_revision="1", evidence="Asked for volume rate")
    assert buyer("reply-batch", proposal)[0] == 409
    confirmed = buyer("reply", price(number))[1]["request"]["replies"]
    assert buyer("reply", price(number, price="12.00", expected_revision="1"))[1]["request"]["replies"] == confirmed
    result = buyer("reply-batch", proposal, sid=ADMIN.sid)[1]["request"]
    assert result["replies"] == confirmed
    assert result["activities"][0]["counter_price"] == "11"
    event = result["activities"][0]["event_id"]
    again = activity(number, "counter", counter_price="11.0", expected_revision="1", expected_activity=event)
    assert buyer("reply-batch", again)[1]["request"]["activities"] == result["activities"]
    unchanged = price(number, price="12.00", expected_revision="1", expected_activity=event)
    assert buyer("reply", unchanged)[1]["request"] == result
    log = history(buyer, number)
    assert [entry["kind"] for entry in log] == ["counter", "reply"]
    assert log[0]["recorded_by"] != log[1]["recorded_by"] and log[1]["terms"]["price"] == "12"
    assert orders("save", draft(number, "V1"))[1]["order"]["document"]["lines"][0]["offer"]["price"] == "12"
    assert buyer("reply", price(number, price="11", expected_revision="1"))[0] == 409
    refusal = activity(number, "decline", expected_revision="1", expected_activity=event)
    withdrawn = buyer("reply-batch", refusal)[1]["request"]
    assert withdrawn["replies"] == [] and withdrawn["supplier_totals"] == []
    assert buyer("list", {})[1]["requests"][0]["reply_count"] == 0
    assert orders("save", draft(number, "V1")) == (409, {"error": "stale_quote"})
    accepted = price(
        number, price="11", expected_revision="1", expected_activity=withdrawn["activities"][0]["event_id"]
    )
    replacement = buyer("reply", accepted)[1]["request"]
    assert replacement["replies"][0]["revision"] == "2" and "activities" not in replacement
    assert [entry["kind"] for entry in history(buyer, number)] == ["reply", "decline", "counter", "reply"]
