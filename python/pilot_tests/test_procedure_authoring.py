"""Authoring choices are suggestions. Existing identities and review checks stay authoritative."""

# ruff: noqa: F401, F811
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_occurrence_review import review, selected
from pilot_tests.test_bom_workspace import workspace
from pilot_tests.test_engineering_bom import detail, engineering
from pilot_tests.test_inventory_admission import admitted, signing_key
from pilot_tests.test_inventory_api import context, operations
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, lean_release, publish
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies
from pilot_tests.test_service_users import users
from pilot_tests.test_source_publication import store


def draft(call, number, **changes):
    return call(
        "save-procedure",
        expected_revision="0",
        expected_status=None,
        content=procedure(procedure_id=number, **changes).model_dump(mode="json"),
    )


def test_suggest_next_separate_number_and_keep_stale_saves_from_overwriting_a_draft(lean):
    call, enable = lean
    enable("procedures")

    def next_number():
        return call("sop-reviewers")[1]["next_code"]

    assert next_number() == next_number() == "SOP-000001"
    assert draft(call, "DOC-000032")[0] == 200
    assert draft(call, "INS-10")[0] == 200
    assert next_number() == "SOP-000001"
    assert draft(call, "SOP-000001")[0] == 200
    assert draft(call, "SOP-000001", title="Lost edit") == (409, {"error": "stale_lean"})
    assert call("procedure", procedure_id="SOP-000001")[1]["content"]["title"] == "Check left hole"
    assert next_number() == "SOP-000002"
    assert draft(call, "SOP-000017")[0] == 200
    assert next_number() == "SOP-000018"
    with pytest.raises(Forbidden):
        call("sop-reviewers", OPERATOR.sid)


def test_approval_note_optional_without_losing_signature_checks_or_return_reasons(lean):
    call, enable = lean
    enable("procedures")
    assert draft(call, "SOP-000003")[0] == 200
    target = dict(procedure_id="SOP-000003", revision="1")
    assert call("procedure", **target)[1]["allow_blank_approval"] is True
    for decision in ("withdraw", "return"):
        with pytest.raises(Rejected):
            call("review-procedure", **target, decision=decision, reviewed_languages=[], note="  ")
    assert call("review-procedure", **target, decision="approve", reviewed_languages=["en"], note="") == (
        409,
        {"error": "lean_check"},
    )
    cmd = str(uuid4())
    receipt = call("review-procedure", **target, command=cmd, decision="approve", reviewed_languages=["en", "es"])
    assert receipt[1]["outcome"] == "approved"
    assert (
        call("review-procedure", **target, command=cmd, decision="approve", reviewed_languages=["en", "es"]) == receipt
    )
    (review,) = call("procedure", **target)[1]["reviews"]
    assert review["note"] == "" and review["reviewer"] == ADMIN.sid and review["reviewed_at"]


def test_workstations_are_admin_choices_and_keep_custom_stations(lean, users, operations):
    call, enable = lean
    enable("procedures")
    send = users[0]

    def change(names, sid=ADMIN.sid, command=None):
        return send(
            "/users/configure-catalog",
            sid,
            command_id=command or str(uuid4()),
            body=dict(
                expected_context=context(operations, sid=sid),
                expected_revision="0",
                catalog="workstations",
                choices=names,
            ),
        )

    def choices():
        return send("/users/access", OPERATOR.sid, body={"include_systems": True})[1]["company_catalog"]["workstations"]

    assert choices() == dict(choices=[], revision="0")
    with pytest.raises(Forbidden):
        change(["Test"], OPERATOR.sid)
    for names in [["Milling", "milling "], [" "], ["a" * 97]]:
        with pytest.raises(Rejected):
            change(names)
    cmd = str(uuid4())
    result = change(["Bench 12", "Press"], command=cmd)
    assert result[0] == 200 and change(["Bench 12", "Press"], command=cmd) == result
    assert change(["Weld"]) == (409, {"error": "stale_catalog"})
    assert choices() == dict(revision="1", choices=["Bench 12", "Press"])
    assert draft(call, "INS-20", station="Legacy station")[0] == 200


def test_procedure_choices_filter_related_fields_and_dispatch_access(lean, lean_release):
    call, enable = lean
    enable("procedures")
    publish(call, operation="Polish", station="Bench 04", folder="Shop / Finishing")
    assert draft(call, "UNAPPROVED", operation="Polish private", station="Other station")[0] == 200

    def find(field, search="", sid=ADMIN.sid, **filters):
        return call("procedures", sid, show="approved", suggest=field, search=search, **filters)[1]["suggestions"]

    assert find("folder", "finish") == [{"value": "Shop / Finishing", "source": "procedure"}]
    assert find("station", "04") == [{"value": "Bench 04", "source": "procedure"}]
    assert find("operation", "oli", part_number="CLIP") == [
        {"value": "Polish", "part_number": "CLIP", "station": "Bench 04", "source": "procedure"}
    ]
    assert find("operation", "oli", part_number="COMP") == []
    assert find("operation", "private") == []
    with pytest.raises(Forbidden):
        find("station", sid=OPERATOR.sid)
    lean_release("Test work sequence", "Face", "Turn")
    assert find("operation", "tur", part_number="UTLN-TEST") == [
        {"value": "Turn", "part_number": "UTLN-TEST", "station": "Station 2", "source": "routing"}
    ]
    enable("dispatch", off=True)
    assert find("operation", "tur", part_number="UTLN-TEST") == []


def test_link_requires_access_matching_operation_part_and_an_exact_current_approval(lean, engineering, workspace):
    call, enable = lean
    enable("procedures")
    root = detail(engineering, "UTLN-TEST")
    scope = selected(root, root["source_lines"][0])
    viewed = review(workspace, scope)
    link = dict(
        scope=scope,
        expected_scope=viewed.scope_hash,
        operation="Inspect",
        procedure=True,
        instruction_id="INS-10",
        instruction_version="1",
        fallback="Check the fixture",
        reason="New SOP for this station",
    )

    def save(**updates):
        return workspace("link_instruction", write=True, **(link | updates))

    assert draft(call, "SOP-000044", part_number="COMP", operation="Inspect")[0] == 200
    assert save(instruction_id="SOP-000044")[0] == 409
    publish(call, part_number="ELSEWHERE", operation="Inspect")
    assert save()[0] == 409
    publish(call, "1", part_number="COMP", operation="Inspect")
    assert save(instruction_version="2", operation="Cut")[0] == 409
    assert save()[0] == 409
    assert not review(workspace, scope).instructions
    link.update(instruction_version="2")
    assert save()[0] == 200
    (bound,) = review(workspace, scope).instructions
    assert bound.procedure and bound.instruction_version == "2"
    publish(call, "2", part_number="COMP", operation="Inspect")
    assert review(workspace, scope).instructions[0].instruction_version == "2"
    assert save(previous_id=bound.link_id)[0] == 409
    enable("procedures", off=True)
    assert save(previous_id=bound.link_id, instruction_version="3")[0] == 409
    assert detail(engineering, "UTLN-TEST") == root
