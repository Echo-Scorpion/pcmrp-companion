"""A synthetic service and private mailbox. No Windows credentials or live messages."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_account_profile import invite, profile  # noqa: F401
from pilot_tests.test_employee_accounts import CHANGED, PERSONAL, session
from pilot_tests.test_identity_service import browser, issuer  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_private_mail import mailbox  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, MANAGER, MANAGER_NAME, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

WORK = "trainee@example.invalid"
PERSON = {
    "display_name": "Practice Learner",
    "username": "practice-one",
    "permissions": FLAGS
    | {
        "purchasing": False,
        "prepare_purchases": False,
        "approve_purchases": False,
        "receive_purchases": False,
    },
}
ACK = (200, {"contract": "companion-v1", "status": "requested"})


@pytest.fixture
def desk(operations, users, mailbox):  # noqa: F811
    send, _, _ = users
    service, letters, _ = mailbox

    class Desk:
        def read(self, sid=ADMIN.sid):
            return send("/users/requests", sid, body={"expected_context": context(operations, sid=sid)})[1]

        def decide(self, action, *, sid=ADMIN.sid, key=None, revision="1", **fields):
            return send(
                "/users/decide-request",
                sid,
                body={
                    "expected_context": context(operations, sid=sid),
                    "action": action,
                    "expected_revision": revision,
                    **fields,
                },
                command_id=key or str(uuid4()),
            )

        def begin(self, action="recover", email=WORK, **fields):
            return send("/auth/request-code", BOOTSTRAP_SUBJECT, body={"action": action, "email": email, **fields})

        def prove(self, action, code, email=WORK, **fields):
            return send(
                "/auth/use-code", BOOTSTRAP_SUBJECT, body={"action": action, "code": code, "email": email, **fields}
            )

        def code(self, email=WORK):
            before = len(letters)
            assert service.run_one() and len(letters) == before + 1
            note = letters[-1]
            assert note.recipient == email
            value = note.message.splitlines()[1]
            assert len(value) == 32 and value not in note.subject
            return value

        def login(self, password):
            return send("/auth/sign-in", BOOTSTRAP_SUBJECT, body={"username": PERSON["username"], "password": password})

    return Desk()


def test_employee_requests_membership_and_manager_reviews_only_verified_mailboxes(desk, mailbox):  # noqa: F811
    service, letters, _ = mailbox
    with pytest.raises(Forbidden):
        desk.read(OPERATOR.sid)
    with pytest.raises(Forbidden):
        desk.decide("domains", sid=OPERATOR.sid, domains=["example.invalid"])
    assert desk.read()["domains"] == []
    assert desk.begin("join", display_name="Practice Learner") == ACK
    assert not service.run_one()
    assert desk.decide("domains", domains=["another.invalid"])[1]["status"] == "unavailable"
    assert desk.decide("domains", domains=["example.invalid"])[1]["revision"] == "2"
    for address in ("nobody@sub.example.invalid", "nobody@notexample.invalid"):
        assert desk.begin("join", email=address, display_name="Practice Learner") == ACK
    assert not service.run_one()
    assert desk.begin("join", display_name="Practice Learner") == ACK
    assert not desk.read()["requests"]
    code = desk.code()
    assert desk.prove("join", code, email="other@example.invalid")[1]["status"] == "invalid"
    assert desk.prove("join", code)[1]["status"] == "waiting"
    assert desk.prove("join", code)[1]["status"] == "invalid"
    pending = desk.read()
    assert len(pending["requests"]) == 1
    request = pending["requests"][0]
    assert request["email"] == WORK and request["display_name"] == "Practice Learner"
    assert code not in str(pending)
    assert desk.login(PERSONAL)[0] == 401
    key = str(uuid4())
    fields = dict(PERSON, request_id=request["request_id"], revision="2")
    response = desk.decide("approve", key=key, **fields)
    assert response[1]["status"] == "invited"
    assert desk.decide("approve", key=key, **fields) == response
    assert desk.decide("approve", key=key, **(fields | {"username": "someone"}))[1]["status"] == "changed_command"
    assert desk.decide("decline", revision="2", request_id=request["request_id"])[1]["status"] == "stale_request"
    assert not desk.read()["requests"]
    proof = desk.code()
    assert len(letters) == 2 and not service.run_one()
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "ready"
    assert desk.prove("activate", proof, new_password=CHANGED)[1]["status"] == "invalid"
    assert desk.login(PERSONAL)[0] == 200


@pytest.mark.parametrize("from_request", [False, True])
@pytest.mark.parametrize("change_domain", [False, True])
def test_invitation_keeps_reviewed_purchase_limit_and_respects_request_policy(
    desk,
    users,  # noqa: F811
    mailbox,  # noqa: F811
    from_request,
    change_domain,
):
    # Direct invitations use the approved delivery domain. Only employees who
    # applied through the work-domain policy depend on that policy staying active.
    relay, letters, _ = mailbox
    assert desk.decide("domains", domains=["example.invalid"])[1]["revision"] == "2"
    grants = PERSON["permissions"] | {"purchasing": True, "approve_purchases": True}
    limit = {"amount": "250.75", "currency": "USD"}
    grant = PERSON | {"permissions": grants, "purchase_limit": limit}
    if from_request:
        assert desk.begin("join", display_name=PERSON["display_name"]) == ACK
        assert desk.prove("join", desk.code())[1]["status"] == "waiting"
        (request,) = desk.read()["requests"]
        grant["request_id"] = request["request_id"]
    else:
        grant["email"] = WORK
    action = "approve" if from_request else "invite"
    command = str(uuid4())
    first = desk.decide(action, revision="2", key=command, **grant)
    assert first[1]["status"] == "invited"
    assert desk.decide(action, revision="2", key=command, **grant) == first
    invitation = desk.code()
    assert not relay.run_one() and len(letters) == 1 + int(from_request)
    if change_domain:
        assert desk.decide("domains", revision="2", domains=[])[1]["status"] == "configured"
    result = desk.prove("activate", invitation, new_password=PERSONAL)[1]
    if from_request and change_domain:
        assert result["status"] == "invalid"
        assert desk.login(PERSONAL)[0] == 401
    else:
        assert result["status"] == "ready"
        who = session(desk.login(PERSONAL))
        access = users[0]("/users/access", who, body={"include_purchasing": True})[1]
        assert access["permissions"] == grants
        assert access["purchase_limit"] == limit
    assert not desk.read()["invitations"]


def test_direct_invitation_and_private_password_recovery_end_previous_sessions(desk, users, mailbox):  # noqa: F811
    service, letters, _ = mailbox
    assert desk.begin(email="nobody@example.invalid") == ACK
    assert not service.run_one()
    created = desk.decide("invite", email=WORK, **PERSON)
    assert created[1]["status"] == "invited"
    assert desk.login(PERSONAL)[0] == 401
    invite = desk.code()
    assert desk.prove("recover", invite, new_password=PERSONAL)[1]["status"] == "invalid"
    assert desk.prove("activate", invite, new_password="short")[0] == 422
    assert desk.prove("activate", invite, new_password=PERSONAL)[1]["status"] == "ready"
    active = [session(desk.login(PERSONAL)) for _ in range(2)]
    assert active[0] != active[1]
    assert desk.begin() == ACK
    code = desk.code()
    # Requesting recovery alone must not end either active session.
    for who in active:
        assert users[0]("/users/access", who)[0] == 200
    assert desk.prove("recover", code, new_password=CHANGED)[1]["status"] == "updated"
    assert desk.prove("recover", code, new_password=PERSONAL)[1]["status"] == "invalid"
    assert desk.login(PERSONAL)[0] == 401 and desk.login(CHANGED)[0] == 200
    for who in active:
        with pytest.raises(Rejected):
            users[0]("/users/access", who)
    assert service.run_one() and not service.run_one()
    assert letters[-1].recipient == WORK and "password" in letters[-1].subject.lower()
    assert code not in letters[-1].message
    for secret in [PERSONAL, CHANGED]:
        assert secret not in "".join(x.message for x in letters)


def enroll(desk, email=WORK, **person):
    assert desk.decide("invite", email=email, **(PERSON | person))[1]["status"] == "invited"
    key = desk.code(email)
    assert desk.prove("activate", key, email=email, new_password=PERSONAL)[1]["status"] == "ready"
    return desk.login(PERSONAL)[1]["context"]["actor_sid"]


def test_no_placeholder_employee_and_earlier_invitation_cannot_grant_access_after_withdrawal_or_expiry(
    desk,
    users,  # noqa: F811
    policies,  # noqa: F811
    mailbox,  # noqa: F811
):
    db = policies[3]
    before = users[0]("/users/list")[1]
    assert desk.decide("invite", email=WORK, **(PERSON | {"username": "Owner"}))[1]["status"] == "duplicate_username"
    assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "invited"
    assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "taken"
    assert desk.decide("invite", email="another@example.invalid", **PERSON)[1]["status"] == "duplicate_username"
    assert users[0]("/users/list")[1] == before
    proof = desk.code()
    (invitation,) = desk.read()["invitations"]
    assert invitation["username"] == PERSON["username"] and invitation["email"] == WORK
    assert proof not in str(invitation)
    assert desk.decide("withdraw", request_id=invitation["request_id"])[1]["status"] == "withdrawn"
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "invalid"
    assert not desk.read()["invitations"]
    assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "invited"
    db.execute(
        "UPDATE companion_service.entry_cases SET expires_at=clock_timestamp()-interval '1 second' "
        "WHERE address IS NOT NULL"
    )
    assert not desk.read()["invitations"]
    assert mailbox[0].run_one() and len(mailbox[1]) == 1
    assert users[0]("/users/list")[1] == before
    enroll(desk)
    assert not db.execute(
        "SELECT 1 FROM companion_service.entry_cases WHERE address IS NOT NULL "
        "OR approval IS NOT NULL OR digest IS NOT NULL OR display_name IS NOT NULL"
    ).fetchone()


def test_manager_must_still_have_current_access_when_invitation_is_used(desk, users):  # noqa: F811
    save = users[1]
    assert save(MANAGER_NAME, manage_users=True)[1]["revision"] == "1"
    assert not desk.read(MANAGER)["can_configure"]
    with pytest.raises(Forbidden):
        desk.decide("domains", domains=["example.invalid"], sid=MANAGER)
    assert desk.decide("invite", sid=MANAGER, email=WORK, **PERSON)[1]["status"] == "invited"
    proof = desk.code()
    assert save(MANAGER_NAME, expected=MANAGER, revision="1", manage_users=False)[1]["revision"] == "2"
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "invalid"
    assert desk.login(PERSONAL)[0] == 401
    assert not desk.read()["invitations"]
    enroll(desk)


def test_pending_review_rejection_revision_and_domain_removal_invalidate_applications(desk):
    assert desk.decide("domains", domains=["example.invalid"])[1]["status"] == "configured"
    assert desk.decide("domains", domains=[])[1]["status"] == "stale_policy"
    for decision in ("decline", "approve"):
        assert desk.begin("join", display_name="Practice") == ACK
        assert desk.prove("join", desk.code())[1]["status"] == "waiting"
        (row,) = desk.read()["requests"]
        fields = PERSON if decision == "approve" else {}
        answer = desk.decide(decision, revision="2", request_id=row["request_id"], **fields)
        assert answer[1]["status"] == ("invited" if decision == "approve" else "declined")
        assert not desk.read()["requests"]
    code = desk.code()
    assert desk.decide("domains", revision="2", domains=[])[1]["status"] == "configured"
    assert desk.prove("activate", code, new_password=PERSONAL)[1]["status"] == "invalid"
    assert desk.login(PERSONAL)[0] == 401


def test_missing_recovery_route_does_not_reveal_an_account_or_accept_a_code(
    desk,
    mailbox,  # noqa: F811
    operations,  # noqa: F811
    monkeypatch,
):
    enroll(desk)
    assert desk.begin() == ACK
    proof = desk.code()
    relay, letters, outcomes = mailbox
    count = len(letters)
    with monkeypatch.context() as scope:
        scope.setattr(operations.users.store, "profile_outbox", None)
        assert desk.begin() == desk.begin(email="nobody@example.invalid") == ACK
        assert desk.prove("recover", proof, new_password=CHANGED)[1]["status"] == "invalid"
        assert desk.login(PERSONAL)[0] == 200
    assert not relay.run_one() and len(letters) == count

    # Once delivery returns, an uncertain handoff must not send duplicate mail.
    outcomes.append("uncertain")
    assert desk.begin() == ACK
    assert relay.run_one() and not relay.run_one()
    assert len(letters) == count + 1
    assert desk.login(PERSONAL)[0] == 200


def test_recovery_is_a_single_purpose_and_superseded_or_expired_code_cannot_change_access(desk, mailbox, policies):  # noqa: F811
    enroll(desk)
    assert desk.begin() == ACK
    first = desk.code()
    assert desk.begin() == ACK
    second = desk.code()
    assert desk.prove("recover", first, new_password=CHANGED)[1]["status"] == "invalid"
    for _ in range(4):
        assert desk.prove("recover", "f" * 32, new_password=CHANGED)[1]["status"] == "invalid"
    assert desk.prove("recover", second, new_password=CHANGED)[1]["status"] == "invalid"
    assert desk.begin() == ACK
    third = desk.code()
    policies[3].execute(
        "UPDATE companion_service.entry_cases SET expires_at=clock_timestamp()-interval '1 second' "
        "WHERE kind='recover' AND address IS NOT NULL"
    )
    assert desk.prove("recover", third, new_password=CHANGED)[1]["status"] == "invalid"
    assert desk.begin() == ACK and not mailbox[0].run_one()
    assert desk.login(PERSONAL)[0] == 200
    assert desk.login(CHANGED)[0] == 401


def test_manager_recovery_never_bypasses_company_mfa_and_old_requests_are_cancelled(desk, browser, mailbox):  # noqa: F811
    assert desk.decide("domains", domains=["example.invalid"])[1]["status"] == "configured"
    assert desk.begin("join", display_name="First application") == ACK
    assert desk.prove("join", desk.code())[1]["status"] == "waiting"
    browser.enroll()
    assert not desk.read()["requests"]
    assert desk.begin("join", display_name="After enrollment") == ACK
    assert desk.prove("join", desk.code())[1]["status"] == "waiting"
    (person,) = desk.read()["requests"]
    assert person["display_name"] == "After enrollment"
    assert desk.decide("approve", revision="2", request_id=person["request_id"], **PERSON)[1]["status"] == "invited"
    assert desk.prove("activate", desk.code(), new_password=PERSONAL)[1]["status"] == "ready"
    sid = desk.login(PERSONAL)[1]["context"]["actor_sid"]
    assert desk.begin() == ACK
    proof = desk.code()
    browser.enroll("required_mfa", sids=(ADMIN.sid, OPERATOR.sid, sid))
    assert desk.prove("recover", proof, new_password=CHANGED)[1]["status"] == "invalid"
    assert desk.begin() == ACK and not mailbox[0].run_one()
    assert desk.login(CHANGED)[0] == 403


def test_recovery_never_resets_an_access_manager(desk, mailbox):  # noqa: F811
    enroll(desk, permissions=PERSON["permissions"] | {"manage_users": True})
    assert desk.begin() == ACK and not mailbox[0].run_one()
    assert desk.login(PERSONAL)[0] == 200


def test_private_protection_error_rolls_back_unauthorized_or_partial_invitations(desk, mailbox, monkeypatch):  # noqa: F811
    from book_builder.service import private_mail_protection

    def refuse(*_):
        raise ValueError("provider refused private details")

    with monkeypatch.context() as scope:
        scope.setattr(private_mail_protection, "seal", refuse)
        assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "unavailable"
        assert not desk.read()["invitations"]
        assert not mailbox[0].run_one()
    enroll(desk)
    assert desk.begin() == ACK
    proof = desk.code()
    assert desk.prove("recover", proof, new_password=PERSONAL)[1]["status"] == "invalid"
    assert desk.prove("recover", proof, new_password=CHANGED)[1]["status"] == "updated"
    assert mailbox[0].run_one() and not mailbox[0].run_one()


def test_employee_invitation_and_profile_link_share_the_same_mailbox_reservation(
    profile,  # noqa: F811
    mailbox,  # noqa: F811
    desk,
    policies,  # noqa: F811
):
    _, change, _ = profile
    service, letters, _ = mailbox
    db = policies[3]
    assert invite(change, mail=WORK)["status"] == "queued"
    assert service.run_one() and len(letters) == 1
    assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "taken"
    db.execute(
        "UPDATE companion_service.account_profiles SET pending_until=clock_timestamp()-interval '1 second' "
        "WHERE pending=%s",
        (WORK,),
    )
    assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "invited"
    assert invite(change, mail=WORK)["status"] == "protected_user"
    proof = desk.code()
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "ready"
    assert invite(change, mail=WORK)["status"] == "protected_user"
    assert desk.login(PERSONAL)[0] == 200


def test_mail_worker_forgets_expired_details_without_waiting_for_another_employee(desk, mailbox, policies):  # noqa: F811
    service, letters, _ = mailbox
    db = policies[3]
    assert desk.decide("invite", email=WORK, **PERSON)[1]["status"] == "invited"
    db.execute("UPDATE companion_service.entry_cases SET expires_at=clock_timestamp()-interval '1 minute'")
    service.run_one()
    assert not letters
    assert not db.execute(
        "SELECT 1 FROM companion_service.entry_cases WHERE address IS NOT NULL "
        "OR approval IS NOT NULL OR display_name IS NOT NULL OR digest IS NOT NULL"
    ).fetchone()
    assert not db.execute("SELECT 1 FROM companion_service.entry_letters WHERE sealed IS NOT NULL").fetchone()
