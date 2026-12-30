"""Signed opt-in and runtime rechecks on an isolated service, using an in-memory relay."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import lean_task_alerts as alerts
from book_builder.service import lean_task_delivery as delivery
from book_builder.service import lean_task_store
from book_builder.service.store import Forbidden
from pilot_tests.test_account_profile import FIRST, NEXT
from pilot_tests.test_controlled_service import crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_private_mail import mailbox  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_training import PEOPLE, PLAN, TRAINER, assign, enroll
from pilot_tests.test_sop_approval_options import draft
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure
from pilot_tests.test_sop_sources import _approved
from pilot_tests.test_source_publication import store  # noqa: F401

ONLY = {"training_only": True}


@pytest.fixture
def inbox(operations, monkeypatch):  # noqa: F811
    service = operations.users.store
    now = [datetime.combine(date.today(), datetime.min.time(), UTC).replace(hour=13)]
    monkeypatch.setattr(lean_task_store, "clock", lambda db: now[0])
    received = []

    def receive(notice):
        assert notice.message == alerts.TOPIC_MESSAGE
        received.append(notice)
        return notice.delivery_id

    relay = delivery.PrivateRelay(service.database.instance_id, receive)

    def deliver():
        now[0] += timedelta(minutes=16)
        return delivery.dispatch_once(service, relay)

    def still_current(notice):
        with service.transaction() as db:
            return delivery.current_notice(db, notice.recipient_sid, notice.delivery_id, service.database.instance_id)

    return deliver, received, still_current


def counts(report):
    return {row["topic"]: row["count"] for row in report["available_topics"]}


def test_approval_return_and_due_review_follow_only_the_current_work_and_reviewer(lean, inbox):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    deliver, received, still_current = inbox
    change = dict(scope="off", expected_revision="0")
    reviewer = dict(**change, topics=["approvals"], command=str(uuid4()))
    author = dict(**change, topics=["returns", "reviews"])
    content = draft(review_on=date.today().isoformat())
    assert save(call, content, approvers=[OTHER])[0] == 200
    assert counts(call("task-alerts", OTHER)[1]) == {"approvals": 1, "returns": 0, "reviews": 0}
    assert deliver() == 0
    with pytest.raises(Forbidden):
        call("task-set-alerts", OPERATOR.sid, **reviewer)
    receipt = call("task-set-alerts", OTHER, **reviewer)
    assert receipt[0] == 200 and call("task-set-alerts", OTHER, **reviewer) == receipt
    assert call("task-set-alerts", **author)[0] == 200
    assert deliver() == 1 and received[-1].recipient_sid == OTHER
    assert still_current(received[-1]) == alerts.TOPIC_MESSAGE
    assert deliver() == 0
    assert review(call, OTHER, decision="return", reviewed_languages=[], note="Check the label")[0] == 200
    assert still_current(received[-1]) is None
    assert counts(call("task-alerts")[1])["returns"] == 1
    assert deliver() == 1 and received[-1].recipient_sid == ADMIN.sid
    assert (
        call("save-procedure", content=content, expected_revision="1", expected_status="returned", approvers=[OTHER])[0]
        == 200
    )
    assert still_current(received[-1]) is None
    assert review(call, OTHER, revision="2")[0] == 200
    assert counts(call("task-alerts")[1]) == {"approvals": 0, "returns": 0, "reviews": 1}
    assert deliver() == 1 and received[-1].recipient_sid == ADMIN.sid
    assert deliver() == 0 and len({entry.delivery_id for entry in received}) == 3
    enable("procedures", members=[OTHER])
    with pytest.raises(Forbidden):
        call("task-set-alerts", OTHER, **reviewer)
    assert call("task-alerts", OTHER)[1]["available_topics"] == []


def test_site_change_invalidates_reserved_approvals_before_private_handoff(lean, inbox, operations):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    deliver, received, _ = inbox
    assert save(call, draft(folder="North / Bench"), approvers=[OTHER])[0] == 200
    configure(call, NORTH, SOUTH)
    assert counts(call("task-alerts", OTHER)[1])["approvals"] == 1
    assert call("task-set-alerts", OTHER, scope="off", expected_revision="0", topics=["approvals"])[0] == 200
    service = operations.users.store
    waiting = delivery._prepare(service, OTHER)
    assert waiting
    configure(call, NORTH | {"supervisors": []}, SOUTH)
    assert counts(call("task-alerts", OTHER)[1])["approvals"] == 0
    assert not delivery._live(service, waiting)
    assert deliver() == 0 and not received


def test_document_access_is_required_to_count_or_hand_off_an_approval(lean, crew, inbox, operations):  # noqa: F811
    call, enable, documents, content = _approved(lean, crew)
    deliver, received, _ = inbox
    assert call("task-set-alerts", OTHER, scope="off", expected_revision="0", topics=["approvals"])[0] == 200
    before = counts(call("task-alerts", OTHER)[1])
    assert before["approvals"] == 0
    assert save(call, content, approvers=[OTHER])[0] == 200
    assert counts(call("task-alerts", OTHER)[1]) == before
    assert deliver() == 0
    enable("documents", members=[OTHER])
    assert counts(call("task-alerts", OTHER)[1])["approvals"] == 1
    service = operations.users.store
    waiting = delivery._prepare(service, OTHER)
    assert waiting
    enable("documents")
    assert counts(call("task-alerts", OTHER)[1]) == before
    assert not delivery._live(service, waiting)
    enable("documents", members=[OTHER])
    assert documents("/documents/withdraw", code="WELD", revision="1", reason="Retire test drawing")[0] == 200
    assert counts(call("task-alerts", OTHER)[1]) == before
    assert deliver() == 0 and not received


def _expired(call):
    target = {k: PEOPLE[0][k] for k in ("employee_id", "employee", "station", "shift")}
    target.update(skill_id="SAFETY", skill="Workshop induction", level=2)
    assert call("save-target", expected_version="0", target=target)[0] == 200
    assessment = dict(kind="course", level=2, evidence="Workshop", assessed_on="2020-01-01", expires_on="2020-01-02")
    assert call("assess", employee_id="E-18", skill_id="SAFETY", expected_version="1", assessment=assessment)[0] == 200


def test_skills_only_reminders_use_own_link_recheck_replay_and_forget_old_delivery(lean, inbox):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    deliver, received, still_current = inbox
    employee = OPERATOR.sid
    assign(call, PLAN | {"employees": ["E-18"]})
    _expired(call)
    with pytest.raises(Forbidden):
        call("task-alerts", employee)
    for extra in (dict(preview="team"), dict(sid_override=OTHER), dict(employee_id="E-19")):
        with pytest.raises(Rejected):
            call("task-alerts", employee, **ONLY, **extra)
    report = call("task-alerts", employee, **ONLY)[1]
    assert report["scope"] == "off" and report["training_only"] and not report["topics"]
    assert counts(report) == {"training_due": 1, "training_expired": 1}
    assert counts(call("task-alerts", OTHER, **ONLY)[1]) == {"training_due": 0, "training_expired": 0}
    change = dict(
        **ONLY, scope="off", expected_revision="0", topics=list(counts(report)), training_link=report["training_link"]
    )
    for extra in (
        dict(scope="team"),
        dict(topics=["approvals"]),
        dict(employee_id="E-19"),
        dict(email="fake@example.invalid"),
    ):
        with pytest.raises(Rejected):
            call("task-set-alerts", employee, **(change | extra))
    assert call("task-set-alerts", OTHER, **change) == (409, {"error": "stale_lean"})
    command = str(uuid4())
    receipt = call("task-set-alerts", employee, command=command, **change)
    assert receipt[0] == 200 and call("task-set-alerts", employee, command=command, **change) == receipt
    assert deliver() == 1 and received[0].recipient_sid == employee and deliver() == 0
    assert still_current(received[0]) == alerts.TOPIC_MESSAGE
    assert call("task-alerts", employee, **ONLY)[1]["last_accepted_at"]
    assert call("skills-people", people=[PEOPLE[0] | {"expected_version": "1", "account_sid": None}])[0] == 200
    assert still_current(received[0]) is None
    wrong_link = PEOPLE[0] | {"expected_version": "2", "account_sid": OTHER}
    assert call("skills-people", people=[wrong_link]) == (409, {"error": "skills_link"})
    assert not call("task-alerts", employee, **ONLY)[1]["available_topics"]
    assert call("skills-people", people=[PEOPLE[0] | {"expected_version": "2"}])[0] == 200
    refreshed = call("task-alerts", employee, **ONLY)[1]
    assert refreshed["training_link"] != report["training_link"]
    assert not refreshed["topics"] and not refreshed["last_accepted_at"]
    assert counts(refreshed) == counts(report)
    assert call("task-set-alerts", employee, command=command, **change) == (409, {"error": "stale_lean"})
    assert deliver() == 0 and still_current(received[0]) is None
    restored = change | {"training_link": refreshed["training_link"], "expected_revision": refreshed["revision"]}
    assert call("task-set-alerts", employee, **restored)[0] == 200
    assert deliver() == 0 and still_current(received[0]) is None
    enable("skills", off=True)
    with pytest.raises(Forbidden):
        call("task-set-alerts", employee, command=command, **change)
    with pytest.raises(Forbidden):
        call("task-alerts", employee, **ONLY)


def test_training_only_never_returns_or_overwrites_other_preferences(lean, inbox):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    enable("procedures", supervisors=[OTHER])
    assert call("task-set-alerts", OTHER, scope="team", expected_revision="0", topics=["returns"])[0] == 200
    limited = call("task-alerts", OTHER, **ONLY)[1]
    assert limited["scope"] == "off" and limited["topics"] == []
    assert not limited["held"] and not limited["missed"]
    assert (
        call(
            "task-set-alerts",
            OTHER,
            **ONLY,
            scope="off",
            topics=["training_due"],
            expected_revision=limited["revision"],
            training_link=limited["training_link"],
        )[0]
        == 200
    )
    full = call("task-alerts", OTHER)[1]
    assert full["scope"] == "team" and set(full["topics"]) == {"returns", "training_due"}
    assert call("task-set-alerts", OTHER, **ONLY, scope="off", topics=[], expected_revision=full["revision"])[0] == 200
    final = call("task-alerts", OTHER)[1]
    assert final["scope"] == "team" and final["topics"] == ["returns"]


@pytest.mark.parametrize("remove_site", [False, True])
def test_private_mail_checks_current_site_after_queue_acceptance(lean, mailbox, operations, policies, remove_site):  # noqa: F811
    call, enable = lean
    service, letters, _ = mailbox
    enable("procedures", supervisors=[OTHER])
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    assert save(call, draft(folder="North / Bench"), approvers=[OTHER])[0] == 200
    configure(call, NORTH, SOUTH)
    assert call("task-alerts", OTHER)[1]["relay_bound"]
    assert call("task-set-alerts", OTHER, scope="off", expected_revision="0", topics=["approvals"])[0] == 200
    assert delivery.dispatch_once(operations.users.store, service.tasks) == 1
    if remove_site:
        configure(call, NORTH | {"supervisors": []}, SOUTH)
    assert service.run_one() and not service.run_one()
    if remove_site:
        assert not letters
    else:
        assert len(letters) == 1 and letters[0].recipient == FIRST
        assert letters[0].message == alerts.TOPIC_MESSAGE


def test_primary_target_deadlines_do_not_repeat_course_steps_or_survive_completion(lean, inbox):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    deliver, received, still_current = inbox
    target = {k: PEOPLE[0][k] for k in ("employee_id", "employee", "station", "shift")}
    target.update(skill_id="BENCH", skill="Set the bench height", level=2, due_on=date.today().isoformat())
    assert call("save-target", expected_version="0", target=target)[0] == 200
    report = call("task-alerts", OPERATOR.sid, **ONLY)[1]
    assert counts(report) == {"training_due": 1, "training_expired": 0}
    assert (
        call(
            "task-set-alerts",
            OPERATOR.sid,
            **ONLY,
            scope="off",
            topics=["training_due"],
            expected_revision=report["revision"],
            training_link=report["training_link"],
        )[0]
        == 200
    )
    assert deliver() == 1 and still_current(received[-1]) == alerts.TOPIC_MESSAGE
    assessment = dict(kind="course", level=2, evidence="Workshop", assessed_on=date.today().isoformat())
    assert call("assess", employee_id="E-18", skill_id="BENCH", expected_version="1", assessment=assessment)[0] == 200
    assert counts(call("task-alerts", OPERATOR.sid, **ONLY)[1])["training_due"] == 0
    assert still_current(received[-1]) is None
    code = assign(call, PLAN | {"employees": ["E-18"]})["E-18"]
    assert counts(call("task-alerts", OPERATOR.sid, **ONLY)[1])["training_due"] == 1
    assert deliver() == 1 and len(received) == 2
    assert (
        call(
            "skills-check",
            code=code,
            expected_version="1",
            action="cancel",
            signature=TRAINER,
            note="Practice course withdrawn",
        )[0]
        == 200
    )
    assert counts(call("task-alerts", OPERATOR.sid, **ONLY)[1])["training_due"] == 0
    assert still_current(received[-1]) is None


def test_review_date_waits_for_approval_and_never_substitutes_a_revoked_accountable_owner(lean, inbox):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    deliver, received, still_current = inbox
    for sid in (ADMIN.sid, OTHER):
        assert call("task-set-alerts", sid, scope="off", expected_revision="0", topics=["reviews"])[0] == 200
    content = draft(review_on=date.today().isoformat())
    route = dict(approvers=[OPERATOR.sid], accountable_owner={"sid": OTHER})
    assert save(call, content, **route)[0] == 200
    assert deliver() == 0
    assert review(call, OPERATOR.sid)[0] == 200
    assert counts(call("task-alerts")[1])["reviews"] == 0
    assert counts(call("task-alerts", OTHER)[1])["reviews"] == 1
    assert deliver() == 1 and received[-1].recipient_sid == OTHER
    enable("procedures", members=[OTHER], supervisors=[OPERATOR.sid])
    assert still_current(received[-1]) is None
    assert counts(call("task-alerts")[1])["reviews"] == 0
    assert deliver() == 0
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    assert save(call, content, "1", approvers=[OPERATOR.sid], accountable_owner={"sid": ADMIN.sid})[0] == 200
    assert counts(call("task-alerts", OTHER)[1])["reviews"] == 1
    assert counts(call("task-alerts")[1])["reviews"] == 0
    assert review(call, OPERATOR.sid, revision="2")[0] == 200
    assert counts(call("task-alerts", OTHER)[1])["reviews"] == 0
    assert deliver() == 1 and received[-1].recipient_sid == ADMIN.sid


def _weekly_owner(call, enable, monkeypatch, *, due=True):
    from pilot_tests.test_skills_matrix import GAUGE, MATRIX

    enroll(call, enable)
    enable("skills", supervisors=[OTHER])
    enable("procedures", members=[OTHER])
    # Use the service's civil week even across a UTC date change.
    today = date.today()
    monday = today + timedelta(days=7 - today.weekday())
    when = [datetime.combine(monday, datetime.min.time()).replace(hour=11).astimezone(UTC)]
    monkeypatch.setattr(lean_task_store, "clock", lambda db: when[0])
    person = {k: PEOPLE[0][k] for k in ("employee_id", "employee", "shift", "station")}
    card = dict(skill_id="CARD", skill="Find a job card", level=1)
    bench = dict(skill_id="BENCH", skill="Set the bench height", level=2)
    targets = [
        GAUGE | {"due_on": today.isoformat()},
        card,
        bench | {"planned_on": (monday + timedelta(days=2)).isoformat()},
    ]
    for target in targets:
        code, reply = call("save-target", target=person | target, expected_version="0")
        assert code == 200, reply
        if not due or target is card:
            assessment = dict(kind="course", level=target["level"], evidence="Practice", assessed_on=today.isoformat())
            if due:
                assessment["expires_on"] = (monday + timedelta(days=6)).isoformat()
            assert (
                call(
                    "assess",
                    employee_id="E-18",
                    skill_id=target["skill_id"],
                    expected_version="1",
                    assessment=assessment,
                )[0]
                == 200
            )
    matrix = MATRIX | dict(supervisor_sid=OTHER, employees=["E-18"], skills=[GAUGE, card, bench])
    assert call("skills-matrix", **matrix)[0] == 200
    return when, monday, matrix


def _weekly_save(call, revision="0", *, sid=OTHER, enabled=True, **params):
    return call(
        "task-set-alerts",
        sid,
        **ONLY,
        expected_revision=revision,
        scope="off",
        topics=[],
        weekly_summary=enabled,
        **params,
    )


def test_owner_weekly_uses_current_authority_and_deduplicates_one_scheduled_mail(
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
):
    call, enable = lean
    service, letters, _ = mailbox
    outbox_store = operations.users.store
    when, monday, _ = _weekly_owner(call, enable, monkeypatch)
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    report = call("task-alerts", OTHER, **ONLY)[1]
    preview = report["weekly_summary"]
    assert report["relay_bound"] and preview["week_of"] == monday.isoformat()
    assert not preview["enabled"] and preview["matrices"] == 1
    assert (preview["expiring"], preview["planned"], preview["overdue"]) == (1, 1, 1)
    assert "weekly_summary" not in call("task-alerts", OPERATOR.sid, **ONLY)[1]
    with pytest.raises(Forbidden):
        _weekly_save(call, sid=OPERATOR.sid)
    with pytest.raises(Rejected):
        call("task-set-alerts", OTHER, scope="off", topics=[], expected_revision="0", weekly_summary=True)
    assert delivery.dispatch_once(outbox_store, service.tasks) == 0
    command = str(uuid4())
    saved = _weekly_save(call, command=command)
    assert saved[0] == 200 and _weekly_save(call, command=command) == saved
    assert call("task-alerts", OTHER, **ONLY)[1]["weekly_summary"]["enabled"]
    assert delivery.dispatch_once(outbox_store, service.tasks) == 1
    assert service.run_one() and not service.run_one()
    assert len(letters) == 1 and letters[0].recipient == FIRST
    message = letters[0].message
    assert all(label in message for label in ("Planned: 1", "Expiring: 1", "Overdue: 1", monday.isoformat()))
    for private_value in (OTHER, "E-18", PEOPLE[0]["employee"], "GAUGE", "Bay four", "BAY-4"):
        assert private_value not in message
    assert call("task-alerts", OTHER, **ONLY)[1]["last_accepted_at"]
    assert call("task-alerts", OTHER)[1]["last_accepted_at"] is None
    for step in (timedelta(), timedelta(minutes=16), timedelta(days=5)):
        when[0] += step
        assert delivery.dispatch_once(outbox_store, service.tasks) == 0
    assert not service.run_one() and len(letters) == 1
    when[0] += timedelta(days=2)
    assert delivery.dispatch_once(outbox_store, service.tasks) == 1
    assert service.run_one() and len(letters) == 2
    assert letters[1].delivery_id != letters[0].delivery_id
    assert (monday + timedelta(days=7)).isoformat() in letters[1].message


@pytest.mark.parametrize("change", ["reassign", "archive", "revoke", "stop"])
def test_owner_digest_rechecks_before_handoff(
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
    change,  # noqa: F811
):
    call, enable = lean
    service, letters, _ = mailbox
    outbox_store = operations.users.store
    _, _, matrix = _weekly_owner(call, enable, monkeypatch)
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    assert _weekly_save(call)[0] == 200
    assert delivery.dispatch_once(outbox_store, service.tasks) == 1
    if change == "revoke":
        enable("skills", supervisors=[])
    elif change == "stop":
        assert _weekly_save(call, "1", enabled=False)[0] == 200
    else:
        changes = {"archived": True} if change == "archive" else {"supervisor_sid": ADMIN.sid}
        assert call("skills-matrix", **(matrix | {"expected_version": "1"} | changes))[0] == 200
    assert service.run_one() and not letters
    assert not service.run_one() and delivery.dispatch_once(outbox_store, service.tasks) == 0


def test_owner_summary_does_not_mail_an_empty_week_or_disrupt_other_preferences(
    lean,  # noqa: F811
    inbox,
    monkeypatch,
):
    call, enable = lean
    _weekly_owner(call, enable, monkeypatch, due=False)
    enable("procedures", supervisors=[OTHER])
    assert call("task-set-alerts", OTHER, scope="team", expected_revision="0", topics=["returns"])[0] == 200
    assert _weekly_save(call, "1")[0] == 200
    private = call("task-alerts", OTHER)[1]
    assert private["scope"] == "team" and private["topics"] == ["returns"] and "weekly_summary" not in private
    assert call("task-set-alerts", OTHER, scope="off", expected_revision="2", topics=[])[0] == 200
    summary = call("task-alerts", OTHER, **ONLY)[1]["weekly_summary"]
    assert summary["enabled"] and summary["matrices"] == 1
    assert not any(summary[k] for k in ("planned", "expiring", "overdue", "attention"))
    assert inbox[0]() == 0 and not inbox[1]


def test_weekly_retry_after_missing_reply_uses_the_same_receipt_and_excludes_other_matrices(
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
):
    call, enable = lean
    service, letters, _ = mailbox
    db_store = operations.users.store
    when, _, matrix = _weekly_owner(call, enable, monkeypatch)
    other = matrix | dict(matrix_id="NOT-MINE", name="Elsewhere", supervisor_sid=ADMIN.sid)
    assert call("skills-matrix", **other)[0] == 200
    report = call("skills-matrices", OTHER, dashboard=True, owned_only=True)[1]
    assert [row["matrix_id"] for row in report["items"]] == ["BAY-4"]
    assert [row["matrix_id"] for row in report["dashboard"]] == ["BAY-4"]
    with pytest.raises(Rejected):
        call("skills-matrices", OTHER, owned_only=True)
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    assert _weekly_save(call)[0] == 200
    receipts = []

    def interrupted(notice):
        receipts.append(service.tasks.enqueue_private(notice))
        raise TimeoutError

    relay = delivery.PrivateRelay(db_store.database.instance_id, interrupted)
    assert delivery.dispatch_once(db_store, relay) == 0
    assert len(receipts) == 1 and service.run_one()
    when[0] += timedelta(minutes=16)
    assert delivery.dispatch_once(db_store, service.tasks) == 1
    assert not service.run_one()
    assert [letter.delivery_id for letter in letters] == receipts
    when[0] += timedelta(hours=1)
    assert delivery.dispatch_once(db_store, service.tasks) == 0


@pytest.mark.parametrize("interrupted", [False, True])
def test_weekly_queue_survives_only_continuous_consent_across_unrelated_preference_edits(
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
    interrupted,
):
    call, enable = lean
    service, letters, _ = mailbox
    db_store = operations.users.store
    when, _, _ = _weekly_owner(call, enable, monkeypatch)
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST)
    )
    assert _weekly_save(call)[0] == 200
    receipts = []

    def queue_then_timeout(notice):
        receipts.append(service.tasks.enqueue_private(notice))
        raise TimeoutError

    relay = delivery.PrivateRelay(db_store.database.instance_id, queue_then_timeout)
    assert delivery.dispatch_once(db_store, relay) == 0
    assert len(receipts) == 1
    assert call("task-set-alerts", OTHER, scope="mine", topics=[], expected_revision="1")[0] == 200
    if interrupted:
        assert _weekly_save(call, "2", enabled=False)[0] == 200
        assert _weekly_save(call, "3")[0] == 200
    # A second save preserves the current setting. It cannot restore old consent.
    assert (
        call("task-set-alerts", OTHER, scope="off", topics=[], expected_revision="4" if interrupted else "2")[0] == 200
    )
    assert call("task-alerts", OTHER, **ONLY)[1]["weekly_summary"]["enabled"]
    assert service.run_one()
    assert [letter.delivery_id for letter in letters] == ([] if interrupted else receipts)
    when[0] += timedelta(minutes=16)
    assert delivery.dispatch_once(db_store, service.tasks) == (0 if interrupted else 1)
    assert not service.run_one()
    assert delivery.dispatch_once(db_store, service.tasks) == 0
    assert [letter.delivery_id for letter in letters] == ([] if interrupted else receipts)


def _mixed_notices(resources, mail, ops, access, monkeypatch):
    call, enable = resources
    service, letters, _ = mail
    db_store = ops.users.store
    db = access[3]
    when, monday, matrix = _weekly_owner(call, enable, monkeypatch)
    enable("procedures", supervisors=[OTHER])
    db.execute("INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OTHER, FIRST))
    assert save(call, draft(folder="North / Bench"), approvers=[OTHER])[0] == 200
    assert call("task-set-alerts", OTHER, scope="off", expected_revision="0", topics=["approvals"])[0] == 200
    assert _weekly_save(call, "1")[0] == 200
    return call, service, letters, db_store, when, monday, matrix


@pytest.mark.parametrize("change", ["procedures", "stop", "contact", "stop-before-retry"])
def test_weekly_rechecks_the_same_delivery_when_a_mixed_notice_changes_before_submission(
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
    change,
):
    from book_builder.service import private_mail_transport as transport

    call, service, letters, db_store, when, monday, _ = _mixed_notices(lean, mailbox, operations, policies, monkeypatch)
    db = policies[3]
    assert delivery.dispatch_once(db_store, service.tasks) == 1

    checked = []

    def before_data(_route, letter, live):
        first = live()
        result, _ = call("task-set-alerts", OTHER, scope="off", topics=[], expected_revision="2")
        if change == "stop":
            result, _ = _weekly_save(call, "3", enabled=False)
        elif change == "contact":
            db.execute(
                "UPDATE companion_service.account_profiles SET revision=3,contact=%s WHERE sid=%s", (NEXT, OTHER)
            )
        checked.append((letter, first, result, live()))
        return "discarded"

    with monkeypatch.context() as patch:
        patch.setattr(transport, "handoff", before_data)
        assert service.run_one()
    assert len(checked) == 1
    original, first, code, final = checked[0]
    assert first and code == 200 and not final
    assert alerts.TOPIC_MESSAGE in original.message and monday.isoformat() in original.message
    assert not letters and not service.run_one()
    retry = change in ("procedures", "stop-before-retry")
    job = db.execute(
        "SELECT state,attempts FROM companion_service.private_mail_jobs WHERE delivery_id=%s",
        (original.delivery_id,),
    ).fetchone()
    assert job == ("queued" if retry else "discarded", 1)
    if change == "stop-before-retry":
        assert _weekly_save(call, "3", enabled=False)[0] == 200
    db.execute(
        "UPDATE companion_service.private_mail_jobs SET due_at=clock_timestamp() WHERE delivery_id=%s",
        (original.delivery_id,),
    )
    assert service.run_one() is retry
    assert not service.run_one()
    when[0] += timedelta(minutes=16)
    assert delivery.dispatch_once(db_store, service.tasks) == 0
    if change == "procedures":
        assert len(letters) == 1
        fresh = letters[0]
        assert fresh.delivery_id == original.delivery_id and fresh.recipient == FIRST
        assert monday.isoformat() in fresh.message and alerts.TOPIC_MESSAGE not in fresh.message
    else:
        assert not letters


@pytest.mark.parametrize("before_queue", [True, False])
def test_oversized_weekly_dashboard_never_blocks_opt_out_or_a_procedure_alert(
    lean,  # noqa: F811
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
    before_queue,
):
    from book_builder.service import skills_matrix, skills_weekly

    call, service, letters, db_store, when, monday, matrix = _mixed_notices(
        lean, mailbox, operations, policies, monkeypatch
    )
    assert call("skills-matrix", **(matrix | dict(matrix_id="BAY-5", name="Second bay")))[0] == 200
    assert call("task-alerts", OTHER, **ONLY)[1]["weekly_summary"]["matrices"] == 2
    if not before_queue:
        assert delivery.dispatch_once(db_store, service.tasks) == 1

    monkeypatch.setattr(skills_matrix, "_PAGE", 1)
    monkeypatch.setattr(skills_weekly, "_MAX_PAGES", 1)
    if before_queue:
        assert delivery.dispatch_once(db_store, service.tasks) == 1
    assert service.run_one() and not service.run_one()
    assert [(letter.recipient, letter.message) for letter in letters] == [(FIRST, alerts.TOPIC_MESSAGE)]
    status, result = call("task-alerts", OTHER, **ONLY)
    assert status == 200
    paused = result["weekly_summary"]
    assert paused["enabled"] and paused["week_of"] == monday.isoformat()
    assert all(paused[key] == 0 for key in ("matrices", "planned", "expiring", "overdue", "attention"))
    assert _weekly_save(call, "2", enabled=False)[0] == 200
    assert "weekly_summary" not in call("task-alerts", OTHER, **ONLY)[1]
    assert call("task-alerts", OTHER)[1]["topics"] == ["approvals"]
    when[0] += timedelta(minutes=16)
    assert delivery.dispatch_once(db_store, service.tasks) == 0
