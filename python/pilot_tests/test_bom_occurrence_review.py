"""Instructions and authorized substitutes follow one exact parent chain in one revision."""

import json
from uuid import uuid4

import pytest

from book_builder.service.bom_workspace_values import WorkspaceReadResponse
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def selected(bom, *occurrences, draft=0, branches=()):
    return dict(
        parent_part_number=bom["parent_part_number"],
        source_revision=bom["source_revision"],
        source_fingerprint=bom["source_fingerprint"],
        revision=draft,
        occurrence_path=[line["line_id"] for line in occurrences],
        component=occurrences[-1]["part_number"],
        branch_revisions=list(branches),
    )


def review(request_view, scope, as_of="2026-12-17"):
    code, body = request_view("occurrence_review", scope=scope, as_of=as_of)
    assert code == 200, body
    return WorkspaceReadResponse.model_validate_json(json.dumps(body)).result


def test_operation_instruction_is_once_per_scope_and_never_edits_comments(policies, engineering, workspace):  # noqa: F811
    publish(
        policies,
        quantity=1,
        revision="C",
        assemblies=("ROOT", "SUB"),
        native_rows=[
            dict(BOMNO="ROOT", PARTNO="SUB", ITEMNO=1, QTY=1),
            dict(BOMNO="ROOT", PARTNO="SUB", ITEMNO=2, QTY=1),
            dict(BOMNO="SUB", PARTNO="COMP", ITEMNO=1, QTY=3, REFDESMEMO="Verify left-hole spacing"),
        ],
        routing=[dict(BOMNO="ROOT", COMMENT1="Preserve this original")],
    )
    root, sub = detail(engineering, "ROOT"), detail(engineering, "SUB")
    line = sub["source_lines"][0]
    left, right = [selected(root, parent, line, branches=[0]) for parent in root["source_lines"]]
    evidence = review(workspace, left)
    assert evidence.line.reference == "Verify left-hole spacing"
    link = dict(
        scope=left,
        expected_scope=evidence.scope_hash,
        operation="Inspection",
        instruction_id="SOP-73",
        instruction_version="C.1",
        fallback="Verify left-hole spacing before assembly.",
        reason="Inspection checkpoint",
    )
    with pytest.raises(Forbidden):
        workspace("link_instruction", write=True, sid=OPERATOR.sid, **link)
    key = str(uuid4())
    saved = workspace("link_instruction", write=True, key=key, **link)
    assert saved[0] == 200, saved
    assert workspace("link_instruction", write=True, key=key, **link) == saved
    assert workspace("link_instruction", write=True, **link)[0] == 409
    assert not review(workspace, right).instructions
    instructions = review(workspace, left).instructions
    assert [(i.operation, i.instruction_id, i.instruction_version, i.fallback) for i in instructions] == [
        ("Inspection", "SOP-73", "C.1", link["fallback"])
    ]
    sheet = {key: left[key] for key in ("parent_part_number", "source_revision", "source_fingerprint", "revision")}
    rows = workspace("operation_sheet", **sheet, as_of="2026-12-17")[1]["result"]["rows"]
    assert [(row["positions"], row["instruction"]["instruction_id"]) for row in rows] == [([1, 1], "SOP-73")]
    assert detail(engineering, "ROOT") == root and detail(engineering, "SUB") == sub
    assert workspace("history", parent_part_number="ROOT", source_revision="C")[1]["result"]["total"] == 0
    link.update(instruction_version="C.2", previous_id=instructions[0].link_id)
    assert workspace("link_instruction", write=True, **link)[0] == 200
    refreshed = review(workspace, left)
    assert [i.instruction_version for i in refreshed.instructions] == ["C.2"]
    assert len(refreshed.history) == 2
    unlink = dict(scope=left, expected_scope=evidence.scope_hash, previous_id=instructions[0].link_id, reason="Retired")
    assert workspace("unlink_instruction", write=True, **unlink)[0] == 409
    unlink["previous_id"] = refreshed.instructions[0].link_id
    assert workspace("unlink_instruction", write=True, **unlink)[0] == 200
    assert not review(workspace, left).instructions
    assert not workspace("operation_sheet", **sheet, as_of="2026-12-17")[1]["result"]["rows"]
    assert detail(engineering, "ROOT")["source_routing"]["records"][0][0] == "Preserve this original"


def test_substitute_is_reviewed_for_one_slot_version_and_inclusive_interval(policies, engineering, workspace):  # noqa: F811
    publish(policies, quantity=1, revision="C", stock_units={"SUB": "EA"})
    root = detail(engineering, "ROOT")
    left, right = [selected(root, line) for line in root["source_lines"][:2]]
    base = review(workspace, left)
    binding = dict(scope=left, expected_scope=base.scope_hash)
    proposal = dict(
        **binding,
        substitute="COMP",
        unit="EA",
        quantity=2,
        effective_from="2026-12-17",
        effective_to="2027-01-01",
        reason="Left mounting position only",
    )
    for bad in (dict(substitute="ROOT"), dict(substitute="NONEXISTENT"), dict(quantity=-1), dict(unit="BOX")):
        assert workspace("propose_substitute", write=True, **(proposal | bad))[0] in (400, 409)
    code, response = workspace("propose_substitute", write=True, **proposal)
    assert code == 200, response
    request = response["result"]["proposal_id"]
    assert review(workspace, left).substitutes[0].status == "proposed"
    decision = dict(**binding, proposal_id=request, reason="Engineering checked 2 EA on the left only")
    with pytest.raises(Forbidden):
        workspace("approve_substitute", write=True, sid=OPERATOR.sid, **decision)
    assert workspace("approve_substitute", write=True, **(decision | {"scope": right}))[0] == 409
    assert workspace("approve_substitute", write=True, **decision)[0] == 200
    for day, applies in [("2026-12-16", False), ("2026-12-17", True), ("2027-01-01", True), ("2027-01-02", False)]:
        item = review(workspace, left, day).substitutes[0]
        assert item.status == "approved" and item.applies is applies
        assert item.review_reason == decision["reason"] and item.reviewed_by and item.reviewed_at
    assert not review(workspace, right).substitutes
    buyer = workspace("component_substitutes", part_number="SUB", as_of="2026-12-17")[1]["result"]
    assert [record["positions"] for record in buyer["rows"]] == [[1]]
    assert detail(engineering, "ROOT") == root
    assert engineering("save", change(root))[0] == 200
    assert not review(workspace, left | {"revision": 1}).substitutes
    assert workspace("withdraw_substitute", write=True, **decision)[0] == 200
    assert not review(workspace, left).substitutes[0].applies
    assert workspace("approve_substitute", write=True, **decision)[0] == 409
    assert not workspace("component_substitutes", part_number="SUB", as_of="2026-12-17")[1]["result"]["rows"]
    publish(policies, quantity=1, revision="D")
    assert workspace("propose_substitute", write=True, **proposal)[0] == 409
    updated = detail(engineering, "ROOT")
    assert not review(workspace, selected(updated, updated["source_lines"][0])).substitutes
