"""Signed request admission uses durable replay state, not command idempotency."""

import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Barrier
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from book_builder.pilot.admission import BoundRequest, PilotAdmission, Rejected


@pytest.fixture(scope="module")
def signing_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def signed_request(key, admission, request, *, changes=None):
    now = int(time.time())
    claims = {
        "iss": "urn:pcmrp:windows-pilot",
        "aud": admission.audience,
        "sub": "S-1-5-21-1-2-3-1001",
        "jti": secrets.token_hex(16),
        "iat": now,
        "nbf": now,
        "exp": now + 10,
        **request.bindings(),
        **(changes or {}),
    }
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "pilot-rsa-1", "typ": "pcmrp-pilot+jwt"})


def test_signed_assertion_can_be_admitted_only_once_across_verifier_recreation(policy_instance, signing_key):
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    request = BoundRequest("GET", "/policy", b"", "", "pilot-v1", "")
    token = signed_request(signing_key, admission, request)
    actor = admission.admit(token, request)
    assert actor.sid == "S-1-5-21-1-2-3-1001"
    restarted = PilotAdmission(signing_key.public_key(), policy_instance)
    with pytest.raises(Rejected, match="assertion_replay"):
        restarted.admit(token, request)
    assert restarted.admit(signed_request(signing_key, restarted, request), request).sid == actor.sid


def test_concurrent_admission_commits_only_one_replay_reservation(policy_instance, signing_key):
    request = BoundRequest("GET", "/policy", b"", "", "pilot-v1", "")
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    token = signed_request(signing_key, admission, request)
    barrier = Barrier(2)

    def admit():
        verifier = PilotAdmission(signing_key.public_key(), policy_instance)
        barrier.wait(timeout=5)
        try:
            return verifier.admit(token, request).sid
        except Rejected as error:
            return str(error)

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert sorted(workers.map(lambda _: admit(), range(2))) == ["S-1-5-21-1-2-3-1001", "assertion_replay"]


def test_admission_is_bounded_and_expired_entries_can_be_reclaimed(policy_instance, instance_owner, signing_key):
    from book_builder.pilot.admission import REPLAY_CAPACITY

    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    request = BoundRequest("GET", "/policy", b"", "", "pilot-v1", "")
    instance_owner.cursor().executemany(
        "INSERT INTO pilot.assertions VALUES ('urn:pcmrp:windows-pilot', %s, %s)",
        [(uuid4(), int(time.time()) + 30) for _ in range(REPLAY_CAPACITY)],
    )
    token = signed_request(signing_key, admission, request)
    with pytest.raises(Rejected, match="assertion_capacity"):
        admission.admit(token, request)
    instance_owner.execute("UPDATE pilot.assertions SET expires_at = 1")
    assert admission.admit(token, request).sid == "S-1-5-21-1-2-3-1001"
    assert instance_owner.execute("SELECT count(*) FROM pilot.assertions").fetchone()[0] == 1


def test_clock_rollback_latches_closed_across_verifier_recreation(policy_instance, instance_owner, signing_key):
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    request = BoundRequest("GET", "/policy", b"", "", "pilot-v1", "")
    admission.admit(signed_request(signing_key, admission, request), request)
    instance_owner.execute("UPDATE pilot.replay_guard SET latest_clock = extract(epoch FROM clock_timestamp()) + 60")
    with pytest.raises(Rejected, match="assertion_clock"):
        admission.admit(signed_request(signing_key, admission, request), request)
    instance_owner.execute("UPDATE pilot.replay_guard SET latest_clock = 0")
    with pytest.raises(Rejected, match="assertion_clock"):
        PilotAdmission(signing_key.public_key(), policy_instance).admit(
            signed_request(signing_key, admission, request), request
        )


@pytest.mark.parametrize(
    "changes",
    [
        {"method": "DELETE"},
        {"path": "/policy?actor=admin"},
        {"path": "/%70olicy"},
        {"body": b"unexpected"},
        {"content_type": "application/json"},
        {"contract": "pilot-v0"},
        {"cursor": "1"},
        {"command_id": str(uuid4())},
    ],
)
def test_signed_but_unapproved_request_has_no_admission_effect(policy_instance, signing_key, instance_owner, changes):
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    request = replace(BoundRequest("GET", "/policy", b"", "", "pilot-v1", ""), **changes)
    with pytest.raises(Rejected, match="request_"):
        admission.admit(signed_request(signing_key, admission, request), request)
    assert instance_owner.execute("SELECT count(*) FROM pilot.assertions").fetchone()[0] == 0


def test_command_retry_needs_a_new_assertion_but_retains_business_outcome(policy_instance, signing_key, instance_owner):
    from book_builder.pilot.policy import ChangeDefault, PolicyService

    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    command_id = uuid4()
    request = BoundRequest(
        "POST", "/policy", b'{"expected_revision":1,"days":16}', "application/json", "pilot-v1", "", str(command_id)
    )
    service = PolicyService(policy_instance)
    change = ChangeDefault(command_id, 1, 16)
    first = service.change(admission.admit(signed_request(signing_key, admission, request), request), change)
    retry = service.change(admission.admit(signed_request(signing_key, admission, request), request), change)
    assert first == retry
    assert instance_owner.execute("SELECT count(*) FROM pilot.audit").fetchone()[0] == 1
    assert instance_owner.execute("SELECT count(*) FROM pilot.assertions").fetchone()[0] == 2
