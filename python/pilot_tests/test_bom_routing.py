"""Exercise native twenty-slot routing comments through a signed request and retained capture."""

import pytest

from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_old_capture_edit_merge_and_fresh_native_readback(engineering, workspace, policies):  # noqa: F811
    publish(policies, quantity=2.75)
    old = detail(engineering, "ROOT")
    assert old["source_routing"] == {"state": "unavailable", "fingerprint": None, "records": []}
    assert engineering("save", change(old, header_comment="Companion note"))[0] == 200

    record = {"BOMNO": "ROOT", "COMMENT1": "  Cut", "COMMENT3": "Install flange", "COMMENT20": "Check fit"}

    def official(rows):
        publish(policies, quantity=2.75, captured_now=True, routing=rows)
        return detail(engineering, "ROOT")

    doc = official([record])
    native = doc["source_routing"]
    assert doc["source_fingerprint"] == old["source_fingerprint"]
    assert native["state"] == "available" and native["records"][0][0:3] == ["  Cut", "", "Install flange"]
    assert doc["draft"]["header_comment"] == "Companion note" and doc["draft"]["routing_edit"] is None
    target = list(native["records"][0])
    target[2] = "Install new flange"
    target[19] = ""
    proposal = {"expected_fingerprint": native["fingerprint"], "slots": target}
    saved = engineering("save", change(doc, routing_edit=proposal))[1]["bom"]
    assert saved["draft"]["routing_edit"] == proposal
    # A legacy workstation omitting native routing inherits the saved intent.
    saved = engineering("save", change(saved))[1]["bom"]
    assert saved["draft"]["routing_edit"] == proposal
    q = {"parent_part_number": "ROOT", "source_revision": "R1"}
    compare = workspace("compare", **q, before_revision=1, after_revision=3)[1]["result"]
    assert compare["before_routing"] is None and compare["after_routing"] == target
    events = workspace("history", **q)[1]["result"]["rows"]
    assert [e["changed_slots"] for e in events if e["action"] == "routing_comments"] == [[3, 20]]

    concurrent = record | {"COMMENT2": "Inspection", "COMMENT3": "Changed at pc/MRP"}
    changed = official([concurrent])
    assert changed["source_routing"]["fingerprint"] != native["fingerprint"]
    assert engineering("save", change(changed, routing_edit=proposal)) == (409, {"error": "stale_bom"})
    merge = workspace(
        "merge",
        **q,
        base_revision=3,
        base_routing=target,
        header_comment="Companion note",
        lines=change(changed)["lines"],
        routing_edit=proposal,
    )[1]["result"]
    assert [(c["line_id"], c["field"]) for c in merge["conflicts"]] == [("routing", "COMMENT3")]
    merged = merge["routing_edit"]
    assert merged["slots"][1:3] == ["Inspection", "Install new flange"] and merged["slots"][19] == ""
    saved = engineering("save", change(changed, routing_edit=merged))[1]["bom"]
    review = q | dict(
        source_fingerprint=saved["source_fingerprint"],
        expected_revision=4,
        reason="Confirmed fixture routing",
        serial_scope="test",
        effective_date="2026-12-14",
    )
    assert workspace("submit", write=True, **review)[1]["result"]["status"] == "submitted"
    assert workspace("approve", write=True, **review)[1]["result"]["status"] == "approved"
    assert workspace("history", **q)[1]["result"]["active_approval"]["routing_edit"] == merged
    wrong = official([concurrent])
    result = workspace("verify", write=True, **review)[1]["result"]
    assert result["status"] == "readback_mismatch" and set(result["warnings"]) == {
        "routing.COMMENT3",
        "routing.COMMENT20",
    }
    # A newer working edit cannot change the approved revision or its comparison.
    discarded = engineering("save", change(wrong, routing_edit=None))[1]["bom"]
    assert discarded["draft"]["routing_edit"] is None
    official([concurrent | {"COMMENT3": target[2], "COMMENT20": ""}])
    assert workspace("verify", write=True, **review)[1]["result"]["status"] == "verified"


def test_ambiguous_absent_and_invalid_native_notes(engineering, policies):  # noqa: F811
    publish(
        policies,
        quantity=2.75,
        routing=[{"BOMNO": "root", "COMMENT1": "First"}, {"BOMNO": "ROOT", "COMMENT1": "Other"}],
    )
    root = detail(engineering, "ROOT")
    source = root["source_routing"]
    assert source["state"] == "ambiguous" and [v[0] for v in source["records"]] == ["First", "Other"]
    proposal = {"expected_fingerprint": source["fingerprint"], "slots": [""] * 20}
    assert engineering("save", change(root, routing_edit=proposal))[0] == 409
    assert detail(engineering, "SUB")["source_routing"]["records"] == []
    from pydantic import ValidationError

    from book_builder.service.bom_values import RoutingEdit

    for invalid in ("x" * 79, "a\nb", "😀", "\x00"):
        with pytest.raises(ValidationError):
            RoutingEdit.model_validate_json(__import__("json").dumps(proposal | {"slots": [invalid] + [""] * 19}))
