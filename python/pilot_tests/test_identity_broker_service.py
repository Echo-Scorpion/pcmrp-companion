"""Optional owned service proof for the private signed SAML to OIDC rehearsal."""

import os

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service import identity_schema
from book_builder.service.identity_auth import bind_identity
from book_builder.service.store import Forbidden
from pilot_tests.identity_chromium import native_receiver
from pilot_tests.test_identity_https_service import _finish, _start
from pilot_tests.test_identity_service import DENIED, FINISH, NEEDS_MFA
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.mark.timeout(240, func_only=True)
@pytest.mark.skipif(os.getenv("PCMRP_TEST_SAML_BROKER") != "1", reason="Requires private verified Keycloak fixture")
def test_owned_service_refuses_an_incomplete_broker_then_admits_the_exact_operator(
    operations,  # noqa: F811
    users,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
):
    from pilot_tests.identity_broker import broker, receive

    send, owner = users[0], policies[3]
    instance = operations.admission.instance_id

    def activate(config):
        with owner.transaction():
            assert identity_schema.approve_identity(owner, config, instance)
        bind_identity(operations, config)

    def active_sessions():
        return owner.execute("SELECT sid,mfa FROM companion_service.company_sessions").fetchall()

    with broker(monkeypatch) as setup:
        # Hold both employees to the same policy. A real factor challenge without
        # signed method evidence from the first client cannot create a session.
        activate(setup.configuration(False, instance, (ADMIN.sid, OPERATOR.sid)))
        with native_receiver() as desktop:
            code = receive(setup, desktop, setup.people[0], _start(send, desktop))
            request = {"state": desktop.state, "code": code, "code_verifier": desktop.verifier}
            assert send(FINISH, BOOTSTRAP_SUBJECT, body=request) == NEEDS_MFA
            assert send(FINISH, BOOTSTRAP_SUBJECT, body=request) == DENIED
        assert not active_sessions()
        # Owner updates the isolated registration to the client with the AMR mapper.
        activate(setup.configuration(True, instance, (ADMIN.sid, OPERATOR.sid)))
        with native_receiver() as desktop:
            code = receive(setup, desktop, setup.people[1], _start(send, desktop))
            operator = _finish(send, desktop, code)
        assert active_sessions() == [(OPERATOR.sid, True)]
        assert send("/users/access", operator)[1]["role"] == "Operator"
        with pytest.raises(Forbidden):
            send("/users/list", operator)
        assert send("/auth/sign-out", operator)[0] == 200
        with pytest.raises(Rejected, match="assertion_session"):
            send("/users/access", operator)
        assert not active_sessions()
