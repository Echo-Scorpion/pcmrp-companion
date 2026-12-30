"""Accountability is reviewed per revision. It does not change who wrote or signed it."""

import json
from uuid import uuid4

from book_builder.service.lean_procedures import SaveProcedure
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_matrix_values import CONTEXT
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure, draft
from pilot_tests.test_source_publication import store  # noqa: F401

KEY = "INS-10"
OWNER = {"sid": OTHER}
CLEAR = {"sid": None}
DENIED = (409, {"error": "sop_owner"})


def test_old_draft_omits_the_new_member_and_clear_is_explicit():
    body = dict(**CONTEXT, expected_status=None, expected_revision="0", content=draft(KEY, None))
    before = SaveProcedure.model_validate_json(json.dumps(body)).model_dump_json()
    assert "accountable_owner" not in before
    hidden = SaveProcedure.model_validate_json(json.dumps(body | {"accountable_owner": None})).model_dump_json()
    assert hidden == before
    explicit = SaveProcedure.model_validate_json(json.dumps(body | {"accountable_owner": CLEAR})).model_dump_json()
    assert json.loads(explicit)["accountable_owner"] == CLEAR


def test_named_author_reviewer_and_owner_are_independent_and_versioned(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    content = draft(KEY, None)
    key = str(uuid4())
    command = dict(command=key, approvers=[OPERATOR.sid], accountable_owner=OWNER)
    first = save(call, content, **command)
    assert first[0] == 200 and first[1]["outcome"] == "draft"
    assert save(call, content, **command) == first
    assert save(call, content, **(command | {"accountable_owner": CLEAR})) == (409, {"error": "changed_command"})
    initial = call("procedure", procedure_id=KEY, revision="1")[1]
    assert initial["accountable_owner"]["sid"] == OTHER
    assert initial["owner_action"] == "set" and "owner_sid" not in str(initial["content"])
    assert initial["author"] == ADMIN.sid and [item["sid"] for item in initial["approvers"]] == [OPERATOR.sid]
    assert review(call, OTHER) == (409, {"error": "sop_approver"})
    assert review(call, OPERATOR.sid)[1]["outcome"] == "approved"
    assert save(call, content, "1")[0] == 200
    second = call("procedure", procedure_id=KEY, revision="2")[1]
    assert second["owner_action"] == "inherit" and second["accountable_owner"] == initial["accountable_owner"]
    assert review(call, revision="2")[1]["outcome"] == "approved"
    assert save(call, content, "2", accountable_owner=CLEAR)[0] == 200
    third = call("procedure", procedure_id=KEY, revision="3")[1]
    assert third["owner_action"] == "clear" and "accountable_owner" not in third
    assert review(call, revision="3")[1]["outcome"] == "approved"
    old = call("procedure", procedure_id=KEY, revision="1")[1]
    assert old["owner_action"] == "set" and old["accountable_owner"] == initial["accountable_owner"]
    assert old["reviews"][0]["reviewer"] == OPERATOR.sid
    assert [row.get("owner_name") for row in old["history"]] == [
        None,
        initial["accountable_owner"]["name"],
        initial["accountable_owner"]["name"],
    ]


def test_only_the_current_visible_revision_matches_owner_and_no_operator_can_probe_it(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    assert save(call, draft(KEY, None), accountable_owner=OWNER)[0] == 200
    assert review(call)[0] == 200
    name = call("procedure", procedure_id=KEY)[1]["accountable_owner"]["name"]
    assert name
    query = dict(finder=True, owned_by=name.lower(), show="approved")
    match = call("procedures", **query)[1]["items"]
    assert [row["owner_name"] for row in match] == [name]
    assert call("procedures", OPERATOR.sid, **query) == (409, {"error": "lean_missing"})
    assert "owner_name" not in call("procedures", OPERATOR.sid, finder=True)[1]["items"][0]
    visible = call("procedure", OPERATOR.sid, procedure_id=KEY)[1]
    assert "accountable_owner" not in visible and "owner_action" not in visible and "owner_name" not in str(visible)
    assert save(call, draft(KEY, None), "1", accountable_owner=CLEAR)[0] == 200
    assert call("procedures", **query)[1]["items"] == match
    assert not call("procedures", finder=True, owned_by=name, show="draft")[1]["items"]
    assert review(call, revision="2")[0] == 200
    assert not call("procedures", **query)[1]["items"]


def test_owner_needs_live_supervision_and_destination_access_through_approval(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    configure(call, NORTH, SOUTH)
    assert save(call, draft(KEY, "South"), accountable_owner=OWNER) == DENIED
    assert save(call, draft(KEY, "North"), accountable_owner={"sid": OPERATOR.sid}) == DENIED
    assert save(call, draft(KEY, "North"), accountable_owner=OWNER)[0] == 200
    configure(call, NORTH | {"supervisors": []}, SOUTH)
    assert review(call) == DENIED
    # Returning a draft and fixing the assignment must remain possible.
    assert review(call, decision="return", reviewed_languages=[])[0] == 200
    assert (
        call("save-procedure", content=draft(KEY, "North"), expected_revision="1", expected_status="returned") == DENIED
    )
    assert (
        call(
            "save-procedure",
            content=draft(KEY, "North"),
            expected_revision="1",
            expected_status="returned",
            accountable_owner=CLEAR,
        )[0]
        == 200
    )
    assert review(call, revision="2")[1]["outcome"] == "approved"
