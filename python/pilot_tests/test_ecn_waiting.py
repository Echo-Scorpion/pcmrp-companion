"""Waiting for a component is a dependency, never an implied submission."""

# ruff: noqa: F811
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_blocked_component_and_actionable_review_are_ordered_before_pagination(engineering, workspace, policies):
    publish(policies, quantity=2)
    draft = result(
        workspace("save_part", write=True, mode="create", part_number="WIP", fields={"description": "Pump seal"})
    )
    number = "SUB"
    saved = change(
        detail(engineering, number),
        lines=[component("WIP")],
        component_requests={"WIP": {"kind": "part", "proposal_id": draft["proposal_id"]}},
    )
    assert engineering("save", saved)[0] == 200
    submitted = result(
        workspace(
            "submit_part",
            write=True,
            part_number="WIP",
            expected_revision=1,
            proposal_id=draft["proposal_id"],
            reason="Check seal",
        )
    )
    assert submitted["status"] == "submitted"
    old = result(workspace("ecn_queue"))
    assert old["total"] == 1
    first = result(workspace("ecn_queue", include_dependencies=True, order="actionable", limit=1))
    assert first["total"] == 2 and first["waiting_count"] == 1 and first["submitted_count"] == 1
    assert first["rows"][0]["part_number"] == "WIP" and first["rows"][0]["next_role"] == "Engineering approver"
    second = result(workspace("ecn_queue", include_dependencies=True, order="actionable", limit=1, offset=1))["rows"][0]
    assert second["part_number"] == "SUB" and second["status"] == "preliminary"
    assert second["dependencies"] == [
        dict(
            part_number="WIP", proposal_id=draft["proposal_id"], kind="part", requirement="approval", status="submitted"
        )
    ]
    assert second["waiting_since"] < first["rows"][0]["waiting_since"]
    assert result(workspace("ecn_queue", include_dependencies=True, order="oldest", limit=1))["rows"] == [second]
    assert result(workspace("ecn_queue", include_dependencies=True, query="WIP", kind="bom"))["rows"] == [second]
    assert result(workspace("review_queue"))["total"] == 0


def test_waiting_parent_points_to_the_child_submission_then_its_release_operator(engineering, workspace, policies):
    publish(policies, quantity=2)
    result(workspace("create_bom", write=True, new_part_number="NEW-BOM", description="Joint", unit="EA"))
    assert engineering("save", change(detail(engineering, "NEW-BOM"), lines=[component("COMP")]))[0] == 200
    child = detail(engineering, "NEW-BOM")
    parent = detail(engineering, "LEAF")
    assert (
        engineering(
            "save", change(parent, lines=[component("NEW-BOM")], component_requests={"NEW-BOM": {"kind": "bom"}})
        )[0]
        == 200
    )

    def check(role, status):
        page = result(workspace("ecn_queue", kind="bom", query="LEAF", include_dependencies=True))
        assert page["waiting_count"] == page["total"] == 1 and not page["submitted_count"]
        row = page["rows"][0]
        assert row["status"] == "preliminary" and row["next_role"] == role
        (blocker,) = row["dependencies"]
        assert blocker["part_number"] == "NEW-BOM" and blocker["status"] == status
        return blocker

    assert not check("Engineering editor", "preliminary")["proposal_id"]
    step = dict(
        parent_part_number="NEW-BOM",
        source_revision=child["source_revision"],
        expected_revision=child["draft"]["revision"],
        source_fingerprint=child["source_fingerprint"],
        effective_date="2026-12-01",
        reason="Fit joint",
    )
    result(workspace("submit", write=True, **step))
    submitted = check("Engineering approver", "submitted")
    entry = result(workspace("review_detail", **submitted["bom_target"]))["entry"]
    assert submitted["proposal_id"] == entry["submission_id"]
    result(workspace("approve", write=True, submission_id=entry["submission_id"], **step))
    approved = check("Release operator", "approved")
    assert approved == submitted | {"status": "approved"}
    target = result(workspace("ecn_queue", kind="bom", stage="approved", bom_target=approved["bom_target"]))
    assert target["rows"][0]["proposal_id"] == entry["submission_id"]
    assert workspace(
        "submit",
        write=True,
        parent_part_number="LEAF",
        source_revision=parent["source_revision"],
        source_fingerprint=parent["source_fingerprint"],
        expected_revision=1,
        effective_date="2026-12-01",
        reason="Use joint",
    ) == (409, {"error": "invalid_bom_component"})
