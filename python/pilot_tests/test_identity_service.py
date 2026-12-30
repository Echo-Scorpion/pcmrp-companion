"""Disposable PostgreSQL, signed gateway, ephemeral issuer and scripted token exchange only."""

import json
from base64 import urlsafe_b64encode
from hashlib import sha256
from threading import BoundedSemaphore
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service import identity_config, identity_provider, identity_schema, identity_sign_in
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.identity_auth import bind_identity
from book_builder.service.store import Forbidden
from book_builder.service.user_schema import install_users_schema, verify_users_extension
from pilot_tests.test_employee_accounts import CHANGED, PERSONAL, TEMP, session
from pilot_tests.test_identity_provider import settings, token
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, OTHER, PERSON, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

POLICY = "/auth/company-policy"
START = "/auth/company-start"
FINISH = "/auth/company-finish"
VERIFIER = "f" * 42 + "A"
START_BODY = {
    "redirect_port": 53001,
    "code_challenge": urlsafe_b64encode(sha256(VERIFIER.encode()).digest()).decode().rstrip("="),
}
DENIED = 401, {"error": "credentials_unavailable"}
NEEDS_MFA = 403, {"error": "mfa_required"}
UNAVAILABLE = 503, {"error": "identity_unavailable"}
OFF = {"contract": CONTRACT, "mode": "off", "provider": None}


@pytest.fixture(scope="module")
def issuer():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def configuration(instance, key, mode="optional", sids=(ADMIN.sid, OPERATOR.sid)):
    fields = (
        settings(instance, key, mode, sids)
        if mode != "off"
        else {"schema": "companion-identity-1", "mode": "off", "instance_id": str(instance)}
    )
    return identity_config.parse(json.dumps(fields).encode(), instance)


class Browser:
    def __init__(self, service, send, owner, issuer):
        self.service, self.send, self.owner, self.issuer = service, send, owner, issuer
        self.instance = service.admission.instance_id
        self.claims = {}
        self.exchanges = 0
        self.nonce = None

    def enroll(self, mode="optional", sids=(ADMIN.sid, OPERATOR.sid)):
        config = configuration(self.instance, self.issuer, mode, sids)
        assert identity_schema.approve_identity(self.owner, config, self.instance)
        bind_identity(self.service, config)
        return config

    def begin(self):
        status, body = self.send(START, BOOTSTRAP_SUBJECT, body=START_BODY)
        assert status == 200 and body["expires_in"] == 180
        fields = parse_qs(urlsplit(body["authorization_url"]).query)
        assert fields["state"] == [body["state"]]
        assert fields["code_challenge"] == [START_BODY["code_challenge"]]
        self.nonce = fields["nonce"][0]
        return {"state": body["state"], "code": "fixture-browser-code", "code_verifier": VERIFIER}

    def redeem(self, config, port, code, verifier):
        assert config.instance_id == self.instance and port == 53001
        assert code == "fixture-browser-code" and verifier == VERIFIER
        self.exchanges += 1
        return token(self.issuer, self.nonce, self.claims)

    def complete(self, body=None):
        return self.send(FINISH, BOOTSTRAP_SUBJECT, body=body or self.begin())


@pytest.fixture
def browser(operations, users, policies, issuer, monkeypatch):  # noqa: F811
    flow = Browser(operations, users[0], policies[3], issuer)
    monkeypatch.setattr(identity_provider, "redeem", flow.redeem)
    return flow


def managed(flow):
    result = flow.send(
        "/users/create-managed",
        body={
            "expected_context": context(flow.service),
            "username": "synthetic",
            "display_name": "Synthetic",
            "temporary_password": TEMP,
            "permissions": FLAGS,
        },
        command_id=str(uuid4()),
    )
    assert result[0] == 200 and result[1]["revision"] == "1"
    activated = flow.send(
        "/auth/activate",
        BOOTSTRAP_SUBJECT,
        body={
            "username": "synthetic",
            "temporary_password": TEMP,
            "new_password": PERSONAL,
        },
    )
    return result[1]["sid"], session(activated)


def test_identity_change_waits_for_an_inflight_password_before_revoking_sessions(browser, monkeypatch):
    from book_builder.service import employee_auth

    sid, _ = managed(browser)
    original = employee_auth.verifier
    attempts = []
    sids = (ADMIN.sid, OPERATOR.sid, sid)

    def during_password_check(password, salt):
        # A separate owner connection tries to switch policy while the user is
        # validating a password. Bound the wait here to avoid a test deadlock.
        with pytest.raises(psycopg.errors.LockNotAvailable), browser.owner.transaction():
            browser.owner.execute("SET LOCAL lock_timeout='150ms'")
            browser.enroll("required_mfa", sids)
        attempts.append(True)
        return original(password, salt)

    monkeypatch.setattr(employee_auth, "verifier", during_password_check)
    login = {"username": "synthetic", "password": PERSONAL}
    previous = session(browser.send("/auth/sign-in", BOOTSTRAP_SUBJECT, body=login))
    assert attempts == [True]
    browser.enroll("required_mfa", sids)
    with pytest.raises(Rejected):
        browser.send("/users/access", previous)
    assert browser.send("/auth/sign-in", BOOTSTRAP_SUBJECT, body=login) == NEEDS_MFA
    assert attempts == [True]


