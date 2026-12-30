"""Only real Inventory plans can correlate signed ECN readback with a retained generation."""

# ruff: noqa: F811
from uuid import uuid4

from pilot_tests.test_bom_direct_release import NativeDouble, stage
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import engineering, publish, source  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_verified_release_links_first_matching_warmed_plan_only(workspace, engineering, operations, policies):
    q, original, routing = stage(engineering, workspace, policies, assemblies=("ROOT",))
    writer = NativeDouble()
    operations.bom_editor.release_writer = writer
    action = result(workspace("release", write=True, **q))
    assert action["status"] == "verified" and writer.write_count == 1

    def released():
        return result(workspace("ecn_queue", stage="verified", kind="bom"))["rows"][0]

    def refresh(rows, route):
        generation = source(
            policies[2], quantity=2, native_rows=rows, routing=[route], captured_now=True, assemblies=("ROOT",)
        )
        operations.inventory.publish_refresh(
            generation, expected_generation=policies[1].current().generation.generation_id
        )
        return generation

    first = released()
    assert first["verified_at"] and not first.get("planning_capture")
    refresh(original, routing)
    assert not released().get("planning_capture")
    rows = [{k: v for k, v in r.items() if v is not None} for r in writer.observed["rows"]]
    accurate_route = routing | {"COMMENT3": "Approved note"}
    refresh(rows, routing)
    assert not released().get("planning_capture")
    # Merely admitting a source generation is deliberately insufficient.
    exact = publish(
        policies, quantity=2, native_rows=rows, routing=[accurate_route], captured_now=True, assemblies=("ROOT",)
    )
    assert not released().get("planning_capture")
    prepared = operations.inventory.prepare_current()
    confirmed = released()
    plan = confirmed["planning_capture"]
    assert plan["current_selection"] and plan["generation_id"] == exact.generation_id
    assert plan["captured_at"] == exact.captured_at and plan["planning_as_of"] == prepared["planning_as_of"]
    assert plan["cursor"] == prepared["cursor"] and plan["policy_revision"] == prepared["policy_revision"]
    assert confirmed["proposal_id"] == first["proposal_id"] and confirmed["verified_at"] == first["verified_at"]
    operations.inventory.prepare_current()
    refresh(rows, accurate_route)
    assert released()["planning_capture"] == plan | dict(current_selection=False)
    history = result(workspace("history", parent_part_number="ROOT", source_revision="R1"))
    assert not any(event["action"] == "ecn_capture" for event in history["rows"])
    assert writer.write_count == 1


def test_part_receipt_requires_the_journaled_master_and_remains_linked_after_another_draft(
    workspace, operations, policies
):
    publish(policies, quantity=2)
    number = "SEAL-NEW"
    fields = dict(description="Pump seal", unit="EA")
    saved = result(
        workspace("save_part", write=True, mode="create", part_number=number, fields=fields, supplier_reference="PX-35")
    )
    request = dict(part_number=number, expected_revision=1, proposal_id=saved["proposal_id"], reason="New spare")
    result(workspace("submit_part", write=True, **request))
    result(workspace("approve_part", write=True, **request))

    class Master:
        target_id = str(uuid4())
        label = "synthetic writer"
        calls = []

        def for_master(self, part_number, *, creating):
            assert creating and part_number == number
            return self

        def run(self, action, operation, part_number, *, expected=None, desired=None):
            assert part_number == number
            self.calls.append(action)
            if action == "inspect_master":
                return dict(status="observed", observed=self.observed)
            assert action == "apply_master" and expected is None
            self.observed = desired
            return dict(status="applied")

    writer = Master()
    operations.bom_editor.release_writer = writer
    assert result(workspace("release_part", write=True, **request))["status"] == "verified"

    def released():
        return result(workspace("ecn_queue", stage="verified", kind="part"))["rows"][0]

    def matching():
        return result(
            workspace("part_review", mode="create", part_number="OTHER", fields=fields, supplier_reference="px 35")
        )["review"]["matches"]

    assert not released().get("planning_capture")
    assert matching()[0]["status"] == "verified"
    master = dict(PARTNO=number, DESCRIPT="Pump seal", PART_ASSY="P", UNIT="EA", POUNIT="EA", PORATIO=1, ONHAND=0)
    for revision in ("OTHER", ""):
        generation = source(policies[2], quantity=2, extra_parts=[master | dict(REV_LEVEL=revision)], captured_now=True)
        operations.inventory.publish_refresh(
            generation, expected_generation=policies[1].current().generation.generation_id
        )
        if revision:
            assert not released().get("planning_capture")
    assert len(matching()) == 1 and matching()[0]["match"] == "reference"
    receipt = released()["planning_capture"]
    assert receipt["generation_id"] == generation.generation_id and receipt["current_selection"]
    active = result(workspace("part_detail", part_number=number))
    result(
        workspace(
            "save_part",
            write=True,
            mode="edit",
            part_number=number,
            expected_revision=1,
            source_fingerprint=active["source_fingerprint"],
            fields=active["current"] | dict(location="S2"),
        )
    )
    assert released()["planning_capture"] == receipt
    assert writer.calls == ["apply_master", "inspect_master"]
