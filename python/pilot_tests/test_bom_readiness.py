"""Authenticated Engineering reads on disposable captures and an isolated migrated store."""

# ruff: noqa: F811
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def result(call):
    status, response = call
    assert status == 200, response
    return response["result"]


def test_usage_explanation_keeps_signed_placements_and_dates_separate(policies, engineering, workspace):
    publish(policies, quantity=2, stock_units={"SUB": "EA", "LEAF": "FT"})
    parent = detail(engineering, "ROOT")
    lines = [
        component("SUB", 1) | {"reference": "Left mount", "effective_to": "2026-12-25"},
        component("LEAF", 0.125) | {"reference": "Left mount", "effective_from": "2026-12-25"},
        component("SUB", -1) | {"reference": "Right mount"},
    ]
    reason = "One-day fit check at left mount"
    assert engineering("save", change(parent, lines=lines, save_description=reason))[0] == 200
    reopened = detail(engineering, "ROOT")
    assert change(reopened)["lines"] == lines
    assert [line["unit"] for line in reopened["draft"]["lines"]] == ["EA", "FT", "EA"]
    events = result(workspace("history", parent_part_number="ROOT", source_revision="R1"))["rows"]
    assert next(row["reason"] for row in events if row["action"] == "save") == reason
    assert reopened["source_lines"] == parent["source_lines"]


def basis(parent):
    return dict(
        parent_part_number=parent["parent_part_number"],
        source_revision=parent["source_revision"],
        source_fingerprint=parent["source_fingerprint"],
        expected_revision=parent["draft"]["revision"],
    )


def test_build_date_separates_capture_approved_and_pending_and_keeps_both_boundaries(policies, engineering, workspace):
    publish(policies, quantity=2)
    identity = dict(parent_part_number="ROOT", source_revision="R1")
    parent = detail(engineering, "ROOT")
    first = component("LEAF", -0.25) | dict(effective_from="2026-12-24", effective_to="2026-12-25")
    assert engineering("save", change(parent, lines=[first]))[0] == 200
    review = basis(detail(engineering, "ROOT")) | dict(reason="Fit check", effective_date="2026-12-24")
    result(workspace("submit", write=True, **review))

    def view(as_of):
        return result(workspace("build_date", as_of=as_of, **identity, sid=OPERATOR.sid))

    pending = view("2026-12-25")
    assert pending["effective"] == "captured"
    assert pending["pending"]["status"] == "submitted" and pending["pending"]["revision_label"] == "0.1"
    assert pending["pending"]["effective_date"] == "2026-12-24"
    assert "pending_due" in pending["warnings"]
    assert [line["effect"] for line in pending["captured"]["lines"]] == ["included", "upcoming", "expired"]
    result(workspace("approve", write=True, **review))
    before = view("2026-12-23")
    assert before["effective"] == "captured" and before["approval"]["lines"][0]["effect"] == "upcoming"
    for day in ("2026-12-24", "2026-12-25"):
        on = view(day)
        assert on["effective"] == "approval" and on["approval"]["revision_label"] == "1"
        line = on["approval"]["lines"][0]
        assert (line["effect"], line["quantity"], line["unit"], line["line_id"]) == (
            "included",
            -0.25,
            "FT",
            first["line_id"],
        )
    assert view("2026-12-26")["approval"]["lines"][0]["effect"] == "expired"
    assert engineering("save", change(detail(engineering, "ROOT"), lines=[component("COMP")]))[0] == 200
    draft = view("2026-12-25")
    assert draft["pending"]["status"] == "preliminary" and draft["pending"]["effective_date"] is None
    assert draft["approval"]["revision"] == 1 and draft["effective"] == "approval"
    assert detail(engineering, "ROOT")["source_lines"] == parent["source_lines"]
    # This signed fixture calls the handler below the HTTP error translator.
    with pytest.raises(Rejected, match="request_json"):
        workspace("build_date", **identity, as_of="2025-02-29")
    assert workspace("build_date", parent_part_number="ROOT", source_revision="old", as_of="2026-12-25")[0] == 409
    policies[3].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        view("2026-12-25")


