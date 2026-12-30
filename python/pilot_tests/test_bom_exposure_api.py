"""Retained service reads for Engineering exposure use signed requests and disposable captures."""

import json
from datetime import UTC, datetime, timedelta

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.bom_workspace_values import WorkspaceReadResponse
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import TERMS, buyer  # noqa: F401


def test_where_used_rechecks_selected_lines_and_does_not_save_omissions(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.5, assemblies=("ROOT",))
    original = detail(engineering, "ROOT")
    target = detail(engineering, "SUB")
    status, body = engineering("analysis", dict(mode="where_used", parent_part_number="SUB", as_of="2026-12-17"))
    assert status == 200, body
    rows = body["analysis"]["parents"]
    assert len(rows) == 1 and rows[0]["quantity"] == 2.5
    request = dict(part_number="SUB", source_fingerprint=target["source_fingerprint"], as_of="2026-12-17", omit=rows)
    code, payload = workspace("supply_exposure", sid=OPERATOR.sid, **request)
    assert code == 200, payload
    view = WorkspaceReadResponse.model_validate_json(json.dumps(payload)).result
    assert view.part_number == "SUB" and view.unit == "FT"
    assert "price" not in view.model_dump_json().lower()
    assert detail(engineering, "ROOT") == original
    with pytest.raises(Rejected):
        workspace("supply_exposure", **(request | {"omit": rows * 2}))
    publish(policies, quantity=7, assemblies=("ROOT",))
    assert workspace("supply_exposure", **request) == (409, {"error": "stale_bom"})


def test_dated_material_estimate_uses_latest_saved_reply_and_masks_revoked_access(
    engineering,  # noqa: F811
    policies,  # noqa: F811
    workspace,  # noqa: F811
    buyer,  # noqa: F811
):
    publish(
        policies,
        quantity=1,
        assemblies=("UTLN-TEST",),
        stock_units={"SUB": "EA", "LEAF": "EA"},
        native_rows=[dict(BOMNO="UTLN-TEST", PARTNO="SUB", ITEMNO=1, QTY=4)],
    )
    original = detail(engineering, "UTLN-TEST")
    lines = change(original)["lines"]
    lines[0]["part_number"] = "LEAF"
    spec = {"specification": {"document": "STUD-10", "revision": "C"}}
    code, payload = buyer(
        "create",
        {
            "lines": [
                dict(
                    part_number="LEAF",
                    stock_unit="EA",
                    quantity="4",
                    description="Special bolt",
                    reviewed_for=["F1"],
                    **spec,
                )
            ],
            "suppliers": [dict(supplier_id="F1", name="Fixture supplier")],
        },
    )
    assert code == 200, payload
    request_id = payload["request"]["request_id"]
    day = datetime.now(UTC).date() + timedelta(days=1)
    quote = TERMS | dict(
        request_id=request_id,
        part_number="LEAF",
        supplier_id="F1",
        expected_revision=None,
        units_per_pack="10",
        price_basis="pack",
        valid_until=day.isoformat(),
        **spec,
    )
    assert buyer("reply", quote)[0] == 200
    assert buyer("reply", quote | dict(expected_revision="1", price="12.75"))[0] == 200
    analysis = dict(
        mode="planning",
        parent_part_number="UTLN-TEST",
        source_fingerprint=original["source_fingerprint"],
        as_of=day.isoformat(),
        lines=lines,
    )
    code, body = engineering("analysis", analysis)
    assert code == 200, body
    request = dict(analysis=analysis, expected=body["analysis"]["materials"])
    code, response = workspace("material_estimate", **request)
    assert code == 200, response
    estimate = WorkspaceReadResponse.model_validate_json(json.dumps(response)).result
    special = next(r for r in estimate.rows if r.part_number == "LEAF")
    assert special.first_need == "2026-10-20"
    [offer] = special.after.offers
    assert (offer.request_id, offer.revision, offer.total, offer.extra) == (request_id, "2", "12.75", "6")
    assert offer.estimated_date == (day + timedelta(days=3)).isoformat()

    def prices():
        status, result = workspace("material_estimate", **request)
        assert status == 200, result
        return next(row["after"] for row in result["result"]["rows"] if row["part_number"] == "LEAF")

    status, result = buyer(
        "reply-batch",
        {
            "request_id": request_id,
            "supplier_id": "F1",
            "lines": [
                dict(
                    part_number="LEAF",
                    kind="decline",
                    expected_revision="2",
                    expected_activity=None,
                    evidence="Vendor withdrew the approved bolt",
                )
            ],
        },
    )
    assert status == 200, result
    activity = result["request"]["activities"][0]["event_id"]
    withdrawn = prices()
    assert not withdrawn["offers"] and "declined" in withdrawn["reasons"][0]
    wrong = dict(spec["specification"], revision="D")
    assert (
        buyer("reply", quote | dict(expected_activity=activity, expected_revision="2", specification=wrong))[0] == 200
    )
    mismatch = prices()
    assert not mismatch["offers"] and "specification" in mismatch["reasons"][0]
    assert buyer("reply", quote | dict(expected_revision="3"))[0] == 200
    assert [candidate["revision"] for candidate in prices()["offers"]] == ["4"]
    policies[3].execute(
        "UPDATE companion_service.principals SET purchasing=false,prepare_purchases=false,"
        "approve_purchases=false,receive_purchases=false WHERE sid=%s",
        (OPERATOR.sid,),
    )
    code, masked = workspace("material_estimate", sid=OPERATOR.sid, **request)
    assert code == 200 and not masked["result"]["prices_visible"]
    assert "Fixture supplier" not in json.dumps(masked) and "12.75" not in json.dumps(masked)
    assert detail(engineering, "UTLN-TEST") == original
    assert len(buyer("detail", {"request_id": request_id}, sid=ADMIN.sid)[1]["request"]["replies"]) == 1
