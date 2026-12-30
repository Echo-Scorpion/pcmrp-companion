"""A correction can close only on its own resubmitted ECN with current reviewer authority."""

# ruff: noqa: F811
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_bom_return_binds_repeated_position_and_tracks_deleted_line_through_approval(workspace, engineering, policies):
    publish(policies, quantity=2)
    root = detail(engineering, "ROOT")
    first = change(root)
    first["lines"][0]["quantity"] = 3
    assert engineering("save", first)[0] == 200
    target = dict(parent_part_number="ROOT", source_revision="R1")
    submit = target | dict(
        expected_revision=1,
        source_fingerprint=root["source_fingerprint"],
        reason="Revised bracket",
        effective_date="2026-12-12",
    )
    result(workspace("submit", write=True, **submit))
    original = result(workspace("review_detail", **target, revision=1))
    second_use = original["occurrences"][1]
    assert second_use["line_id"] == first["lines"][1]["line_id"] and second_use["part_number"] == "SUB"
    request = dict(
        **target,
        expected_revision=1,
        source_fingerprint=root["source_fingerprint"],
        submission_id=original["entry"]["submission_id"],
        reason="Compare to drawing",
        corrections=[dict(line_id=second_use["line_id"], field="quantity", note="Check right bracket")],
    )
    with pytest.raises(Forbidden):
        workspace("return_bom", write=True, sid=OPERATOR.sid, **request)
    assert workspace("return_bom", write=True, **(request | dict(submission_id=str(uuid4()))))[0] == 409
    assert (
        workspace(
            "return_bom",
            write=True,
            **(request | dict(corrections=[dict(field="quantity", line_id="other", note="Wrong target")])),
        )[0]
        == 400
    )
    key = str(uuid4())
    returned = result(workspace("return_bom", write=True, key=key, **request))
    assert result(workspace("return_bom", write=True, key=key, **request)) == returned
    assert result(workspace("ecn_queue"))["submitted_count"] == 0
    original_note = result(workspace("history", **target))["corrections"][0]
    assert original_note["original"]["position"] == 2 and original_note["open"]
    new = change(detail(engineering, "ROOT"))
    del new["lines"][1]
    assert engineering("save", new)[0] == 200
    submit.update(expected_revision=2)
    result(workspace("submit", write=True, **submit))
    updated = result(workspace("review_detail", revision=2, **target))
    correction = updated["corrections"][0]
    assert correction["change"] == "deleted" and correction["current"] is None
    approval = submit | dict(submission_id=updated["entry"]["submission_id"])
    assert workspace("approve", write=True, **approval) == (409, {"error": "ecn_correction_open"})
    decision = dict(
        kind="bom",
        part_number="ROOT",
        source_revision="R1",
        expected_revision=2,
        proposal_id=approval["submission_id"],
        correction_id=correction["id"],
        reason="Approved removal of the second use",
    )
    assert (
        workspace("resolve_correction", write=True, **(decision | dict(proposal_id=request["submission_id"])))[0] == 409
    )
    with pytest.raises(Forbidden):
        workspace("resolve_correction", write=True, sid=OPERATOR.sid, **decision)
    result(workspace("resolve_correction", write=True, **decision))
    assert workspace("resolve_correction", write=True, **decision)[0] == 409
    result(workspace("approve", write=True, **approval))
    approved = result(workspace("review_detail", **target, revision=2))
    resolved = approved["corrections"][0]
    assert not resolved["open"] and resolved["decisions"][0]["reason"] == decision["reason"]
    assert resolved["original"] == original_note["original"] and resolved["proposal_id"] == request["submission_id"]


def test_part_return_tracks_each_field_across_a_save_and_independent_decisions(workspace, policies):
    publish(policies, quantity=2)
    name = "PUMP-SEAL"
    fields = dict(description="Spare seal", unit="FT", location="A")
    original = result(workspace("save_part", write=True, part_number=name, mode="create", fields=fields))
    request = dict(part_number=name, proposal_id=original["proposal_id"], expected_revision=1, reason="New number")
    result(workspace("submit_part", write=True, **request))
    detail = result(workspace("part_detail", part_number=name))
    result(
        workspace(
            "return_part",
            write=True,
            **request,
            source_fingerprint=detail["source_fingerprint"],
            corrections=[dict(field="unit", note="Check stock unit"), dict(field="location", note="Confirm location")],
        )
    )
    draft = result(
        workspace(
            "save_part",
            write=True,
            part_number=name,
            mode="create",
            expected_revision=2,
            fields=fields | dict(unit="EA"),
        )
    )
    request.update(proposal_id=draft["proposal_id"], expected_revision=3)
    result(workspace("submit_part", write=True, **request))

    def notes():
        return result(workspace("part_detail", part_number=name))["draft"]["corrections"]

    unit, location = notes()
    assert unit["original"]["value"] == "FT" and unit["current"]["value"] == "EA"
    decision = request | dict(kind="part", reason="Checked this field")
    result(workspace("resolve_correction", write=True, **decision, correction_id=unit["id"]))
    assert [q["open"] for q in notes()] == [False, True]
    assert workspace("approve_part", write=True, **request) == (409, {"error": "ecn_correction_open"})
    result(workspace("resolve_correction", write=True, **decision, correction_id=location["id"]))
    result(workspace("approve_part", write=True, **request))
    assert all(q["decisions"][0]["actor"] for q in notes())
    prior = result(workspace("part_detail", part_number=name, proposal_id=original["proposal_id"]))["draft"]
    assert prior["status"] == "returned" and all(q["open"] for q in prior["corrections"])
