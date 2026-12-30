"""Signed part-review commands retain the exact human decisions in the ECN."""

# ruff: noqa: F811
import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import publish
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_draft_supplier_match_and_released_description_need_a_human_decision(workspace, policies):
    publish(
        policies,
        quantity=2,
        extra_parts=[dict(PARTNO="SEAL", DESCRIPT="Pump seal", PART_ASSY="P", UNIT="EA", POUNIT="EA", PORATIO=1)],
    )
    result(
        workspace(
            "save_part",
            write=True,
            mode="create",
            part_number="OTHER",
            fields={"description": "Spare ring", "unit": "PK"},
            supplier_reference="XY-321",
        )
    )
    request = dict(
        mode="create", part_number="NEW-SEAL", fields={"description": "Seal, pump"}, supplier_reference="xy 321"
    )
    review = result(workspace("part_review", **request))["review"]
    assert [row["part_number"] for row in review["matches"]] == ["OTHER", "SEAL"]
    assert [row["unit"] for row in review["matches"]] == ["PK", "EA"]
    assert workspace("save_part", write=True, **request) == (409, {"error": "part_review_required"})
    decision = dict(digest=review["digest"], distinction="Different material")
    assert workspace("save_part", write=True, decision=decision, **(request | {"part_number": "DIFFERENT"})) == (
        409,
        {"error": "part_review_changed"},
    )
    saved = result(workspace("save_part", write=True, decision=decision, **request))
    retrieved = result(workspace("part_detail", part_number="NEW-SEAL", proposal_id=saved["proposal_id"]))["draft"]
    assert retrieved["review"]["distinction"] == "Different material"
    assert retrieved["review"]["matches"][0]["match"] == "candidate"
    assert "XY-321" not in str(retrieved) and "supplier_match" not in str(retrieved)
    policies[3].execute(
        "UPDATE companion_service.principals SET edit_bom_drafts=true,purchasing=false WHERE sid=%s", (OPERATOR.sid,)
    )
    with pytest.raises(Forbidden):
        workspace("part_review", sid=OPERATOR.sid, **request)
    private = result(workspace("part_review", sid=OPERATOR.sid, **(request | {"supplier_reference": None})))
    assert private["documents"] == {} and [m["part_number"] for m in private["review"]["matches"]] == ["SEAL"]


def test_changed_balance_invalidates_confirmations_before_approval_and_retains_source(workspace, policies):
    publish(policies, quantity=2, stock=24)
    existing = result(workspace("part_detail", part_number="SUB"))
    request = dict(part_number="SUB", mode="edit", fields=existing["current"] | {"unit": "FOOT", "part_kind": "A"})
    review = result(workspace("part_review", **request))["review"]
    assert [q["kind"] for q in review["impacts"]] == ["balance", "parent", "parent"]
    assert review["impacts"][0]["quantity"] == "24" and all(q["unit"] == "FT" for q in review["impacts"])
    save = request | dict(source_fingerprint=existing["source_fingerprint"])
    draft = result(workspace("save_part", write=True, **save))
    submit = dict(
        part_number="SUB", proposal_id=draft["proposal_id"], expected_revision=1, reason="Label and class correction"
    )
    assert workspace("submit_part", write=True, **submit) == (409, {"error": "part_review_required"})
    answer = dict(
        digest=review["digest"],
        confirmed=[q["id"] for q in review["impacts"]],
        resolution="Confirmed identical label and original usages",
    )
    second = result(workspace("save_part", write=True, **save, expected_revision=1, decision=answer))
    submit.update(proposal_id=second["proposal_id"], expected_revision=2)
    result(workspace("submit_part", write=True, **submit))
    publish(policies, quantity=2, stock=23)
    assert workspace("approve_part", write=True, **submit) == (409, {"error": "part_review_changed"})
    compared = result(workspace("part_detail", part_number="SUB", proposal_id=second["proposal_id"]))["draft"]
    assert compared["review"]["complete"] and compared["review"]["impacts"][0]["quantity"] == "24"
    assert compared["before"] == existing["current"] and compared["proposed"] == request["fields"]


