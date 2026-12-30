"""Signed account lifecycle on an isolated service. The mailbox only stages synthetic messages."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service.account_profile_mail import ProfileOutbox
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_employee_accounts import PERSONAL, TEMP, session
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, OTHER, PERSON, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

FIRST = "employee@example.invalid"
NEXT = "next@example.invalid"


@pytest.fixture
def profile(operations, users):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200
    owner = operations.users.store
    mail = []

    def stage(connection, notice):
        assert not connection.closed
        mail.append(notice)
        return notice.delivery_id

    owner.profile_outbox = ProfileOutbox(owner.database.instance_id, stage)

    def read(sid=OTHER, subject=None):
        return send("/profile/status", subject or sid, body={"expected_context": context(operations, sid=sid)})[1]

    def change(action, *, sid=OTHER, subject=None, revision=None, key=None, **fields):
        subject = subject or sid
        return send(
            "/profile/change",
            subject,
            body={
                "expected_context": context(operations, sid=sid),
                "expected_revision": revision or read(sid, subject)["revision"],
                "action": action,
                **fields,
            },
            command_id=key or str(uuid4()),
        )[1]

    return read, change, mail


def invite(change, *, target=OTHER, mail=FIRST, **fields):
    return change("invite", sid=ADMIN.sid, target_sid=target, target_revision="1", email=mail, **fields)


def code(notice):
    return notice.message.splitlines()[1]


@pytest.mark.parametrize("damage", ["DELETE FROM", "UPDATE"])
def test_profile_upgrade_refuses_missing_or_mismatched_receipts(policies, damage):  # noqa: F811
    from book_builder.service.account_profile_schema import install_account_profile
    from book_builder.service.database import EnrollmentMismatch

    db = policies[3]
    assert install_account_profile(db, "unused") is False
    if damage == "DELETE FROM":
        db.execute("DELETE FROM companion_service.account_profile_schema")
    else:
        db.execute("UPDATE companion_service.account_profile_schema SET digest=repeat('0',64)")
    with pytest.raises(EnrollmentMismatch):
        install_account_profile(db, "unused")


def verify_initial(profile, **actor):
    read, change, mail = profile
    assert invite(change, target=actor.get("sid", OTHER))["status"] == "queued"
    assert read(**actor)["pending_contact"] == FIRST
    token = change("verify_contact", **actor)["challenge_id"]
    result = change("confirm_contact", challenge_id=token, code=code(mail[-1]), **actor)
    assert result["status"] == "verified"
    assert read(**actor)["contact"] == FIRST


def test_invitation_is_admin_only_recipient_bound_private_and_replay_safe(profile, users, operations):  # noqa: F811
    read, change, mail = profile
    send, _, _ = users
    with pytest.raises(Forbidden):
        change("invite", target_sid=OPERATOR.sid, target_revision="1", email=FIRST)
    with pytest.raises(ContextChanged):
        send("/profile/status", OTHER, body={"expected_context": context(operations)})
    assert change("verify_contact", email=FIRST)["status"] == "protected_user"
    assert change("request_removal")["status"] == "protected_user"
    assert not mail
    key = str(uuid4())
    result = invite(change, key=key)
    assert result["status"] == "queued" and result["challenge_id"] is None
    assert invite(change, key=key) == result
    assert invite(change, key=key, mail=NEXT)["status"] == "changed_command"
    assert len(mail) == 1 and mail[0].recipient == FIRST
    assert read()["contact"] is None
    assert read(ADMIN.sid)["pending_contact"] is None
    assert FIRST not in str(send("/users/list"))
    assert change("verify_contact", email=NEXT)["status"] == "protected_user"
    assert read(ADMIN.sid)["removal_reason"] == "last_admin"
    assert change("request_removal", sid=ADMIN.sid)["status"] == "protected_user"
    with pytest.raises(Rejected):
        change("verify_contact", target_sid=ADMIN.sid)
    with pytest.raises(Rejected):
        invite(change, mail=FIRST + "\r\nBcc: other@example.invalid")
    assert len(mail) == 1


def test_replacement_requires_both_inboxes_and_a_new_challenge_invalidates_the_old(profile, policies):  # noqa: F811
    read, change, mail = profile
    verify_initial(profile)
    first = change("verify_contact", email=NEXT)["challenge_id"]
    assert {n.recipient for n in mail[-2:]} == {FIRST, NEXT}
    old = {n.recipient: code(n) for n in mail[-2:]}
    latest = change("verify_contact", email=NEXT)["challenge_id"]
    proof = {n.recipient: code(n) for n in mail[-2:]}
    assert (
        change("confirm_contact", challenge_id=first, code=old[NEXT], previous_code=old[FIRST])["status"]
        == "invalid_proof"
    )
    assert change("confirm_contact", challenge_id=latest, code=proof[NEXT])["status"] == "invalid_proof"
    assert read()["contact"] == FIRST
    key = str(uuid4())
    args = dict(key=key, revision=read()["revision"], challenge_id=latest, code=proof[NEXT], previous_code=proof[FIRST])
    result = change("confirm_contact", **args)
    assert result["status"] == "verified"
    assert change("confirm_contact", **args) == result
    assert change("confirm_contact", **(args | {"code": old[NEXT]}))["status"] == "changed_command"
    assert read()["contact"] == NEXT
    assert read()["pending_contact"] is None
    audit = policies[3].execute("SELECT * FROM companion_service.account_profile_events").fetchall()
    assert audit and not any(value in str(audit) for value in (FIRST, NEXT, *proof.values()))


def test_removed_windows_account_retains_audit_without_reactivation_or_directory_change(profile, users, policies):  # noqa: F811
    read, change, mail = profile
    send, save, accounts = users
    verify_initial(profile)
    token = change("request_removal")["challenge_id"]
    with pytest.raises(Rejected):
        change("confirm_removal", code=code(mail[-1]), challenge_id=token)
    assert (
        change("confirm_removal", code=code(mail[-1]), confirmation="REMOVE", challenge_id=token)["status"] == "removed"
    )
    with pytest.raises(Forbidden):
        read()
    assert accounts[PERSON] == OTHER
    row = next(row for row in send("/users/list")[1]["users"] if row["sid"] == OTHER)
    assert row["removed"] and not row["enabled"] and not any(row["permissions"].values())
    assert save(PERSON, OTHER, row["revision"], enabled=True)[1]["status"] == "protected_user"
    assert policies[3].execute(
        "SELECT count(*) FROM companion_service.account_profiles WHERE sid=%s", (OTHER,)
    ).fetchone() == (0,)
    assert policies[3].execute(
        "SELECT count(*) FROM companion_service.account_profile_events WHERE actor_sid=%s AND status='removed'",
        (OTHER,),
    ).fetchone() == (1,)


def test_unavailable_delivery_and_rollback_of_the_second_stage(profile, operations, policies):  # noqa: F811
    read, change, mail = profile
    owner = operations.users.store
    active = owner.profile_outbox
    owner.profile_outbox = None
    assert not read()["mail_ready"] and not read(ADMIN.sid)["can_invite"]
    assert invite(change)["status"] == "unavailable"
    assert not mail
    owner.profile_outbox = active
    verify_initial(profile)
    current = change("verify_contact", email=NEXT)["challenge_id"]
    proof = {n.recipient: code(n) for n in mail[-2:]}
    sentinel = uuid4()

    def fail_second(db, notice):
        if notice.recipient == NEXT:
            raise RuntimeError("Synthetic staging failure")
        # Use a harmless marker on the provider's transaction to observe rollback.
        db.execute(
            "INSERT INTO companion_service.account_profile_events(actor_sid,command_id,assertion_id,"
            "fingerprint,target_sid,action,status) VALUES (%s,%s,%s,%s,%s,'verify_contact','queued')",
            (OTHER, sentinel, uuid4(), bytes(32), OTHER),
        )
        return notice.delivery_id

    owner.profile_outbox = ProfileOutbox(owner.database.instance_id, fail_second)
    assert change("verify_contact", email=NEXT)["status"] == "unavailable"
    assert (
        not policies[3]
        .execute("SELECT 1 FROM companion_service.account_profile_events WHERE command_id=%s", (sentinel,))
        .fetchone()
    )
    assert read()["contact"] == FIRST
    owner.profile_outbox = active
    assert (
        change("confirm_contact", challenge_id=current, code=proof[NEXT], previous_code=proof[FIRST])["status"]
        == "verified"
    )


def test_exhaustion_expiry_and_disabled_user_cannot_reuse_a_challenge(profile, users, policies):  # noqa: F811
    read, change, mail = profile
    _, save, _ = users
    assert invite(change)["status"] == "queued"
    token = change("verify_contact")["challenge_id"]
    right = code(mail[-1])
    for _ in range(5):
        assert change("confirm_contact", challenge_id=token, code="0" * 32)["status"] == "invalid_proof"
    assert change("confirm_contact", challenge_id=token, code=right)["status"] == "invalid_proof"
    token = change("verify_contact")["challenge_id"]
    policies[3].execute(
        "UPDATE companion_service.account_proofs SET expires_at=clock_timestamp() WHERE sid=%s", (OTHER,)
    )
    assert change("confirm_contact", challenge_id=token, code=code(mail[-1]))["status"] == "invalid_proof"
    token = change("verify_contact")["challenge_id"]
    assert save(PERSON, OTHER, "1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        read()
    assert save(PERSON, OTHER, "2", enabled=True)[0] == 200
    assert read()["pending_contact"] is None
    assert change("confirm_contact", challenge_id=token, code=code(mail[-1]))["status"] == "stale_profile"
    assert read()["contact"] is None


def test_managed_removal_revokes_every_session_and_prevents_reset(profile, users, operations):  # noqa: F811
    read, change, mail = profile
    send, _, _ = users
    setup = {
        "expected_context": context(operations),
        "username": "test.managed",
        "display_name": "Test Person",
        "permissions": FLAGS,
        "temporary_password": TEMP,
    }
    sid = send("/users/create-managed", body=setup, command_id=str(uuid4()))[1]["sid"]
    first = session(
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={
                "username": "test.managed",
                "temporary_password": TEMP,
                "new_password": PERSONAL,
            },
        )
    )
    login = {"username": "test.managed", "password": PERSONAL}
    second = session(send("/auth/sign-in", BOOTSTRAP_SUBJECT, body=login))
    actor = {"sid": sid, "subject": first}
    verify_initial(profile, **actor)
    assert read(**actor)["account_kind"] == "managed"
    challenge = change("request_removal", **actor)["challenge_id"]
    proof = {"challenge_id": challenge, "confirmation": "REMOVE", "code": code(mail[-1])}
    assert change("confirm_removal", sid=sid, subject=second, **proof)["status"] == "invalid_proof"
    assert change("confirm_removal", **actor, **proof)["status"] == "removed"
    for subject in [first, second]:
        with pytest.raises(Rejected):
            send("/users/access", subject)
    assert send("/auth/sign-in", BOOTSTRAP_SUBJECT, body=login)[0] == 401
    reset = {
        "expected_context": context(operations),
        "expected_sid": sid,
        "expected_revision": "2",
        "temporary_password": TEMP,
    }
    assert send("/users/reset-password", body=reset, command_id=str(uuid4()))[0] == 409