def test_default_off_and_bootstrap_only_no_target_selection(browser):
    send = browser.send
    assert send(POLICY, BOOTSTRAP_SUBJECT) == (200, OFF)
    assert send(START, BOOTSTRAP_SUBJECT, body=START_BODY) == UNAVAILABLE
    with pytest.raises(Rejected, match="assertion_identity"):
        send(POLICY)
    with pytest.raises(Rejected, match="request_json"):
        send(START, BOOTSTRAP_SUBJECT, body=START_BODY | {"redirect_uri": "https://elsewhere.invalid"})
    assert send("/users/access")[1]["role"] == "Administrator"
    browser.enroll()
    assert send(POLICY, BOOTSTRAP_SUBJECT) == (200, OFF | {"mode": "optional", "provider": "Example workplace"})
    with pytest.raises(Rejected, match="request_json"):
        send(FINISH, BOOTSTRAP_SUBJECT, body=browser.begin() | {"sid": ADMIN.sid})
    assert browser.exchanges == 0


def test_optional_permits_windows_and_managed_without_role_escalation(browser):
    send = browser.send
    sid, prior = managed(browser)
    browser.enroll(sids=(ADMIN.sid, OPERATOR.sid, sid))
    browser.claims = {"sub": "person-3", "amr": ["pwd"], "roles": ["Administrator"], "email": "owner@example.invalid"}
    result = browser.complete()
    assert result[1]["context"] == context(browser.service, sid=sid)
    current = session(result)
    assert send("/users/access", current)[1]["role"] == "Operator"
    assert send("/users/access", prior)[1]["permissions"] == FLAGS
    assert send("/users/list")[0] == 200
    with pytest.raises(Forbidden):
        send("/users/list", current)
    assert send("/auth/change-password", current, body={"current_password": PERSONAL, "new_password": CHANGED}) == (
        403,
        {"error": "access_unavailable"},
    )
    assert send("/auth/sign-out", current)[0] == 200
    with pytest.raises(Rejected, match="assertion_session"):
        send("/users/access", current)
    current = session(browser.complete())
    assert (
        send(
            "/users/reset-password",
            body={
                "expected_context": context(browser.service),
                "expected_sid": sid,
                "expected_revision": "1",
                "temporary_password": TEMP,
            },
            command_id=str(uuid4()),
        )[0]
        == 200
    )
    for old in (current, prior):
        with pytest.raises(Rejected, match="assertion_session"):
            send("/users/access", old)


def test_consumption_precedes_exchange_and_failed_replies_cannot_replay(browser, monkeypatch):
    browser.enroll()
    intent = browser.begin()
    row = browser.owner.execute("SELECT state_digest,nonce_digest FROM companion_service.identity_flows").fetchone()
    assert tuple(row) == tuple(sha256(value.encode()).digest() for value in (intent["state"], browser.nonce))
    assert browser.complete(intent | {"code_verifier": "m" * 43}) == DENIED
    assert browser.complete(intent) == DENIED
    intent = browser.begin()
    browser.owner.execute("UPDATE companion_service.identity_flows SET expires_at=clock_timestamp()")
    assert browser.complete(intent) == DENIED and browser.exchanges == 0
    browser.claims = {"sub": "unknown", "email": "owner@example.invalid"}
    intent = browser.begin()
    assert browser.complete(intent) == DENIED
    assert browser.complete(intent) == DENIED and browser.exchanges == 1
    browser.claims = {}
    intent = browser.begin()
    current = session(browser.complete(intent))
    assert browser.complete(intent) == DENIED and browser.exchanges == 2
    assert browser.owner.execute("SELECT digest,sid,mfa FROM companion_service.company_sessions").fetchall() == [
        (current[8:], ADMIN.sid, False)
    ]

    def offline(*_):
        raise identity_provider.ProviderUnavailable

    monkeypatch.setattr(identity_provider, "redeem", offline)
    intent = browser.begin()
    assert browser.complete(intent) == UNAVAILABLE
    assert browser.complete(intent) == DENIED