@pytest.mark.parametrize("mode", ["create", "duplicate"])
def test_return_to_a_new_number_rechecks_current_and_inherited_matches(workspace, policies, mode):
    publish(policies, quantity=2)
    result(
        workspace(
            "save_part",
            write=True,
            mode="create",
            part_number="OTHER",
            fields={"description": "Spare ring"},
            supplier_reference="XY-321",
        )
    )
    query = dict(mode=mode, part_number="OLD-CODE", fields={"description": "Pump seal"}, supplier_reference="xy321")
    source = {}
    if mode == "duplicate":
        root = result(workspace("part_detail", part_number="ROOT"))
        source = dict(source_part_number="ROOT", source_fingerprint=root["source_fingerprint"])
    original = result(workspace("part_review", **query))["review"]
    decision = dict(digest=original["digest"], distinction="The ring and seal are different.")
    saved = result(workspace("save_part", write=True, **query, **source, decision=decision))
    step = dict(part_number="OLD-CODE", expected_revision=1, proposal_id=saved["proposal_id"], reason="Verify fit")
    result(workspace("submit_part", write=True, **step))
    occupied = dict(PARTNO="OLD-CODE", DESCRIPT="Pump seal", PART_ASSY="P", UNIT="EA", POUNIT="EA", PORATIO=1)
    publish(policies, quantity=2, extra_parts=[occupied])
    current = result(workspace("part_detail", part_number="OLD-CODE"))
    returned = result(
        workspace(
            "return_part",
            write=True,
            **step,
            replacement_part_number="NEW-CODE",
            source_fingerprint=current["source_fingerprint"],
        )
    )
    assert returned["warnings"]
    original_record = result(workspace("part_detail", part_number="OLD-CODE", proposal_id=saved["proposal_id"]))[
        "draft"
    ]
    assert original_record["review"]["distinction"] == decision["distinction"]
    replaced = result(workspace("part_detail", part_number="NEW-CODE"))["draft"]
    evidence = replaced["review"]
    assert not evidence["complete"] and not evidence["distinction"]
    assert [(m["part_number"], m["match"]) for m in evidence["matches"]] == [
        ("OTHER", "candidate"),
        ("OLD-CODE", "description"),
    ]
    assert "xy321" not in str(replaced)
    step.update(part_number="NEW-CODE", proposal_id=returned["proposal_id"])
    assert workspace("submit_part", write=True, **step) == (409, {"error": "part_review_required"})
    request = dict(mode=mode, part_number="NEW-CODE", fields=replaced["proposed"])
    fresh = result(workspace("part_review", **request))["review"]
    assert fresh["digest"] == evidence["digest"] != original["digest"]
    assert workspace("save_part", write=True, **request, **source, expected_revision=1, decision=decision) == (
        409,
        {"error": "part_review_changed"},
    )

    def distinguish(review, revision):
        answer = dict(digest=review["digest"], distinction="The new seal is reinforced for high pressure.")
        revision = result(
            workspace("save_part", write=True, **request, **source, expected_revision=revision, decision=answer)
        )
        step.update(proposal_id=revision["proposal_id"], expected_revision=revision["revision"])

    distinguish(fresh, 1)
    publish(policies, quantity=2, extra_parts=[occupied, occupied | {"PARTNO": "LATE"}])
    assert workspace("submit_part", write=True, **step) == (409, {"error": "part_review_changed"})
    distinguish(result(workspace("part_review", **request))["review"], 2)
    assert result(workspace("submit_part", write=True, **step))["status"] == "submitted"


def test_stale_preliminary_is_rechecked_against_current_master_and_open_supply(workspace, policies):
    from uuid import uuid4

    from tests.test_engineering_part_review import moved_stock_capture

    _, sources, generations, _ = policies

    def capture(location, received):
        prepared = moved_stock_capture(generations, location=location, received=received)
        sources.publish(prepared, expected_generation=sources.current().generation.generation_id)
        return result(workspace("part_detail", part_number="COMP"))

    def compare(current):
        request = dict(mode="edit", part_number="COMP", fields=current["current"] | {"unit": "EACH"})
        review = result(workspace("part_review", **request))["review"]
        decision = dict(
            digest=review["digest"],
            confirmed=[r["id"] for r in review["impacts"]],
            resolution="Confirmed the open order and Stores quantities count individual stops.",
        )
        return request | dict(source_fingerprint=current["source_fingerprint"], decision=decision)

    def quantities(draft):
        rows = draft["review"]["impacts"]
        return {r["label"]: r["quantity"] for r in rows if r["kind"] in ("supply", "balance")}

    original = compare(capture("A1", 2))
    old = result(workspace("save_part", write=True, **original))
    first_step = dict(
        part_number="COMP", proposal_id=old["proposal_id"], expected_revision=1, reason="Standardize the unit"
    )
    fresh = capture("B2", 3)
    assert workspace("submit_part", write=True, **first_step)[0] == 409
    request = compare(fresh) | {"expected_revision": 1}
    assert workspace("save_part", write=True, **request)[0] == 409
    assert workspace("save_part", write=True, **request, rebase_from=str(uuid4()))[0] == 409
    request["rebase_from"] = old["proposal_id"]
    assert workspace("save_part", write=True, **(request | {"decision": None})) == (
        409,
        {"error": "part_review_required"},
    )
    assert workspace("save_part", write=True, **(request | {"decision": original["decision"]})) == (
        409,
        {"error": "part_review_changed"},
    )
    current = capture("B2", 4)
    assert current["source_fingerprint"] == fresh["source_fingerprint"]
    assert workspace("save_part", write=True, **request) == (409, {"error": "part_review_changed"})
    request.update(compare(current))
    key = str(uuid4())
    saved = result(workspace("save_part", write=True, key=key, **request))
    assert result(workspace("save_part", write=True, key=key, **request)) == saved
    assert workspace("save_part", write=True, **request)[0] == 409
    assert workspace("submit_part", write=True, **first_step)[0] == 409
    step = dict(part_number="COMP", proposal_id=saved["proposal_id"], expected_revision=2, reason=first_step["reason"])
    assert result(workspace("submit_part", write=True, **step))["status"] == "submitted"
    assert result(workspace("approve_part", write=True, **step))["status"] == "approved"
    earlier = result(workspace("part_detail", part_number="COMP", proposal_id=old["proposal_id"]))["draft"]
    latest = result(workspace("part_detail", part_number="COMP"))["draft"]
    assert earlier["status"] == "preliminary" and earlier["before"]["location"] == "A1"
    assert latest["rebased_from"] == earlier["proposal_id"]
    assert latest["before"]["location"] == latest["proposed"]["location"] == "B2"
    assert latest["source_fingerprint"] == fresh["source_fingerprint"]
    assert latest["review"]["complete"] and latest["review"]["digest"] == request["decision"]["digest"]
    assert quantities(earlier)["Stores on hand"] == "24" and quantities(earlier)["Supply line 1"] == "5"
    assert quantities(latest)["Stores on hand"] == "26" and quantities(latest)["Supply line 1"] == "3"
