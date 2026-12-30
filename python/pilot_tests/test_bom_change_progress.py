"""A bulk decision, a Preliminary save and a verified ECN are different milestones."""

# ruff: noqa: F811
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_applied_parent_follows_its_own_ecn_after_a_later_preliminary(engineering, policies, workspace):
    publish(policies, quantity=2)
    root = detail(engineering, "ROOT")
    candidate = change(root)
    candidate["lines"][0]["quantity"] = 3.5
    staged = result(
        workspace(
            "stage",
            write=True,
            kind="import",
            parents=[candidate],
            reason="Engineering update",
            effective_date="2026-01-01",
        )
    )
    key = staged["proposal_id"]

    def current():
        return result(workspace("proposals", parent_part_number="ROOT"))["rows"][0]

    assert current()["parent_progress"][0]["status"] == "staged"
    result(workspace("apply", write=True, proposal_id=key, reason="Reviewed", accept_warnings=True))
    record = current()
    assert [entry["reason"] for entry in record["decisions"]] == ["Engineering update", "Reviewed"]
    assert record["parent_progress"][0]["status"] == "preliminary"
    request = dict(
        parent_part_number="ROOT",
        expected_revision=1,
        source_revision="R1",
        source_fingerprint=root["source_fingerprint"],
        reason="Usage correction",
        effective_date="2026-01-01",
    )
    result(workspace("submit", write=True, **request))
    first = result(workspace("ecn_queue"))["rows"][0]["proposal_id"]
    progress = current()["parent_progress"][0]
    assert progress["status"] == "submitted" and progress["submission_id"] == first
    result(workspace("approve", write=True, submission_id=first, **request))
    assert current()["parent_progress"][0]["status"] == "approved"
    publish(policies, quantity=3.5, stock=1, captured_now=True)
    request["source_fingerprint"] = detail(engineering, "ROOT")["source_fingerprint"]
    assert result(workspace("verify", write=True, **request))["status"] == "verified"
    assert current()["parent_progress"][0]["status"] == "verified"
    result(workspace("retire_bom", write=True, **request))
    result(workspace("recall_bom", write=True, **request))
    recalled = current()["parent_progress"][0]
    assert recalled["verified_at"] and recalled["submission_id"] == first
    assert workspace("reverse", write=True, proposal_id=key, reason="Recall is not undo")[0] == 409
    newer = change(detail(engineering, "ROOT"))
    newer["lines"][0]["quantity"] = 5
    assert engineering("save", newer)[0] == 200
    result(workspace("submit", write=True, **(request | {"expected_revision": 2})))
    progress = current()["parent_progress"][0]
    assert progress["status"] == "preliminary" and progress["verified_at"] and progress["submission_id"] == first
    assert progress["diverged"] and progress["later_revision"] == 2 and progress["later_status"] == "submitted"
    assert progress["later_submission_id"] != first
    assert workspace("reverse", write=True, proposal_id=key, reason="Mistaken reversal")[0] == 409


def test_reversing_a_preliminary_retains_the_decisions_and_source_coordinates(engineering, policies, workspace):
    publish(policies, quantity=2)
    candidate = change(detail(engineering, "ROOT"))
    candidate["lines"][0]["quantity"] = 4
    key = result(
        workspace("stage", write=True, kind="import", parents=[candidate], reason="Try", effective_date="2026-12-01")
    )["proposal_id"]
    result(workspace("apply", write=True, proposal_id=key, reason="Check", accept_warnings=True))
    result(workspace("reverse", write=True, proposal_id=key, reason="Wrong item"))
    record = result(workspace("proposals"))["rows"][0]
    progress = record["parent_progress"][0]
    assert progress["status"] == "preliminary" and progress["reversed_revision"] == 2
    assert progress["applied_revision"] == 1 and progress["source_revision"] == "R1"
    assert [d["reason"] for d in record["decisions"]] == ["Try", "Check", "Wrong item"]
    assert all(d["actor"] and d["at"] for d in record["decisions"])


def test_returned_applied_revision_exposes_the_original_question_alongside_the_new_submission(
    engineering, policies, workspace
):
    publish(policies, quantity=2)
    root = detail(engineering, "ROOT")
    candidate = change(root)
    candidate["lines"][0]["quantity"] = 4
    key = result(
        workspace("stage", write=True, kind="import", parents=[candidate], reason="Try", effective_date="2026-12-01")
    )["proposal_id"]
    result(workspace("apply", write=True, proposal_id=key, reason="Check", accept_warnings=True))
    target = dict(
        parent_part_number="ROOT",
        expected_revision=1,
        source_revision="R1",
        source_fingerprint=root["source_fingerprint"],
        reason="Verify count",
    )
    result(workspace("submit", write=True, **target, effective_date="2026-12-01"))
    original = result(workspace("ecn_queue"))["rows"][0]["proposal_id"]
    result(
        workspace(
            "return_bom",
            write=True,
            **target,
            submission_id=original,
            corrections=[dict(field="quantity", line_id=candidate["lines"][0]["line_id"], note="Compare jig")],
        )
    )
    assert workspace("reverse", write=True, proposal_id=key, reason="Outstanding correction")[0] == 409
    edit = change(detail(engineering, "ROOT"))
    edit["lines"][0]["quantity"] = 3
    assert engineering("save", edit)[0] == 200
    result(workspace("submit", write=True, **(target | dict(expected_revision=2)), effective_date="2026-12-01"))
    newer = result(workspace("ecn_queue"))["rows"][0]["proposal_id"]
    row = result(workspace("proposals"))["rows"][0]["parent_progress"][0]
    assert row["status"] == "returned" and row["submission_id"] == original
    assert row["returned"]["reason"] == "Verify count"
    correction = row["returned"]["corrections"][0]
    assert correction["note"] == "Compare jig" and correction["original"]["value"] == "4"
    assert row["later_submission_id"] == newer and row["later_source_revision"] == "R1"
    assert newer != original and row["diverged"] and row["later_status"] == "submitted"
