"""A retired instruction keeps proof but no longer grants work authority."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import link
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_sop_rules import visual_content
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401

READ = "sop-lifecycle"
WRITE = "sop-set-archived"
KEY = {"procedure_id": "INS-10"}
FIRST = KEY | {"revision": "1"}
RETIRED = FIRST | {"expected_version": "0", "archived": True, "reason": "Fixture out of service"}
RESTORED = FIRST | {"expected_version": "1", "archived": False, "reason": "Fixture released again"}
WORK = FIRST | {"expected_current": "1", "language": "en", "job": "J55", "operation": "Test"}


def detail(call):
    status, response = call(READ, **KEY)
    assert status == 200
    [current] = response["items"]
    return current


def test_retirement_withdraws_the_signed_reference_and_preserves_reviewed_content_on_restore(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    before = call("procedure", **KEY)[1]
    original = detail(call)
    assert not original["archived"] and original["version"] == "0" and not original["blockers"]
    assert call(READ)[1]["items"] == []
    for path, request in ((READ, {}), (READ, KEY), (WRITE, RETIRED)):
        with pytest.raises(Forbidden):
            call(path, OPERATOR.sid, **request)

    command = str(uuid4())
    first = call(WRITE, command=command, **RETIRED)
    assert first[0] == 200
    assert first[1]["reference"] == "INS-10" and first[1]["revision"] == "1"
    assert call(WRITE, command=command, **RETIRED) == first
    assert call(WRITE, command=command, **(RETIRED | {"reason": "Other"})) == (409, {"error": "changed_command"})
    assert call(WRITE, **RETIRED)[0] == 409
    assert call(WRITE, **(RESTORED | {"expected_version": "0"}))[0] == 409

    archived = detail(call)
    assert archived["archived"] and archived["reason"] == RETIRED["reason"]
    assert archived["decided_by"] and archived["decided_at"] and archived["version"] == "1"
    assert call(READ, search="ins-10")[1]["items"] == [archived]
    assert call(READ, search="other")[1]["items"] == []
    for sid in (OPERATOR.sid, ADMIN.sid):
        for params in ({}, {"show": "approved", "directory": True}, {"finder": True, "search": "INS-10"}):
            assert call("procedures", sid, **params)[1]["items"] == []
        for args in (KEY, FIRST):
            assert call("procedure", sid, **args)[0] == 409
        assert call("sop-start", sid, **WORK)[0] == 409
    assert call("sop-word", **FIRST, language="en", expected_current="1", held=False)[0] == 409
    for expected in ("0", "1"):
        assert save(call, before["content"], expected)[0] == 409
    assert call(WRITE, **RESTORED)[1]["revision"] == "2"
    assert call(WRITE, command=command, **RETIRED) == first
    assert not detail(call)["archived"]
    assert call(READ)[1]["items"] == []
    assert not call(READ, **KEY)[1]["items"][0]["archived"]
    after = call("procedure", **KEY)[1]
    for field in ("content", "selected", "reviews", "grid", "raised_on"):
        assert after[field] == before[field]
    assert call("procedure", OPERATOR.sid, **KEY)[1]["content"] == before["content"]
    assert call("sop-start", OPERATOR.sid, **WORK)[0] == 200


def test_retirement_blocks_a_new_dependency_even_after_the_preview(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    assert not detail(call)["blockers"]
    parent = procedure(procedure_id="SETUP", steps=[visual_content(media=[], link=FIRST)], translations=[])
    assert save(call, parent.model_dump(mode="json"))[0] == 200
    assert "parent" in detail(call)["blockers"]
    assert call(WRITE, **RETIRED)[0] == 409
    assert review(call, procedure_id="SETUP")[1]["outcome"] == "approved"
    assert call(WRITE, **RETIRED)[0] == 409
    assert call(WRITE, **(RETIRED | {"procedure_id": "SETUP"}))[0] == 200
    assert call(WRITE, **RETIRED)[0] == 200
    # An archived child cannot be reintroduced through a restored parent.
    assert call(WRITE, **(RESTORED | {"procedure_id": "SETUP"}))[0] == 409
    assert call(WRITE, **RESTORED)[0] == 200
    assert call(WRITE, **(RESTORED | {"procedure_id": "SETUP"}))[0] == 200


def test_archive_keeps_exact_delivery_receipts_but_refuses_new_saves(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    content = procedure().model_dump(mode="json")
    draft, approval = str(uuid4()), str(uuid4())
    created = save(call, content, command=draft)
    assert created[0] == 200
    accepted = review(call, reviewed_languages=["en", "es"], command=approval)
    assert accepted[0] == 200
    assert call(WRITE, **RETIRED)[0] == 200
    assert save(call, content, command=draft) == created
    assert review(call, reviewed_languages=["en", "es"], command=approval) == accepted
    assert save(call, content, "1")[0] == 409
    assert review(call, reviewed_languages=["en", "es"])[0] == 409
    assert save(call, content | {"title": "Changed"}, command=draft) == (409, {"error": "changed_command"})
    assert detail(call)["archived"]


def test_archive_is_blocked_by_unsubmitted_work_and_an_open_task(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    assert call("sop-start", OPERATOR.sid, **WORK)[0] == 200
    assert "run" in detail(call)["blockers"]
    assert call(WRITE, **RETIRED)[0] == 409
    link(
        call,
        dict(
            **FIRST,
            worker_sid=OPERATOR.sid,
            station="Inspection",
            schedule={"first_on": datetime.now(UTC).date().isoformat(), "due_time": "23:59", "zone": "UTC"},
            instruction="Check the setup.",
        ),
    )
    assert "task" in detail(call)["blockers"]
    assert call(WRITE, **RETIRED)[0] == 409


def test_unapproved_draft_and_stale_review_prevent_retirement(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    content = procedure(title="New gauge position").model_dump(mode="json")
    assert save(call, content, "1")[0] == 200
    assert "review" in detail(call)["blockers"]
    assert call(WRITE, **RETIRED)[0] == 409
    assert review(call, revision="2", reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
    assert call(WRITE, **RETIRED)[0] == 409
    assert call(WRITE, **(RETIRED | {"revision": "2"}))[0] == 200
