# ruff: noqa: F811
"""The queue reviews immutable submitted snapshots and reuses the ordinary approval authority."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_engineering_ecns_page_searches_both_records_and_keeps_the_original_release(
    engineering,
    policies,
    workspace,
    operations,
):
    from pilot_tests.test_bom_direct_release import NativeDouble, stage

    bom, _, _ = stage(engineering, workspace, policies)
    draft = workspace(
        "save_part", write=True, part_number="ROOT-SPARE", mode="create", fields={"description": "Root bracket spare"}
    )[1]["result"]
    part = dict(
        part_number="ROOT-SPARE", proposal_id=draft["proposal_id"], expected_revision=1, reason="Engineering review"
    )
    assert workspace("submit_part", write=True, **part)[0] == 200
    assert workspace("approve_part", write=True, **part)[0] == 200

    def inbox(**filters):
        code, reply = workspace("ecn_queue", **filters)
        assert code == 200, reply
        return reply["result"]

    first = inbox(stage="approved", query="ROOT", limit=1)
    second = inbox(stage="approved", query="ROOT", offset=1, limit=1)
    assert first["approved_count"] == first["total"] == 2
    assert [(v["kind"], v["part_number"]) for v in first["rows"] + second["rows"]] == [
        ("bom", "ROOT"),
        ("part", "ROOT-SPARE"),
    ]
    assert inbox(stage="approved", kind="part", query="bracket & spare")["rows"] == second["rows"]
    assert inbox(stage="approved", kind="bom", query="bracket & spare")["total"] == 0
    submitted_id = first["rows"][0]["proposal_id"]
    operations.bom_editor.release_writer = NativeDouble()
    released = workspace("release", write=True, submission_id=submitted_id, **bom)
    assert released[0] == 200 and released[1]["result"]["status"] == "verified"
    complete = inbox(stage="verified", kind="bom")
    assert (complete["approved_count"], complete["verified_count"], complete["total"]) == (0, 1, 1)
    history = complete["rows"][0]
    assert history["proposal_id"] == submitted_id and history["verified_at"] and history["reason"] == bom["reason"]
    assert inbox(stage="approved")["rows"] == second["rows"]


def test_queue_lists_the_submitted_snapshot_and_recovers_approved_work(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    root = detail(engineering, "ROOT")
    scope = dict(parent_part_number="ROOT", source_revision="R1")

    def save_quantity(qty):
        body = change(detail(engineering, "ROOT"))
        body["lines"][0]["quantity"] = qty
        assert engineering("save", body)[0] == 200

    def read(action, **values):
        status, response = workspace(action, **values)
        assert status == 200, response
        return response["result"]

    def review_fields(index, reason):
        return dict(
            **scope,
            expected_revision=index,
            source_fingerprint=root["source_fingerprint"],
            effective_date="2026-01-01",
            serial_scope="",
            reason=reason,
        )

    save_quantity(7)
    assert read("review_queue")["total"] == 0
    first = review_fields(1, "Use seven brackets")
    assert workspace("submit", write=True, **first)[0] == 200
    save_quantity(11)
    second = review_fields(2, "Use eleven brackets")
    assert workspace("submit", write=True, **second)[0] == 200
    page = read("review_queue", stage="submitted", limit=1)
    assert (page["total"], page["submitted_count"], page["approved_count"]) == (2, 2, 0)
    row = page["rows"][0]
    assert row["reason"] == first["reason"] and row["revision_label"] == "0.1"
    assert row["submitted_by"] != ADMIN.sid and row["submitted_by"]
    assert read("review_queue", offset=1)["rows"][0]["revision"] == 2
    assert [r["revision"] for r in read("review_queue", query="root & eleven")["rows"]] == [2]
    preview = read("review_detail", **scope, revision=1)
    assert preview["baseline_label"] == "Saved pc/MRP source"
    assert preview["line_count"] == len(root["source_lines"])
    assert preview["comparison"]["rows"][0]["after"]["quantity"] == 7
    assert not preview["source_changed"]
    guarded = first | {"submission_id": row["submission_id"]}
    assert workspace("approve", write=True, **(guarded | {"submission_id": str(uuid4())}))[0] == 409
    assert workspace("approve", write=True, **(guarded | {"serial_scope": "other"}))[0] == 409
    with pytest.raises(Forbidden):
        workspace("approve", write=True, sid=OPERATOR.sid, **guarded)
    assert workspace("approve", write=True, **guarded)[0] == 200
    assert workspace("approve", write=True, **guarded)[0] == 409
    accepted = read("review_queue", stage="approved")["rows"]
    assert [(r["revision"], r["revision_label"]) for r in accepted] == [(1, "1")]
    preview = read("review_detail", **scope, revision=2)
    assert preview["baseline_label"] == "Approved revision 1"
    delta = preview["comparison"]["rows"]
    assert [(r["before"]["quantity"], r["after"]["quantity"]) for r in delta] == [(7, 11)]
    assert workspace("approve", write=True, **second)[0] == 200
    assert [r["revision"] for r in read("review_queue", stage="approved")["rows"]] == [2]
    assert workspace("review_detail", **scope, revision=1)[0] == 409


def test_queue_flags_changed_source_but_compares_the_original_submission(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2)
    root = detail(engineering, "ROOT")
    changed = change(root)
    changed["lines"][0]["quantity"] = 9
    assert engineering("save", changed)[0] == 200
    fields = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=root["source_fingerprint"],
        effective_date="2020-01-01",
        reason="Fixture",
    )
    assert workspace("submit", write=True, **fields)[0] == 200
    publish(policies, quantity=5)
    preview = workspace("review_detail", parent_part_number="ROOT", source_revision="R1", revision=1)[1]["result"]
    assert preview["source_changed"]
    delta = preview["comparison"]["rows"]
    assert delta[0]["before"]["quantity"] == root["source_lines"][0]["quantity"]
    assert delta[0]["after"]["quantity"] == 9
    assert workspace("approve", write=True, submission_id=preview["entry"]["submission_id"], **fields)[0] == 409


def test_reopened_queue_cannot_release_a_different_approval_of_the_same_save(
    operations,
    engineering,
    workspace,
    policies,  # noqa: F811
):
    from pilot_tests.test_bom_direct_release import NativeDouble, stage

    q, _, _ = stage(engineering, workspace, policies)

    def current_submission():
        return workspace("review_queue", stage="approved")[1]["result"]["rows"][0]["submission_id"]

    original = current_submission()
    for action in ("retire_bom", "recall_bom", "submit", "approve"):
        status, response = workspace(action, write=True, **q)
        assert status == 200, response
    replacement = current_submission()
    assert replacement != original
    writer = NativeDouble()
    operations.bom_editor.release_writer = writer
    assert workspace("release", write=True, submission_id=original, **q) == (409, {"error": "stale_bom"})
    assert writer.calls == []
    status, response = workspace("release", write=True, submission_id=replacement, **q)
    assert status == 200 and response["result"]["status"] == "verified"
    assert writer.write_count == 1


def test_new_design_can_be_reviewed_before_first_native_release(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2)
    root = detail(engineering, "ROOT")
    args = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        source_fingerprint=root["source_fingerprint"],
        expected_revision=0,
    )
    assert (
        workspace("duplicate", write=True, **args, new_part_number="NEW-BRACKET", description="New bracket assembly")[0]
        == 200
    )
    clone = detail(engineering, "NEW-BRACKET")
    fields = dict(
        parent_part_number="NEW-BRACKET",
        source_revision="",
        source_fingerprint=clone["source_fingerprint"],
        expected_revision=1,
        effective_date="2020-01-01",
        serial_scope="",
        reason="First design release",
    )
    assert workspace("submit", write=True, **fields)[0] == 200
    status, response = workspace("review_detail", parent_part_number="NEW-BRACKET", source_revision="", revision=1)
    assert status == 200
    snapshot = response["result"]
    assert snapshot["baseline_label"] == "New assembly"
    assert not snapshot["source_changed"]
    assert snapshot["after_description"] == "New bracket assembly"
    assert workspace("approve", write=True, submission_id=snapshot["entry"]["submission_id"], **fields)[0] == 200
