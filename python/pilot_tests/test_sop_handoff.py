"""Signed invitation and stage handovers use supervisor access, never grant it."""

import json
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.lean_procedures import SaveProcedure
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import CONTEXT, procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_routing import ROUTE, policy
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401

DRAFT = dict(procedure_id="INS-10")
INVITE = dict(contributors=[OPERATOR.sid], note="Look at the clamp clearance.", ordered=True)
ORDER = sorted([OPERATOR.sid, OTHER], reverse=True)


def content(**kwargs):
    return procedure(translations=[], signoffs=2, **kwargs).model_dump(mode="json")


@pytest.mark.parametrize(
    ("approvers", "handoff"),
    [([], INVITE), (ORDER, INVITE | {"contributors": [OTHER, OTHER]}), (ORDER, {"note": "orphan"})],
)
def test_only_named_stages_and_meaningful_invitations(approvers, handoff):
    save_body = SaveProcedure(
        expected_context=CONTEXT,
        expected_revision="0",
        expected_status=None,
        content=procedure(signoffs=2),
        approvers=tuple(ORDER),
    ).model_dump(mode="json")
    assert "handoff" not in save_body
    with pytest.raises(ValidationError):
        SaveProcedure.model_validate_json(json.dumps(save_body | dict(approvers=approvers, handoff=handoff)))


def test_contributors_and_ordered_approval_are_supervisor_only_and_safe_to_replay(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OPERATOR.sid, OTHER])
    first, second = ORDER
    key = str(uuid4())
    args = dict(approvers=ORDER, handoff=INVITE, command=key)
    saved = save(call, content(), **args)
    assert saved[0] == 200 and saved == save(call, content(), **args)
    assert call("procedures", OPERATOR.sid, show="contributing")[1]["items"][0]["revision"] == "1"
    assert not call("procedures", OTHER, show="contributing")[1]["items"]
    assert not call("procedures", second, show="mine")[1]["items"]
    assert call("procedures", first, show="mine")[1]["items"]
    detail = call("procedure", OPERATOR.sid, **DRAFT)[1]
    assert [p["sid"] for p in detail["approvers"]] == ORDER
    assert detail["handoff"]["contributors"][0]["sid"] == OPERATOR.sid
    assert detail["handoff"]["ordered"] and detail["handoff"]["note"] == INVITE["note"]
    assert "handoff" not in detail["content"]
    assert review(call, second) == (409, {"error": "sop_stage"})
    assert review(call, second, decision="return", reviewed_languages=[]) == (409, {"error": "sop_stage"})
    first_key = str(uuid4())
    signed = review(call, first, command=first_key)
    assert signed[1]["outcome"] == "reviewing"
    assert signed == review(call, first, command=first_key)
    assert not call("procedures", first, show="mine")[1]["items"]
    assert call("procedures", second, show="mine")[1]["items"]
    assert review(call, second)[1]["outcome"] == "approved"
    assert not call("procedures", OPERATOR.sid, show="contributing")[1]["items"]
    enable("procedures", members=[OTHER])
    assert call("procedures", OPERATOR.sid, show="contributing")[0] == 409
    reader = call("procedure", OPERATOR.sid, **DRAFT)[1]
    assert reader["current"]["revision"] == "1"
    assert INVITE["note"] not in str(reader) and "handoff" not in reader
    assert not any(row.get("writer") for row in reader["history"])


