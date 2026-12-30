"""A real TLS code exchange and restored owner policy in the owned service cluster."""

import json
import os
from contextlib import nullcontext
from urllib.parse import parse_qs, urlsplit

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service import identity_config, identity_schema
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.identity_auth import bind_identity
from pilot_tests.identity_chromium import native_receiver
from pilot_tests.identity_https import Desktop, SyntheticProvider
from pilot_tests.test_employee_accounts import session
from pilot_tests.test_identity_provider import settings
from pilot_tests.test_identity_service import DENIED, FINISH, POLICY, START
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def _start(send, desktop):
    status, challenge = send(
        START, BOOTSTRAP_SUBJECT, body={"code_challenge": desktop.challenge, "redirect_port": desktop.port}
    )
    assert status == 200 and challenge["expires_in"] == 180
    desktop.state = challenge["state"]
    url = challenge["authorization_url"]
    assert parse_qs(urlsplit(url).query)["state"] == [desktop.state]
    return url


def _finish(send, desktop, code):
    attempts = {"state": desktop.state, "code": code, "code_verifier": desktop.verifier}
    status, result = send(FINISH, BOOTSTRAP_SUBJECT, body=attempts)
    assert status == 200 and result["status"] == "signed_in"
    assert set(result) == {"contract", "context", "status", "session_token"}
    assert send(FINISH, BOOTSTRAP_SUBJECT, body=attempts) == DENIED
    return session((status, result))


@pytest.mark.timeout(60, func_only=True)
def test_signed_provider_recovery_and_required_factor_after_a_policy_interruption(
    operations,  # noqa: F811
    users,  # noqa: F811
    policies,  # noqa: F811
    tmp_path,
    monkeypatch,
):
    send = users[0]
    owner = policies[3]
    instance = operations.admission.instance_id
    folder = tmp_path.resolve()
    path = folder / "company-identity.json"

    def activate(workplace, mode):
        path.write_bytes(
            json.dumps(settings(instance, workplace.signing_key, mode, (ADMIN.sid, OPERATOR.sid))).encode()
        )
        config = identity_config.read_identity(folder, instance)
        with owner.transaction():
            assert identity_schema.approve_identity(owner, config, instance)
        bind_identity(operations, config)
        assert send(POLICY, BOOTSTRAP_SUBJECT)[1]["mode"] == mode
        return path.read_bytes()

    with SyntheticProvider(monkeypatch) as workplace:
        optional = activate(workplace, "optional")
        desktop = Desktop()
        code = workplace.sign_in(_start(send, desktop), account="person-2")
        first = _finish(send, desktop, code)
        assert send("/users/access", first)[1]["role"] == "Operator"
        assert workplace.enrollments == 0 and workplace.exchanges == 1

        backup = activate(workplace, "required_mfa")
        with pytest.raises(Rejected, match="assertion_session"):
            send("/users/access", first)
        with pytest.raises(Rejected, match="assertion_identity"):
            send("/users/access")

        # A valid but older optional file must not become an emergency fallback.
        path.write_bytes(optional)
        with pytest.raises(EnrollmentMismatch):
            bind_identity(operations, identity_config.read_identity(folder, instance))
        with pytest.raises(EnrollmentMismatch):
            send(POLICY, BOOTSTRAP_SUBJECT)
        with pytest.raises(EnrollmentMismatch):
            bind_identity(operations, None)
        path.write_bytes(backup)
        restored = identity_config.read_identity(folder, instance)
        with owner.transaction():
            assert not identity_schema.approve_identity(owner, restored, instance)
        bind_identity(operations, restored)
        assert send(POLICY, BOOTSTRAP_SUBJECT)[1]["mode"] == "required_mfa"

        # The default suite drives the HTTPS forms directly. The explicit
        # workstation rehearsal runs the real browser and desktop receiver.
        native = os.getenv("PCMRP_TEST_COMPANY_BROWSER") == "1"
        with native_receiver() if native else nullcontext(Desktop()) as client:
            url = _start(send, client)
            code = client.sign_in(workplace, url) if native else workplace.sign_in(url)
            restored_admin = _finish(send, client, code)
        assert workplace.enrollments == 1 and workplace.exchanges == 2
        status, profile = send(
            "/profile/status",
            restored_admin,
            body={"expected_context": context(operations), "include_sign_in": True},
        )
        assert status == 200
        assert profile["sign_in"] == {
            "method": "company",
            "mode": "required_mfa",
            "mapped": True,
            "readiness": {"enabled": 2, "mapped": 2, "unassigned": 0, "mapped_administrators": 1, "inactive": 0},
        }
        assert send("/users/list", restored_admin)[0] == 200
        assert owner.execute(
            "SELECT count(*)=1 AND bool_and(mfa AND expires_at>clock_timestamp() "
            "AND expires_at<=clock_timestamp()+interval '240 seconds') FROM companion_service.company_sessions"
        ).fetchone()[0]
        assert send("/auth/sign-out", restored_admin)[0] == 200
        with pytest.raises(Rejected, match="assertion_session"):
            send("/users/access", restored_admin)
        assert owner.execute("SELECT count(*) FROM companion_service.company_sessions").fetchone()[0] == 0
