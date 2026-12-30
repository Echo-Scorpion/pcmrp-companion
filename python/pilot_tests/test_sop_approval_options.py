"""Procedure approval alternatives through signed, synthetic service requests."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401

SCOPE = {"procedure_id": "INS-10", "tags": ["Inspection"]}
ANY = {"name": "Quality", "tags": ["Inspection"], "required": [OTHER, OPERATOR.sid], "mode": "any"}


def set_policy(call, **policy):
    assert call("sop-set-access", **proposal(call, policy), reviewed_approval=True)[0] == 200


def draft(**changes):
    return procedure(**(SCOPE | {"translations": []} | changes)).model_dump(mode="json")


def plan(call, **changes):
    return call("sop-reviewers", scope=SCOPE | changes)[1]["route"]


def test_one_authorized_alternate_releases_once_and_access_loss_is_live(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    change = proposal(call, {"routes": [ANY]})
    assert call("sop-set-access", **change) == (409, {"error": "sop_access_changed"})
    assert call("sop-set-access", **change, reviewed_approval=True)[0] == 200
    route = plan(call)
    assert set(route["candidates"]) == {OTHER, OPERATOR.sid}
    assert save(call, draft()) == (409, {"error": "sop_route"})
    assert save(call, draft(), pool_preview="f" * 64) == (409, {"error": "sop_route"})
    assert save(call, draft(), pool_preview=route["pool_preview"])[1]["outcome"] == "draft"
    for reviewer in [OTHER, OPERATOR.sid]:
        assert len(call("procedures", reviewer, show="mine")[1]["items"]) == 1
    assert not call("procedures", show="mine")[1]["items"]
    assert review(call) == (409, {"error": "sop_approver"})
    enable("procedures", members=[OTHER], supervisors=[OPERATOR.sid])
    with pytest.raises(Forbidden):
        review(call, OTHER)
    detail = call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]
    assert detail["review_pool"] and detail["approval_plan"]["candidates"] == [OPERATOR.sid]
    key = str(uuid4())
    done = review(call, OPERATOR.sid, command=key)
    assert done[1]["outcome"] == "approved" and review(call, OPERATOR.sid, command=key) == done
    assert review(call, OPERATOR.sid) == (409, {"error": "stale_lean"})
    public = call("procedure", OTHER, procedure_id="INS-10")[1]
    assert not {"approvers", "approval_plan", "review_pool", "_approval"}.intersection(public)
    assert "_approval" not in public["selected"] and not public["reviews"]
    enable("procedures", members=[OTHER], supervisors=[])
    with pytest.raises(Forbidden):
        review(call, OPERATOR.sid, command=key)


def test_all_plus_any_requires_distinct_signatures_and_preserves_the_saved_pool(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    mandatory = {"name": "Inspection", "tags": ["Inspection"], "required": [OTHER]}
    set_policy(call, routes=[ANY, mandatory])
    assert plan(call)["candidates"] == [OTHER]
    pool = plan(call, signoffs=2)
    assert set(pool["candidates"]) == {OTHER, OPERATOR.sid}
    assert save(call, draft(signoffs=2), pool_preview=plan(call)["pool_preview"]) == (409, {"error": "sop_route"})
    assert save(call, draft(signoffs=2), pool_preview=pool["pool_preview"])[0] == 200
    assert review(call, OPERATOR.sid)[1]["outcome"] == "reviewing"
    set_policy(call, routes=[])
    detail = call("procedure", procedure_id="INS-10")[1]
    assert detail["approval_plan"]["candidates"] == [OTHER]
    assert review(call) == (409, {"error": "sop_approver"})
    assert review(call, OTHER)[1]["outcome"] == "approved"


def test_policy_switches_hold_unnamed_drafts_and_never_approve_automatically(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call)
    set_policy(call, require_tags=True, hold_unassigned=True)
    assert save(call, draft(tags=[]), "1") == (409, {"error": "sop_tags"})
    assert save(call, draft(), "1")[1]["outcome"] == "draft"
    assert review(call, OTHER, revision="2") == (409, {"error": "sop_unassigned"})
    assert not call("procedures", OTHER, show="mine")[1]["items"]
    assert call("procedures", OTHER, show="unassigned")[1]["items"][0]["revision"] == "2"
    assert call("procedures", OPERATOR.sid, show="unassigned") == (409, {"error": "lean_missing"})
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]["selected"]["revision"] == "1"
    removal = proposal(call, {})
    assert call("sop-set-access", **removal) == (409, {"error": "sop_access_changed"})
    assert call("sop-set-access", **removal, reviewed_approval=True)[0] == 200
    assert not call("procedures", OTHER, show="mine")[1]["items"]
    assert review(call, OTHER, revision="2") == (409, {"error": "sop_unassigned"})
    assert (
        call("save-procedure", content=draft(), expected_revision="2", expected_status="draft", approvers=[OTHER])[0]
        == 200
    )
    assert review(call, OTHER, revision="3")[1]["outcome"] == "approved"


def test_new_tag_rule_rechecks_older_draft_and_return_note_is_addressed_to_author(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    assert save(call, draft(tags=[]), approvers=[OTHER])[0] == 200
    set_policy(call, require_tags=True)
    assert review(call, OTHER) == (409, {"error": "sop_tags"})
    note = "Identify the gauge and add the inspection tag."
    assert review(call, OTHER, decision="return", reviewed_languages=[], note=note)[1]["outcome"] == "returned"
    items = call("procedures", show="returned_to_me")[1]
    assert items["returned_to_me"] == 1 and items["items"][0]["return_note"] == note
    assert not call("procedures", OTHER, show="returned_to_me")[1]["items"]
    assert "return_note" not in call("procedures", OTHER, show="returned")[1]["items"][0]
    assert call("procedures", OPERATOR.sid, show="returned_to_me") == (409, {"error": "lean_missing"})
    assert (
        call("save-procedure", content=draft(), expected_revision="1", expected_status="returned", approvers=[OTHER])[0]
        == 200
    )
    assert not call("procedures", show="returned_to_me")[1]["items"]
    assert review(call, revision="2", decision="withdraw", reviewed_languages=[])[1]["outcome"] == "returned"
    assert not call("procedures", show="returned_to_me")[1]["items"]


def test_changed_reviewers_cannot_use_an_old_preview_or_add_themselves_to_saved_drafts(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    set_policy(call, routes=[ANY])
    previous = plan(call)["pool_preview"]
    changed = ANY | {"required": [OTHER, ADMIN.sid]}
    set_policy(call, routes=[changed])
    assert save(call, draft(), pool_preview=previous) == (409, {"error": "sop_route"})
    current = plan(call)
    assert current["candidates"] == [OTHER]
    assert save(call, draft(), pool_preview=current["pool_preview"])[0] == 200
    set_policy(call, routes=[ANY])
    assert review(call, OPERATOR.sid) == (409, {"error": "sop_approver"})
    assert review(call, OTHER)[1]["outcome"] == "approved"


def test_approvals_count_tracks_roles_stages_and_latest_revision_before_filters(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    ordered = dict(approvers=[OTHER, OPERATOR.sid], handoff={"ordered": True})
    assert save(call, draft(signoffs=2), **ordered)[0] == 200
    assert call("procedures", OTHER, search="no matches")[1]["awaiting_me"] == 1
    assert not call("procedures", OPERATOR.sid)[1].get("awaiting_me")
    assert review(call, OTHER)[1]["outcome"] == "reviewing"
    assert not call("procedures", OTHER)[1].get("awaiting_me")
    assert call("procedures", OPERATOR.sid, show="mine")[1]["awaiting_me"] == 1
    enable("procedures", members=[OTHER], supervisors=[OPERATOR.sid])
    assert not call("procedures", OPERATOR.sid)[1].get("awaiting_me")
    assert not call("procedures", OPERATOR.sid, show="mine")[1]["items"]
    assert not call("procedures", OTHER)[1].get("awaiting_me")
    info = call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]
    assert info["approval_plan"]["unavailable"] == [OTHER]
    new = dict(
        content=draft(), expected_revision="1", expected_status="reviewing", handoff={}, approvers=[OPERATOR.sid]
    )
    assert call("save-procedure", **new)[0] == 200
    pending = call("procedures", OPERATOR.sid, show="mine")[1]
    assert pending["awaiting_me"] == 1 and [item["revision"] for item in pending["items"]] == ["2"]
    assert review(call, OPERATOR.sid, revision="2")[1]["outcome"] == "approved"
    assert not call("procedures", OPERATOR.sid)[1].get("awaiting_me")