def test_contributor_revision_is_explicit_and_resets_prior_signatures(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    before = dict(approvers=[ADMIN.sid, OTHER], handoff=INVITE)
    assert save(call, content(), **before) == (409, {"error": "sop_team"})
    enable("procedures", supervisors=[OPERATOR.sid, OTHER])
    assert save(call, content(), **before)[0] == 200
    assert review(call)[1]["outcome"] == "reviewing"
    updated = dict(content=content(title="Inspect the other side"), expected_status="reviewing", expected_revision="1")
    assert call("save-procedure", OPERATOR.sid, **updated) == (409, {"error": "sop_team"})
    assert call("save-procedure", OPERATOR.sid, **updated, handoff={})[0] == 200
    assert call("save-procedure", **updated, handoff={})[1]["error"] == "stale_lean"
    assert review(call, OTHER)[1]["error"] == "stale_lean"
    assert not call("procedures", OPERATOR.sid, show="contributing")[1]["items"]
    detail = call("procedure", revision="2", **DRAFT)[1]
    assert [r["writer"] for r in detail["history"]] == ["Jules", "River"]
    assert not detail.get("handoff") and not detail["reviews"]
    assert call("procedure", revision="1", **DRAFT)[1]["handoff"]["note"] == INVITE["note"]
    assert (
        review(call, OPERATOR.sid, revision="2", decision="withdraw", reviewed_languages=[])[1]["outcome"] == "returned"
    )


def test_first_signature_does_not_authorize_a_now_disabled_reviewer(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    assert save(call, content(), approvers=[OTHER, OPERATOR.sid], handoff=INVITE)[0] == 200
    assert review(call, OTHER)[1]["outcome"] == "reviewing"
    enable("procedures", members=[OTHER], supervisors=[OPERATOR.sid])
    detail = call("procedure", OPERATOR.sid, **DRAFT)[1]
    assert detail["handoff"]["unavailable"] == [OTHER]
    assert review(call, OPERATOR.sid) == (409, {"error": "sop_approver"})
    assert review(call, decision="withdraw", reviewed_languages=[])[1]["outcome"] == "returned"
    assert not call("procedures", OPERATOR.sid, show="contributing")[1]["items"]


def test_independent_rule_covers_people_who_actually_saved_the_open_draft(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OPERATOR.sid, OTHER])
    assert policy(call, ROUTE | {"required": []})[0] == 200
    data = procedure(tags=["Metrology"], translations=[]).model_dump(mode="json")
    handoff = dict(contributors=[OPERATOR.sid], note="Verify the coupling")
    assert save(call, data, handoff=handoff)[0] == 200
    revised = dict(content=data, expected_revision="1", expected_status="draft", handoff={})
    assert call("save-procedure", OPERATOR.sid, **revised, approvers=[ADMIN.sid])[1]["error"] == "sop_author"
    assert call("save-procedure", OPERATOR.sid, **revised)[0] == 200
    assert review(call, revision="2")[1]["error"] == "sop_author"
    assert review(call, OTHER, revision="2")[1]["outcome"] == "approved"
    assert save(call, data, previous="2", sid=OTHER, approvers=[ADMIN.sid])[0] == 200
    assert review(call, revision="3")[1]["outcome"] == "approved"


def test_order_only_upgrade_keeps_invitations_and_rejects_orphan_notes(lean, policies, policy_instance):  # noqa: F811
    from psycopg.errors import CheckViolation

    from book_builder.service.sop_handoff_schema import has_optional_note, install_sop_handoff

    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    owner = policies[-1]
    role = f"pilot_runtime_{policy_instance.instance_id.hex}"
    assert has_optional_note(owner)
    assert save(call, content(), approvers=ORDER, handoff=INVITE)[0] == 200
    owner.execute(
        "ALTER TABLE companion_service.sop_handoffs DROP CONSTRAINT sop_handoffs_optional_note, "
        "ADD CONSTRAINT sop_handoffs_check CHECK (cardinality(contributors)>0 AND length(note) BETWEEN 1 AND 1200)"
    )
    assert not has_optional_note(owner)
    standalone = dict(approvers=ORDER, handoff={"ordered": True})
    next_item = content(procedure_id="ORDER-ONLY")
    assert save(call, next_item, **standalone) == (409, {"error": "sop_team"})
    assert install_sop_handoff(owner, role)
    assert not install_sop_handoff(owner, role)
    assert call("procedure", **DRAFT)[1]["handoff"]["note"] == INVITE["note"]
    assert save(call, next_item, **standalone)[0] == 200
    view = call("procedure", procedure_id="ORDER-ONLY")[1]
    assert view["handoff"] == {"ordered": True, "contributors": [], "note": None, "unavailable": []}
    assert [p["sid"] for p in view["approvers"]] == ORDER
    assert review(call, ORDER[1], procedure_id="ORDER-ONLY") == (409, {"error": "sop_stage"})
    assert review(call, ORDER[0], procedure_id="ORDER-ONLY")[1]["outcome"] == "reviewing"
    assert review(call, ORDER[1], procedure_id="ORDER-ONLY")[1]["outcome"] == "approved"
    assert save(call, content(procedure_id="UNADDRESSED"))[0] == 200
    with pytest.raises(CheckViolation), owner.transaction():
        owner.execute(
            "INSERT INTO companion_service.sop_handoffs(procedure_id,revision,contributors,note,stages) "
            "VALUES ('UNADDRESSED',1,'{}','Please check',%s)",
            (ORDER,),
        )