def test_build_date_does_not_guess_at_overlapping_approval_dates_or_a_serial(policies, engineering, workspace):
    publish(policies, quantity=2)
    identity = dict(parent_part_number="ROOT", source_revision="R1", as_of="2026-12-25")
    for i, scope in enumerate(("", "", "ROOT")):
        assert engineering("save", change(detail(engineering, "ROOT"), lines=[component("LEAF", i + 1)]))[0] == 200
        review = basis(detail(engineering, "ROOT")) | dict(
            effective_date="2026-12-24", serial_scope=scope, reason="Changeover"
        )
        result(workspace("submit", write=True, **review))
        result(workspace("approve", write=True, **review))
        view = result(workspace("build_date", **identity))
        if i:
            assert view["effective"] == "unresolved"
            assert ("serial_scope" if scope else "approval_overlap") in view["warnings"]
    publish(policies, quantity=7)
    changed = result(workspace("build_date", **identity))
    assert changed["effective"] == "unresolved" and "source_changed" in changed["warnings"]
    assert changed["captured"]["lines"][0]["quantity"] == 7


def test_blockers_group_a_pending_hinge_across_both_frame_paths_and_recheck_before_submit(
    policies, engineering, workspace
):
    publish(policies, quantity=2)
    saved = result(
        workspace(
            "save_part",
            write=True,
            part_number="HINGE",
            mode="create",
            fields={"description": "New hinge", "location": "", "part_type": "FAB"},
        )
    )
    link = {"kind": "part", "proposal_id": saved["proposal_id"]}
    hinge = component("HINGE", 0.125)
    result(workspace("create_bom", write=True, new_part_number="FRAME", description="Frame", unit="EA"))
    child = change(detail(engineering, "FRAME"), lines=[hinge], component_requests={"HINGE": link})
    assert engineering("save", child)[0] == 200
    frames = [component("FRAME") | {"reference": ref} for ref in ("Left", "Right")]
    request = change(detail(engineering, "ROOT"), lines=frames, component_requests={"FRAME": {"kind": "bom"}})
    assert engineering("save", request)[0] == 200
    root = detail(engineering, "ROOT")
    identity = basis(root)
    trace = result(workspace("component_blockers", sid=OPERATOR.sid, **identity))
    assert trace["complete"] is True
    assert [row["part_number"] for row in trace["rows"]] == ["HINGE", "FRAME"]
    earliest, frame = trace["rows"]
    assert earliest["request"] == link and earliest["next_step"] == "submit"
    assert frame["next_step"] == "dependencies"
    assert [path["positions"] for path in earliest["paths"]] == [[1, 1], [2, 1]]
    assert [path["numbers"] for path in earliest["paths"]] == [["ROOT", "FRAME", "HINGE"]] * 2
    assert [path["line_ids"] for path in earliest["paths"]] == [[f["line_id"], hinge["line_id"]] for f in frames]
    stage = dict(part_number="HINGE", proposal_id=saved["proposal_id"], expected_revision=1, reason="Fit hinge")
    result(workspace("submit_part", write=True, **stage))
    trace = result(workspace("component_blockers", **identity))
    assert trace["rows"][0]["stage"] == "submitted" and trace["rows"][0]["next_step"] == "review"
    result(workspace("approve_part", write=True, **stage))
    assert result(workspace("component_blockers", **identity))["rows"][0]["next_step"] == "release"
    review = identity | dict(effective_date="2026-12-25", reason="Review root")
    assert workspace("submit", write=True, **review) == (409, {"error": "invalid_bom_component"})
    assert detail(engineering, "ROOT") == root
    assert engineering("save", change(root, lines=[component("COMP")], component_requests={}))[0] == 200
    assert workspace("component_blockers", **identity)[0] == 409
    assert result(workspace("component_blockers", **basis(detail(engineering, "ROOT"))))["rows"] == []
