"""Signed decisions change timing of an imported commitment, never its quantity."""

import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_purchase_refresh_reconciliation import _submit_boxes
from pilot_tests.test_purchase_split_promises import acknowledge, promise, receive
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401
from tests.test_source_generation import prepare, source_files, write_table


@pytest.fixture
def publish(operations, policies, tmp_path):  # noqa: F811
    _, sources, root, _ = policies
    fixed = source_files(tmp_path / "original")

    def refresh(
        *,
        supplier="V1",
        ordered=5,
        received=0,
        unit="BOX",
        per=2,
        requirements=((10, "01/03/2090"),),
        dated="12/31/2089",
    ):
        directory = tmp_path / uuid4().hex
        directory.mkdir()
        write_table(
            directory,
            "PARTMAST",
            "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
            "AREA7QTY N(12,2); PORATIO N(12,4); UNIT C(6); POUNIT C(6)",
            [
                dict(PARTNO="UTLN-TEST", PART_ASSY="A", PORATIO=1, UNIT="EA", POUNIT="EA"),
                dict(
                    PARTNO="COMP",
                    PART_ASSY="P",
                    ONHAND=received * per,
                    ONORDER=(ordered - received) * per,
                    PORATIO=per,
                    UNIT="EA",
                    POUNIT=unit,
                ),
            ],
        )
        write_table(
            directory,
            "PURCHASE",
            "PONO C(6); ITEMNO C(4); PARTNO C(20); ACCOUNTNO C(6); ONORDER N(12,2); QTYREC N(12,2); "
            "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
            [
                dict(
                    PONO="002071",
                    ITEMNO="0001",
                    PARTNO="COMP",
                    ACCOUNTNO=supplier,
                    ONORDER=ordered,
                    QTYREC=received,
                    COMPLETE="N",
                    DLRYDATE=dated,
                    UNIT=unit,
                )
            ],
        )
        write_table(
            directory,
            "SALES",
            "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
            [
                dict(SONO=f"SO{n}", PARTNO="COMP", ORQTYREQ=units, COMPLETE="N", DATEREQ=day)
                for n, (units, day) in enumerate(requirements, 1)
            ],
        )
        files = {"BOM.DBF": fixed["BOM.DBF"]}
        files.update({entry.name: entry.read_bytes() for entry in directory.iterdir()})
        candidate = prepare(root / uuid4().hex, files, capture=uuid4().hex)
        previous = sources.current().generation.generation_id
        receipt = operations.inventory.publish_refresh(candidate, expected_generation=previous)
        path = operations.purchases.source_check_file
        observation = json.loads(path.read_text(encoding="utf-8"))
        observation["lastSuccess"].update(
            generationId=candidate.generation_id,
            cursor=str(receipt.cursor),
            checkedAtUtc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        )
        path.write_text(json.dumps(observation), encoding="utf-8")
        return candidate.generation_id

    return refresh


@pytest.fixture
def position(operations, signing_key):  # noqa: F811
    def read():
        status, page = call(operations, signing_key, "/inventory/detail", {"part_number": "COMP"}, sid=OPERATOR.sid)
        assert status == 200
        result = page["result"]
        supply = result["evidence"]["supply"]
        return page, sorted((s["available_date"], s["quantity"]) for s in supply if s["kind"] == "purchase_line")

    return read


def review(order, kind="delivery"):
    return {"order_id": order["order_id"], "review_revision": order["revision"], "review": kind}


