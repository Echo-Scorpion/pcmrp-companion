"""Company review rules stay explicit, including the old copies and in-flight review decisions."""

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

ROUTE = dict(name="Inspection", folders=["SHOP/Gages"], tags=["Metrology"], required=[OTHER], independent=True)
SCOPE = dict(procedure_id="INS-10", folder="Shop / Gages / Bay B", tags=[])


def policy(call, *routes):
    return call("sop-set-access", **proposal(call, {"routes": list(routes)}))


def test_group_names_require_supervisors_and_reviewer_access_remains_separate(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER], supervisors=[OPERATOR.sid])
    with pytest.raises(Forbidden):
        call("sop-reviewers", OTHER, scope=SCOPE)
    info = call("sop-access")[1]
    assert {p["sid"] for p in info["reviewers"]} == {ADMIN.sid, OPERATOR.sid}
    assert call("sop-access", proposed={"routes": [ROUTE]}) == (409, {"error": "sop_approver"})
    enable("procedures", supervisors=[OPERATOR.sid, OTHER])
    second = dict(name="Inspection two", tags=["OTHER"], folders=["Shop"], required=[OPERATOR.sid], independent=False)
    assert policy(call, ROUTE, second)[0] == 200
    match = call("sop-reviewers", scope=SCOPE)[1]["route"]
    assert set(match["rules"]) == {"Inspection", "Inspection two"} and match["independent"]
    assert set(match["required"]) == {OTHER, OPERATOR.sid}
    first = procedure(**SCOPE, translations=[]).model_dump(mode="json")
    assert save(call, first, approvers=[OTHER]) == (409, {"error": "sop_route"})
    first["signoffs"] = 2
    assert save(call, first, approvers=[OTHER, ADMIN.sid]) == (409, {"error": "sop_route"})
    assert save(call, first, approvers=[OTHER, OPERATOR.sid])[0] == 200
    assert review(call, OTHER)[1]["outcome"] == "reviewing"
    assert review(call, OPERATOR.sid)[1]["outcome"] == "approved"
    assert call("procedure", OTHER, procedure_id="INS-10")[1]["current"]["revision"] == "1"
    # Renaming a protected folder in a revision cannot remove the company route.
    moved = first | {"folder": "Stores", "tags": []}
    assert save(call, moved, "1") == (409, {"error": "sop_route"})
    assert save(call, moved, "1", approvers=[OTHER, OPERATOR.sid])[0] == 200


def test_rule_change_blocks_any_old_signature_that_would_bypass_independence(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    first = procedure(translations=[], tags=["metrology"], signoffs=2).model_dump(mode="json")
    assert save(call, first)[0] == 200
    assert review(call)[1]["outcome"] == "reviewing"
    rules = {"routes": [{**ROUTE, "required": []}]}
    info = call("sop-access", proposed=rules)[1]["preview"]
    assert info["pending_review"] == 1
    assert policy(call, *rules["routes"])[0] == 200
    assert review(call, OTHER) == (409, {"error": "sop_author"})
    assert review(call, OTHER, decision="return", reviewed_languages=[])[1]["outcome"] == "returned"
    assert call("save-procedure", content=first, expected_status="returned", expected_revision="1")[0] == 200
    assert review(call, revision="2") == (409, {"error": "sop_author"})
    assert review(call, OTHER, revision="2")[1]["outcome"] == "reviewing"
    assert review(call, OPERATOR.sid, revision="2")[1]["outcome"] == "approved"


def test_only_author_can_pull_back_a_pending_draft_and_station_stays_on_prior_approval(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    publish(call)
    content = procedure(translations=[], signoffs=2).model_dump(mode="json")
    assert save(call, content, "1", approvers=[OTHER, OPERATOR.sid])[0] == 200
    assert review(call, OTHER, revision="2")[1]["outcome"] == "reviewing"
    action = dict(procedure_id="INS-10", revision="2", decision="withdraw", reviewed_languages=[], note="Wrong photo.")
    assert call("review-procedure", OPERATOR.sid, **action) == (409, {"error": "sop_author_only"})
    key = str(uuid4())
    saved = call("review-procedure", command=key, **action)
    assert saved[1]["outcome"] == "returned"
    assert call("review-procedure", command=key, **action) == saved
    assert call("review-procedure", **action) == (409, {"error": "stale_lean"})
    view = call("procedure", procedure_id="INS-10", revision="2")[1]
    assert view["current"]["revision"] == "1"
    assert [r["decision"] for r in view["reviews"]] == ["reviewing", "returned"]
    assert "Withdrawn" in view["reviews"][1]["note"] and "Wrong photo." in view["reviews"][1]["note"]
    assert review(call, OPERATOR.sid, revision="2") == (409, {"error": "stale_lean"})
    assert call("review-procedure", **(action | {"revision": "1"})) == (409, {"error": "stale_lean"})
