"""Signed correction alerts on the detached service, with a scripted private relay."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import lean_task_alerts as alerts
from book_builder.service import lean_task_delivery as delivery
from book_builder.service import lean_task_store, task_topic_schema
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.store import Forbidden
from pilot_tests.test_account_profile import FIRST, NEXT
from pilot_tests.test_controlled_service import crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, lean_release  # noqa: F401
from pilot_tests.test_private_mail import mailbox  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_approval_options import draft
from pilot_tests.test_sop_feedback import FEEDBACK, SHEET
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure
from pilot_tests.test_sop_sources import _approved
from pilot_tests.test_source_publication import store  # noqa: F401

OPT_IN = dict(scope="off", topics=[], author_feedback=True, expected_revision="0")
INBOX = dict(show="feedback_for_me", open_only=True)


def _count(call, sid):
    report = call("task-alerts", sid)[1]
    return report.get("author_feedback", {}).get("count")


def test_old_topic_save_keeps_the_exact_serialized_command_for_receipt_replay():
    command = (
        '{"expected_context":{"instance_id":"05e25226-78b1-4dc9-9926-561176bb6812",'
        '"actor_sid":"S-1-5-21-1-2-3-1001"},"expected_revision":"2","scope":"mine","topics":["returns"]}'
    )
    assert alerts.TaskAlertChange.model_validate_json(command).model_dump_json() == command


@pytest.mark.parametrize("interrupted", [False, True])
def test_old_desktop_topic_arrays_and_saves_keep_independent_author_consent(
    correction,
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    interrupted,
):
    call, _ = lean
    service, letters, _ = mailbox

    def previous_desktop():
        # The released desktop reads this shape before every save and rejects any new topic.
        status, data = call("task-alerts", OTHER, preview="mine")
        assert status == 200 and data["preview"] == "mine"
        assert [row["topic"] for row in data["available_topics"]] == ["approvals", "returns", "reviews"]
        assert "feedback" not in data["topics"]
        return data

    assert previous_desktop()["author_feedback"] == {"count": 1, "enabled": False}
    legacy = dict(scope="mine", topics=["returns"], expected_revision="0", command=str(uuid4()))
    saved = call("task-set-alerts", OTHER, **legacy)
    assert saved[0] == 200
    assert previous_desktop()["topics"] == ["returns"]
    assert delivery.dispatch_once(operations.users.store, service.tasks) == 0

    def opt_in(revision, enabled):
        body = dict(scope="mine", topics=["returns"], expected_revision=revision, author_feedback=enabled)
        assert call("task-set-alerts", OTHER, **body)[0] == 200

    opt_in("1", True)
    assert delivery.dispatch_once(operations.users.store, service.tasks) == 1
    assert previous_desktop()["author_feedback"]["enabled"]
    if interrupted:
        opt_in("2", False)
        opt_in("3", True)
    # The older editor has no feedback field, even when all its own choices are now off.
    old = previous_desktop()
    assert call("task-set-alerts", OTHER, scope="off", topics=[], expected_revision=old["revision"])[0] == 200
    current = previous_desktop()
    assert current["scope"] == "off" and not current["topics"]
    assert current["author_feedback"] == {"count": 1, "enabled": True}
    assert call("task-set-alerts", OTHER, **legacy) == saved
    assert service.run_one() and not service.run_one()
    assert [letter.message for letter in letters] == ([] if interrupted else [alerts.TOPIC_MESSAGE])


def test_feedback_upgrade_keeps_old_subscriptions_and_requires_both_guards(
    lean,  # noqa: F811
    policies,  # noqa: F811
):
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    assert call("task-set-alerts", OTHER, scope="mine", topics=["returns"], expected_revision="0")[0] == 200
    owner = policies[3]
    owner.execute("""
        ALTER TABLE companion_service.task_topic_choices
            DROP CONSTRAINT task_topic_choices_with_feedback,
            ADD CONSTRAINT task_topic_choices_topic_check CHECK (
                topic IN ('approvals','returns','reviews','training_due','training_expired'));
        ALTER TABLE companion_service.task_topic_items
            DROP CONSTRAINT task_topic_items_with_feedback,
            ADD CONSTRAINT task_topic_items_kind_check CHECK (
                kind IN ('approvals','returns','reviews','training_due','training_expired'));
    """)
    assert _count(call, OTHER) is None
    choice = OPT_IN | {"expected_revision": "1"}
    assert call("task-set-alerts", OTHER, **choice) == (409, {"error": "task_alerts_unavailable"})
    assert task_topic_schema.install(owner, "unused") and not task_topic_schema.install(owner, "unused")
    report = call("task-alerts", OTHER)[1]
    assert report["topics"] == ["returns"] and report["scope"] == "mine" and report["revision"] == "1"
    assert _count(call, OTHER) == 0
    assert call("task-set-alerts", OTHER, **choice)[0] == 200
    with owner.transaction(force_rollback=True):
        owner.execute("ALTER TABLE companion_service.task_topic_items DROP CONSTRAINT task_topic_items_with_feedback")
        with pytest.raises(EnrollmentMismatch):
            task_topic_schema.install(owner, "unused")


@pytest.fixture
def correction(lean, mailbox, policies):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    content = draft(folder="North / Bench")
    assert save(call, content, sid=OTHER, accountable_owner={"sid": ADMIN.sid})[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    assert save(call, content, "1")[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "approved"
    command = dict(**(FEEDBACK | {"expected_current": "2"}), command=str(uuid4()))
    receipt = call("record-procedure", OPERATOR.sid, **command)
    assert receipt[0] == 200 and call("record-procedure", OPERATOR.sid, **command) == receipt
    return receipt[1]["reference"]


def test_feedback_inbox_matches_the_author_and_keeps_employee_history_separate(correction, lean):  # noqa: F811
    call, _ = lean
    second = FEEDBACK | dict(revision="2", expected_current="2", note="For the later editor.")
    assert call("record-procedure", OPERATOR.sid, **second)[0] == 200
    assert call("procedures", OTHER, search="nothing matches")[1].get("feedback_for_me") == 1
    assert "feedback_for_me" not in call("procedures", OPERATOR.sid)[1]
    with pytest.raises(Forbidden):
        call("procedure-log", OPERATOR.sid, **INBOX)
    for invalid in (dict(show="feedback"), dict(show="feedback_for_me"), INBOX | dict(procedure_id="INS-10")):
        with pytest.raises(Rejected):
            call("procedure-log", OTHER, **invalid)
    assert not call("sop-my-feedback", OTHER)[1]["items"]
    (record,) = call("procedure-log", OTHER, **INBOX)[1]["entries"]
    assert record["record_id"] == correction and record["note"] == FEEDBACK["note"]
    assert record["procedure_id"] == "INS-10" and record["revision"] == "1"
    assert record["procedure_title"] == "Check left hole"
    (later,) = call("procedure-log", **INBOX)[1]["entries"]
    assert later["revision"] == "2" and later["note"] == second["note"]
    assert call("resolve-record", OTHER, **SHEET, record_id=correction, resolution="Corrected.")[0] == 200
    assert not call("procedure-log", OTHER, **INBOX)[1]["entries"]
    assert not call("procedures", OTHER)[1].get("feedback_for_me")
    assert _count(call, OTHER) == 0 and _count(call, ADMIN.sid) == 1


def test_feedback_follows_printed_revision_author_once_even_after_lost_receipt(
    correction,
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    monkeypatch,
):
    call, _ = lean
    service, letters, _ = mailbox
    db_store = operations.users.store
    now = [datetime.now(UTC)]
    monkeypatch.setattr(lean_task_store, "clock", lambda db: now[0])
    assert _count(call, OTHER) == 1
    assert _count(call, ADMIN.sid) == 0  # Owner, signer and subsequent editor.
    assert _count(call, OPERATOR.sid) is None
    with pytest.raises(Forbidden):
        call("task-set-alerts", OPERATOR.sid, **OPT_IN)
    for bad in ({"topics": ["feedback"]}, {"training_only": True}, {"author_feedback": "yes"}):
        with pytest.raises(Rejected):
            call("task-set-alerts", OTHER, **(OPT_IN | bad))
    assert not call("task-alerts", OTHER)[1]["topics"]
    assert delivery.dispatch_once(db_store, service.tasks) == 0
    opt_in = dict(**OPT_IN, command=str(uuid4()))
    receipt = call("task-set-alerts", OTHER, **opt_in)
    assert receipt[0] == 200 and call("task-set-alerts", OTHER, **opt_in) == receipt
    queued = []

    def interrupted(notice):
        queued.append(service.tasks.enqueue_private(notice))
        raise TimeoutError

    relay = delivery.PrivateRelay(db_store.database.instance_id, interrupted)
    assert delivery.dispatch_once(db_store, relay) == 0
    assert len(queued) == 1 and service.run_one()
    now[0] += timedelta(minutes=16)
    assert delivery.dispatch_once(db_store, service.tasks) == 1
    assert not service.run_one()
    assert [(letter.recipient, letter.delivery_id, letter.message) for letter in letters] == [
        (FIRST, queued[0], alerts.TOPIC_MESSAGE)
    ]
    for private in (correction, "INS-10", "Check left hole", FEEDBACK["note"], OTHER, OPERATOR.sid):
        assert private not in letters[0].message
    now[0] += timedelta(minutes=16)
    assert delivery.dispatch_once(db_store, service.tasks) == 0
    assert call("resolve-record", **SHEET, record_id=correction, resolution="Added a photo.")[0] == 200
    assert _count(call, OTHER) == 0


@pytest.mark.parametrize("change", ["resolve", "contact", "stop", "supervision", "site", "archive"])
def test_feedback_rechecks_before_handoff(
    correction,
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    policies,  # noqa: F811
    operations,  # noqa: F811
    change,
):
    call, enable = lean
    service, letters, _ = mailbox
    assert call("task-set-alerts", OTHER, **OPT_IN)[0] == 200
    assert delivery.dispatch_once(operations.users.store, service.tasks) == 1
    if change == "resolve":
        assert call("resolve-record", **SHEET, record_id=correction, resolution="Updated.")[0] == 200
    elif change == "contact":
        policies[3].execute(
            "UPDATE companion_service.account_profiles SET revision=3,contact=%s WHERE sid=%s", (NEXT, OTHER)
        )
    elif change == "stop":
        stop = dict(scope="off", topics=[], expected_revision="1", author_feedback=False)
        assert call("task-set-alerts", OTHER, **stop)[0] == 200
    elif change == "supervision":
        enable("procedures", members=[OTHER])
        assert call("task-alerts", OTHER)[1]["author_feedback"] == {"count": None, "enabled": True}
        with pytest.raises(Forbidden):
            call("task-set-alerts", OTHER, **(OPT_IN | {"expected_revision": "1"}))
    elif change == "archive":
        retire = dict(procedure_id="INS-10", revision="2", expected_version="0", archived=True, reason="Replaced")
        assert call("sop-set-archived", **retire)[0] == 200
        assert _count(call, OTHER) == 0
        assert not call("procedure-log", OTHER, **INBOX)[1]["entries"]
    else:
        configure(call, NORTH | {"supervisors": []}, SOUTH)
        assert _count(call, OTHER) == 0
        assert not call("procedure-log", OTHER, **INBOX)[1]["entries"]
    assert service.run_one() and not letters and not service.run_one()
    if change == "supervision":
        stop = OPT_IN | {"expected_revision": "1", "author_feedback": False}
        assert call("task-set-alerts", OTHER, **stop)[0] == 200
        assert "author_feedback" not in call("task-alerts", OTHER)[1]


@pytest.mark.parametrize("requirement", ["documents", "dispatch"])
def test_feedback_losing_work_access_removes_the_indicator_report_and_queued_notice(
    lean,  # noqa: F811
    lean_release,  # noqa: F811
    crew,  # noqa: F811
    mailbox,  # noqa: F811
    policies,  # noqa: F811
    operations,  # noqa: F811
    requirement,
):
    call, enable = lean
    service, letters, _ = mailbox
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    if requirement == "documents":
        _, _, _, content = _approved(lean, crew)
        enable("documents", members=[OTHER])
        report = FEEDBACK
    else:
        enable("procedures", supervisors=[OTHER])
        content = draft(operation="Inspect")
        job = lean_release("Feedback on released work", "Inspect")
        enable("dispatch", supervisors=[OTHER])
        report = FEEDBACK | dict(job=job, operation="Inspect", operation_id=1)
    assert save(call, content, sid=OTHER)[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    assert call("record-procedure", OPERATOR.sid, **report)[0] == 200
    assert call("task-set-alerts", OTHER, **OPT_IN)[0] == 200
    assert _count(call, OTHER) == 1
    assert call("procedures", OTHER)[1]["feedback_for_me"] == 1
    assert len(call("procedure-log", OTHER, **INBOX)[1]["entries"]) == 1
    assert delivery.dispatch_once(operations.users.store, service.tasks) == 1
    enable(requirement)
    assert _count(call, OTHER) == 0
    assert "feedback_for_me" not in call("procedures", OTHER)[1]
    assert not call("procedure-log", OTHER, **INBOX)[1]["entries"]
    assert service.run_one() and not letters