def test_only_accepted_portions_retime_the_imported_line_and_keep_the_prior_issue(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    publish,
    position,
):
    submitted = _submit_boxes(buyer, orders)
    issued = orders("command", _at(submitted, action="approve_issue"))[1]["order"]
    assert issued["po_number"] == "002071"
    publish()
    proposed = orders("command", acknowledge(issued, promise(issued)))[1]["order"]
    before, original = position()
    assert original == [("2089-12-31", 10)]
    status, response = orders("detail", review(proposed))
    assert status == 200
    preview = response["planning_review"]
    assert preview["generation_id"] == before["generation_id"]
    assert preview["lines"][0]["risks"][0]["late_after"] == "4"
    assert position()[1] == original
    key = str(uuid4())
    command = _at(proposed, action="accept_schedule", planning_token=preview["token"])
    status, saved = orders("command", command, key=key)
    assert status == 200
    decided = saved["order"]
    assert decided["accepted_schedule"]["proposal_revision"] == proposed["revision"]
    assert decided["document"] == issued["document"] and decided["issued_revision"] == issued["issued_revision"]
    after, timed = position()
    assert timed == [("2090-01-03", 6), ("2090-01-06", 4)]
    assert after["result"]["open_purchase_supply"] == after["result"]["allocated_purchase_supply"] == 10
    assert after["result"]["on_order"] == 10
    assert after["result"]["net_needed"] == 0
    assert after["result"]["snapshot_id"] != before["result"]["snapshot_id"]
    assert int(after["policy_revision"]) == int(before["policy_revision"]) + 1
    assert orders("command", command, key=key)[1]["order"] == decided
    assert position()[0]["cursor"] == after["cursor"]
    assert len(delivery.applied) == 1
    previous = orders("detail", {"order_id": decided["order_id"], "revision": proposed["revision"]})[1]["order"]
    assert not previous.get("accepted_schedule") and previous["confirmation"] == proposed["confirmation"]
    updated = orders("command", acknowledge(decided, promise(decided, "5", "5")))[1]["order"]
    assert updated["accepted_schedule"]["proposal_revision"] == proposed["revision"]
    assert position()[1] == timed
    partial = orders("command", receive(updated, "2"))[1]["order"]
    assert partial["split_review_lines"]
    assert position()[1] == original
    publish(received=1)
    assert position()[1] == [("2089-12-31", 8)]


def test_review_binds_source_identity_generation_and_grant_and_can_be_withdrawn(
    operations,  # noqa: F811
    buyer,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    publish,
    position,
    users,  # noqa: F811
):
    submitted = _submit_boxes(buyer, orders)
    issued = orders("command", _at(submitted, action="approve_issue"))[1]["order"]
    proposed = orders("command", acknowledge(issued, promise(issued)))[1]["order"]
    _, permissions, _ = users
    assert permissions(purchasing=True, prepare_purchases=True, approve_purchases=False)[0] == 200
    publish(supplier="V2")
    assert orders("detail", review(proposed)) == (409, {"error": "planning_unmatched"})
    publish()
    preview = orders("detail", review(proposed), sid=OTHER)[1]["planning_review"]
    approve = _at(proposed, action="accept_schedule", planning_token=preview["token"])
    with pytest.raises(Forbidden):
        orders("command", approve, sid=OTHER)
    assert orders("command", approve | {"planning_token": "c" * 64}) == (409, {"error": "planning_changed"})
    publish(requirements=((10, "01/07/2090"),))
    assert orders("command", approve) == (409, {"error": "planning_changed"})
    source = operations.purchases.source_check_file
    original = source.read_bytes()
    source.write_text("{}", encoding="utf-8")
    current = orders("detail", review(proposed))[1]["planning_review"]
    assert current["source_current"] is False
    approve["planning_token"] = current["token"]
    assert orders("command", approve) == (409, {"error": "source_unverified"})
    source.write_bytes(original)
    accepted = orders("command", approve)[1]["order"]
    assert position()[1] == [("2090-01-03", 6), ("2090-01-06", 4)]
    publish(dated="01/02/2090")
    assert position()[1] == [("2090-01-02", 10)]
    restore = _at(accepted, action="withdraw_schedule", reason="Use only imported dates")
    with pytest.raises(Forbidden):
        orders("command", restore, sid=OTHER)
    status, response = orders("command", restore)
    assert status == 200
    assert not response["order"].get("accepted_schedule")
    assert response["order"]["confirmation"] == proposed["confirmation"]
    publish()
    assert position()[1] == [("2089-12-31", 10)]
    assert len(delivery.applied) == 1


def test_replay_between_preview_and_write_lock_returns_the_saved_decision(
    operations,  # noqa: F811
    buyer,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    publish,
    position,
    monkeypatch,
):
    issued = orders("command", _at(_submit_boxes(buyer, orders), action="approve_issue"))[1]["order"]
    proposed = orders("command", acknowledge(issued, promise(issued)))[1]["order"]
    publish()
    token = orders("detail", review(proposed))[1]["planning_review"]["token"]
    action = _at(proposed, action="accept_schedule", planning_token=token)
    key = str(uuid4())
    saved = []
    real = operations.purchases.projection

    def commit_while_reading(actor, query):
        result = real(actor, query)
        monkeypatch.setattr(operations.purchases, "projection", real)
        saved.append(orders("command", action, key=key))
        return result

    monkeypatch.setattr(operations.purchases, "projection", commit_while_reading)
    replay = orders("command", action, key=key)
    assert saved[0][0] == 200
    assert replay == saved[0]
    assert position()[1] == [("2090-01-03", 6), ("2090-01-06", 4)]
    assert len(delivery.applied) == 1
