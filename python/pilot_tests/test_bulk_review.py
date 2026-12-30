"""Bulk Engineering exercises through signed workspace calls and an owned service store."""

from uuid import uuid4

from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def usage(send):
    status, body = send(
        "analysis",
        dict(mode="where_used", parent_part_number="SUB", replacement_part="LEAF", as_of="2026-12-24"),
    )
    assert status == 200, body
    return body["analysis"]


def test_stage_nine_retain_two_and_hold_one_stale_occurrence(engineering, policies, workspace):  # noqa: F811
    rows = [dict(BOMNO="ROOT", PARTNO="SUB", QTY=1, ITEMNO=n, REFDESMEMO=f"Bracket {n}") for n in range(1, 12)] + [
        dict(BOMNO="UTLN-TEST", PARTNO="SUB", QTY=1, ITEMNO=1)
    ]
    publish(policies, quantity=1, native_rows=rows)
    assert engineering("save", change(detail(engineering, "UTLN-TEST")))[0] == 200
    rows[-1]["QTY"] = 3
    publish(policies, quantity=1, native_rows=rows)
    preview = usage(engineering)
    assert len(preview["parents"]) == 12
    assert preview["parents"][-1]["stale_reason"]
    candidate = change(detail(engineering, "ROOT"))
    for line in candidate["lines"][:9]:
        line.update(part_number="LEAF", quantity=0.5)
    stage = dict(
        kind="replacement",
        effective_date="2026-12-24",
        reason="Revised bracket",
        parents=[candidate],
        replacement_review=dict(from_part="SUB", to_part="LEAF", comparison=preview["comparison"]),
    )
    assert workspace("stage", write=True, **stage) == (409, {"error": "bom_disposition_required"})
    stage["replacement_review"]["skip_reason"] = "Retain for service"
    key = str(uuid4())
    saved = workspace("stage", write=True, key=key, **stage)
    assert saved[0] == 200 and workspace("stage", write=True, key=key, **stage) == saved
    record = workspace("proposals")[1]["result"]["rows"][0]
    found = record["dispositions"]
    assert [row["disposition"] for row in found] == ["staged"] * 9 + ["skipped", "skipped", "stale"]
    assert found[9]["reason"] == "Retain for service" and found[11]["reason"]
    assert found[0]["quantity"] == 1 and found[0]["replacement_quantity"] == 0.5
    assert detail(engineering, "ROOT")["draft"] is None
    assert (
        workspace("apply", write=True, proposal_id=record["proposal_id"], reason="Checked", accept_warnings=True)[0]
        == 200
    )
    assert [line["part_number"] for line in detail(engineering, "ROOT")["draft"]["lines"]] == ["LEAF"] * 9 + ["SUB"] * 2
    assert detail(engineering, "UTLN-TEST")["draft"]["revision"] == 1


def test_replacement_rechecks_unselected_parents_and_rejects_unrelated_edits(engineering, policies, workspace):  # noqa: F811
    rows = [dict(BOMNO=parent, PARTNO="SUB", QTY=1, ITEMNO=1) for parent in ("ROOT", "UTLN-TEST")]
    publish(policies, quantity=1, native_rows=rows)
    candidate = change(detail(engineering, "ROOT"))
    candidate["lines"][0].update(part_number="LEAF", quantity=0.25)
    stage = dict(kind="replacement", effective_date="2026-12-24", reason="Update BOM", parents=[candidate])
    assert workspace("stage", write=True, **stage) == (409, {"error": "bom_disposition_required"})
    stage["replacement_review"] = dict(
        from_part="SUB", to_part="LEAF", comparison=usage(engineering)["comparison"], skip_reason="Keep for service"
    )
    candidate["lines"][0]["reference"] = "Unreviewed change"
    assert workspace("stage", write=True, **stage)[0] == 409
    candidate["lines"][0]["reference"] = ""
    key = workspace("stage", write=True, **stage)[1]["result"]["proposal_id"]
    rows[-1]["QTY"] = 2
    publish(policies, quantity=1, native_rows=rows)
    assert workspace("apply", write=True, proposal_id=key, reason="Checked", accept_warnings=True)[0] == 409
    assert workspace("stage", write=True, **stage)[0] == 409
    assert detail(engineering, "ROOT")["draft"] is None