def test_required_mfa_blocks_older_clients_kiosks_and_password_substitution(browser, signing_key):  # noqa: F811
    send = browser.send
    sid, prior = managed(browser)
    admission = browser.service.admission
    request = ServiceRequest("POST", "/users/access", b"{}", "application/json", CONTRACT, "")
    windows = admission.admit(sign(signing_key, admission, request), request)
    with pytest.raises(EnrollmentMismatch):
        browser.enroll("required_mfa")
    browser.enroll("required_mfa", (ADMIN.sid, OPERATOR.sid, sid))
    with pytest.raises(Forbidden):
        browser.service.users.access(windows)
    with pytest.raises(Rejected, match="assertion_session"):
        send("/users/access", prior)
    for path in ("/users/access", "/lean/skills-matrices", "/agent-tools/read", "/inventory/query"):
        with pytest.raises(Rejected, match="assertion_identity"):
            send(path)
    for path, extra in (("/posted/current", {"view": "steps"}), ("/posted/matrix", {})):
        assert send(path, BOOTSTRAP_SUBJECT, body={"token": "F" * 32, **extra}) == (404, {"error": "not_found"})
    assert send("/auth/sign-in", BOOTSTRAP_SUBJECT, body={"username": "synthetic", "password": PERSONAL}) == NEEDS_MFA
    assert (
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": "synthetic", "temporary_password": TEMP, "new_password": PERSONAL},
        )
        == NEEDS_MFA
    )
    browser.claims = {"amr": ["pwd"]}
    assert browser.complete() == NEEDS_MFA
    browser.claims = {"sub": "person-3"}
    operator = session(browser.complete())
    assert (
        send("/auth/change-password", operator, body={"current_password": PERSONAL, "new_password": CHANGED})
        == NEEDS_MFA
    )
    assert send("/users/access", operator)[1]["role"] == "Operator"
    browser.claims = {}
    admin = session(browser.complete())
    assert send("/users/list", admin)[0] == 200
    assert browser.owner.execute("SELECT bool_and(mfa) FROM companion_service.company_sessions").fetchone()[0]
    assert send("/auth/sign-out", admin)[0] == 200
    with pytest.raises(Rejected, match="assertion_session"):
        send("/users/access", admin)


def test_revocation_without_credentials_and_disable_during_exchange(browser, users, monkeypatch):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200
    browser.enroll(sids=(OTHER,))
    current = session(browser.complete())
    assert send("/users/access", current)[1]["role"] == "Operator"
    assert save(PERSON, OTHER, "1", submit_suggestions=True)[0] == 200
    with pytest.raises(Rejected, match="assertion_session"):
        send("/users/access", current)
    current = session(browser.complete())

    def disable(*args):
        assert save(PERSON, OTHER, "2", enabled=False)[0] == 200
        return browser.redeem(*args)

    monkeypatch.setattr(identity_provider, "redeem", disable)
    assert browser.complete() == (403, {"error": "access_unavailable"})
    with pytest.raises(Rejected, match="assertion_session"):
        send("/users/access", current)
    assert browser.owner.execute("SELECT count(*) FROM companion_service.company_sessions").fetchone()[0] == 0


def test_capacity_bounds_pending_and_concurrent_flows_without_replaying_codes(browser, monkeypatch):
    browser.enroll()
    monkeypatch.setattr(identity_sign_in, "MAX_FLOWS", 1)
    exchanges = BoundedSemaphore(1)
    monkeypatch.setattr(identity_sign_in, "_EXCHANGES", exchanges)
    intent = browser.begin()
    busy = 429, {"error": "try_later"}
    assert browser.send(START, BOOTSTRAP_SUBJECT, body=START_BODY) == busy
    with exchanges:
        assert browser.complete(intent) == busy
    assert browser.complete(intent) == DENIED
    assert browser.exchanges == 0
    assert session(browser.complete())


def test_policy_changes_cancel_flows_and_sessions_even_when_setting_returns(browser):
    browser.enroll("required_mfa")
    current = session(browser.complete())
    pending = browser.begin()
    with pytest.raises(EnrollmentMismatch):
        bind_identity(browser.service, None)
    with pytest.raises(EnrollmentMismatch):
        identity_schema.approve_identity(browser.owner, None, browser.instance)
    browser.enroll("off")
    assert browser.send(POLICY, BOOTSTRAP_SUBJECT) == (200, OFF)
    browser.enroll("required_mfa")
    assert browser.complete(pending) == DENIED
    with pytest.raises(Rejected, match="assertion_session"):
        browser.send("/users/access", current)
    assert browser.exchanges == 1


def test_owner_upgrade_idempotent_and_runtime_cannot_lower_policy(service_database, service_cluster, issuer):  # noqa: F811
    runtime = service_database

    def install(config):
        return install_users_schema(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            runtime=runtime,
            company_identity=config,
        )["installed"]

    assert not install(None)
    config = configuration(runtime.instance_id, issuer, "required_mfa", (ADMIN.sid,))
    assert install(config) and not install(config)
    with pytest.raises(EnrollmentMismatch):
        install(None)
    with runtime.connect() as db:
        verify_users_extension(db)
        assert identity_schema.current_policy(db)["mode"] == "required_mfa"
    with runtime.connect() as db, pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.execute("INSERT INTO companion_service.identity_policies(mode) VALUES ('off')")
    assert install(configuration(runtime.instance_id, issuer, "off")) and not install(None)


@pytest.mark.parametrize(
    "corrupt",
    [
        "DELETE FROM companion_service.identity_schema",
        "UPDATE companion_service.identity_schema SET digest=repeat('0',64)",
        "ALTER TABLE companion_service.principals DISABLE TRIGGER identity_access_changed",
        "DROP TRIGGER identity_password_changed ON companion_service.employee_credentials",
    ],
)
def test_partial_identity_schema_is_never_adopted(policies, corrupt):  # noqa: F811
    owner = policies[3]
    assert identity_schema.install_identity(owner, "unused") is False
    owner.execute(corrupt)
    with pytest.raises(EnrollmentMismatch):
        identity_schema.install_identity(owner, "unused")
