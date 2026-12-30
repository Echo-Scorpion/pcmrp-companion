"""Synthetic database only. No real configuration, DPAPI calls, SMTP connection or delivery."""

from datetime import timedelta
from hashlib import sha256

import pytest

from book_builder.service import lean_task_delivery, private_mail, private_mail_protection, private_mail_transport
from pilot_tests.test_account_profile import FIRST, NEXT, invite, profile  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_lean_tasks import link, shift  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture
def mailbox(operations, monkeypatch):  # noqa: F811
    owner = operations.users.store
    route = private_mail_transport.MailRoute(
        owner.database.instance_id, "relay.example.invalid", "service@example.invalid", ("example.invalid",), "a" * 64
    )
    sealed = {}
    letters = []
    outcomes = []

    def seal(code, binding):
        key = sha256(binding + code.encode()).digest()
        sealed[key, binding] = code
        return key

    def handoff(config, letter, live):
        assert config == route and live()
        letters.append(letter)
        return outcomes.pop(0) if outcomes else "accepted"

    monkeypatch.setattr(private_mail_protection, "seal", seal)
    monkeypatch.setattr(private_mail_protection, "open_code", lambda key, binding: sealed[key, binding])
    monkeypatch.setattr(private_mail_transport, "handoff", handoff)
    service = private_mail.CompanyMail(owner, route)
    owner.profile_outbox = service.outbox
    owner.task_alerts_bound = True
    owner.task_recipient = service.task_recipient
    return service, letters, outcomes


def test_stale_invitations_and_superseded_proofs_are_discarded_before_delivery(profile, mailbox, policies):  # noqa: F811
    read, change, _ = profile
    service, letters, _ = mailbox
    assert invite(change, mail="elsewhere@external.invalid")["status"] == "unavailable"
    assert read()["pending_contact"] is None
    assert invite(change)["status"] == "queued"
    assert invite(change, mail=NEXT)["status"] == "queued"
    assert service.run_one() and not letters
    assert service.run_one() and letters[-1].recipient == NEXT
    assert change("verify_contact")["status"] == "queued"
    latest = change("verify_contact")["challenge_id"]
    assert service.run_one() and len(letters) == 1
    assert service.run_one() and len(letters) == 2
    code = letters[-1].message.splitlines()[1]
    assert change("confirm_contact", challenge_id=latest, code=code)["status"] == "verified"
    assert not service.run_one()
    rows = policies[3].execute("SELECT * FROM companion_service.private_mail_jobs").fetchall()
    assert all(value not in str(rows) for value in (FIRST, NEXT, code))
    assert (
        not policies[3].execute("SELECT 1 FROM companion_service.private_mail_jobs WHERE sealed IS NOT NULL").fetchone()
    )


def test_bounded_retry_preserves_message_id_and_lost_ack_never_replays(profile, mailbox, policies):  # noqa: F811
    _, change, _ = profile
    service, letters, outcomes = mailbox
    assert invite(change)["status"] == "queued"
    outcomes.extend(["retry", "uncertain"])
    assert service.run_one() and not service.run_one()
    db = policies[3]
    db.execute("UPDATE companion_service.private_mail_jobs SET due_at=clock_timestamp()")
    assert service.run_one() and not service.run_one()
    assert letters[0].delivery_id == letters[1].delivery_id
    assert db.execute("SELECT state,attempts FROM companion_service.private_mail_jobs").fetchone() == ("uncertain", 2)


@pytest.mark.parametrize("opt_out", [True, False])
def test_task_relay_requires_current_consent(shift, mailbox, operations, policies, opt_out):  # noqa: F811
    call, _, day, plan, _ = shift
    service, letters, _ = mailbox
    assert not call("task-alerts", OPERATOR.sid)[1]["relay_bound"]
    policies[3].execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)", (OPERATOR.sid, FIRST)
    )
    assert call("task-alerts", OPERATOR.sid)[1]["relay_bound"]
    yesterday = (day - timedelta(days=1)).isoformat()
    link(call, plan | dict(schedule=dict(first_on=yesterday, zone="Pacific/Honolulu", due_time="17:00")))
    assert call("task-set-alerts", OPERATOR.sid, expected_revision="0", scope="mine")[0] == 200
    assert lean_task_delivery.dispatch_once(operations.users.store, service.tasks) == 1
    if opt_out:
        assert call("task-set-alerts", OPERATOR.sid, expected_revision="1", scope="off")[0] == 200
    assert service.run_one()
    assert not service.run_one()
    if opt_out:
        assert not letters
    else:
        assert len(letters) == 1 and letters[0].recipient == FIRST
        assert letters[0].message == call("task-alerts", OPERATOR.sid)[1]["message"]
        assert OPERATOR.sid not in str(letters[0].message)


@pytest.mark.parametrize("interrupted", [True, False])
def test_expired_or_crashed_job_drops_proof_without_delivery(profile, mailbox, policies, interrupted):  # noqa: F811
    _, change, _ = profile
    service, letters, _ = mailbox
    assert invite(change)["status"] == "queued"
    assert service.run_one()
    assert change("verify_contact")["status"] == "queued"
    db = policies[3]
    if interrupted:
        db.execute(
            "UPDATE companion_service.private_mail_jobs SET state='attempting',attempts=1,"
            "started_at=clock_timestamp()-interval '6 minutes' WHERE purpose='verify'"
        )
    else:
        db.execute("UPDATE companion_service.private_mail_jobs SET expires_at=clock_timestamp() WHERE purpose='verify'")
    assert not service.run_one() and len(letters) == 1
    job = db.execute("SELECT state,sealed FROM companion_service.private_mail_jobs WHERE purpose='verify'").fetchone()
    assert job == ("uncertain" if interrupted else "discarded", None)


def test_removal_invitation_and_proof_cannot_follow_an_access_change(profile, mailbox, users):  # noqa: F811
    from pilot_tests.test_service_users import OTHER, PERSON

    _, change, _ = profile
    service, letters, _ = mailbox
    _, save, _ = users
    assert invite(change)["status"] == "queued"
    assert change("verify_contact")["status"] == "queued"
    assert save(PERSON, OTHER, "1", enabled=False)[0] == 200
    assert service.run_one() and service.run_one() and not letters
