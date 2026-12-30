"""Opt-in Keycloak to Keycloak SAML brokering. Real TLS, one-use Rust callbacks, synthetic accounts."""

import os
from dataclasses import replace
from hashlib import sha256
from time import time

import pytest

from book_builder.service import identity_provider as provider
from pilot_tests.test_identity_provider import FIRST, SECOND


def _proof(config, ticket, operator, desktop, started, proof):
    # Inspect verified claims only. Even a failed run emits field names alone.
    claims = provider._claims(config, ticket)
    authenticated = claims.get("auth_time")
    methods = claims.get("amr", [])
    checks = {
        "employee": claims.get("sub") == operator.subject,
        "audience": claims.get("aud") == config.client_id,
        "nonce": claims.get("nonce") == desktop.nonce,
        "time": type(authenticated) is int and started - 30 <= authenticated <= time() + 30,
        "context": claims.get("acr") == config.mfa_acr,
        "method": isinstance(methods, list) and ("mfa" in methods) == proof,
    }
    missing = [label for label, valid in checks.items() if not valid]
    if missing:
        raise AssertionError("Check the broker's signed " + ", ".join(missing))


@pytest.mark.timeout(240, func_only=True)
@pytest.mark.skipif(os.getenv("PCMRP_TEST_SAML_BROKER") != "1", reason="Requires private verified Keycloak fixture")
def test_signed_saml_handoff_to_the_pinned_native_client(monkeypatch):
    from pilot_tests.identity_broker import broker, receive
    from pilot_tests.identity_chromium import native_receiver

    # One deliberately incomplete client requests a valid assurance level but
    # omits the authentication-method mapper. Never exempt it from OTP itself.
    with broker(monkeypatch) as setup:
        for operator, sid, proof in zip(setup.people, (FIRST, SECOND), (False, True), strict=True):
            config = setup.configuration(proof)
            with native_receiver() as desktop:
                started = int(time())
                url = provider.authorize_url(config, desktop.port, desktop.challenge, desktop.state, desktop.nonce)
                code = receive(setup, desktop, operator, url)
                ticket = provider.redeem(config, desktop.port, code, desktop.verifier)
                _proof(config, ticket, operator, desktop, started, proof)
                nonce = sha256(desktop.nonce.encode("ascii")).digest()
                with pytest.raises(provider.InvalidIdentity):
                    provider.redeem(config, desktop.port, code, desktop.verifier)
                with pytest.raises(provider.InvalidIdentity):
                    provider.verify(config, ticket, bytes(32), started)
                # A real signed token from this broker cannot sign into a different
                # client, realm or employee record, including a matching username.
                for other in (
                    replace(config, client_id=setup.configuration(not proof).client_id),
                    replace(config, issuer=config.issuer + "-other"),
                    replace(config, bindings={operator.name: sid}),
                    replace(config, keys={}),
                ):
                    with pytest.raises(provider.InvalidIdentity) as denied:
                        provider.verify(other, ticket, nonce, started)
                    assert not isinstance(denied.value, provider.MissingMfa)
                if not proof:
                    with pytest.raises(provider.MissingMfa):
                        provider.verify(config, ticket, nonce, started)
                    continue
                with pytest.raises(provider.MissingMfa):
                    provider.verify(replace(config, mfa_acr="another-context"), ticket, nonce, started)
                result = provider.verify(config, ticket, nonce, started)
                assert result.sid == sid and result.mfa
                assert started < result.expires.timestamp() <= time() + 3600
