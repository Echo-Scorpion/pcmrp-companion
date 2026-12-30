"""Private HTTPS provider exercises. No company account, real issuer or database."""

import os
from hashlib import sha256
from time import time
from uuid import uuid4

import pytest

from book_builder.service import identity_provider as provider
from pilot_tests.identity_https import Desktop, SyntheticProvider
from pilot_tests.test_identity_service import configuration


@pytest.fixture
def workplace(monkeypatch):
    with SyntheticProvider(monkeypatch) as server:
        yield server


def authorize(workplace, desktop, mode="required_mfa"):
    config = configuration(uuid4(), workplace.signing_key, mode)
    url = provider.authorize_url(config, desktop.port, desktop.challenge, desktop.state, desktop.nonce)
    return config, url


def exchange(config, desktop, code):
    started = int(time())
    result = provider.redeem(config, desktop.port, code, desktop.verifier)
    return provider.verify(config, result, sha256(desktop.nonce.encode("ascii")).digest(), started)


def test_private_tls_requires_trust_and_the_authorized_code_is_single_use(workplace):
    desktop = Desktop()
    config, url = authorize(workplace, desktop, "optional")
    code = workplace.sign_in(url)
    workplace.trust_leaf = False
    with pytest.raises(provider.ProviderUnavailable):
        exchange(config, desktop, code)
    assert workplace.exchanges == 0
    workplace.trust_leaf = True
    result = exchange(config, desktop, code)
    assert result.sid == config.bindings["person-1"] and not result.mfa
    assert workplace.enrollments == 0
    with pytest.raises(provider.InvalidIdentity):
        exchange(config, desktop, code)
    assert workplace.exchanges == 1


def test_required_enrollment_needs_a_real_one_time_code_and_a_matching_proof(workplace):
    desktop = Desktop()
    config, url = authorize(workplace, desktop)
    assert workplace.sign_in(url, cancel_enrollment=True) is None
    assert workplace.enrollments == workplace.exchanges == 0
    desktop = Desktop()
    config, url = authorize(workplace, desktop)
    code = workplace.sign_in(url)
    assert workplace.enrollments == 1
    with pytest.raises(provider.InvalidIdentity):
        provider.redeem(config, desktop.port, code, Desktop().verifier)
    assert workplace.exchanges == 0
    desktop = Desktop()
    config, url = authorize(workplace, desktop)
    code = workplace.sign_in(url, account="person-2")
    result = exchange(config, desktop, code)
    assert result.sid == config.bindings["person-2"] and result.mfa
    assert workplace.enrollments == 2 and workplace.exchanges == 1


@pytest.mark.skipif(
    os.getenv("PCMRP_TEST_COMPANY_BROWSER") != "1", reason="Opt-in disposable Chromium and Rust callback"
)
def test_chromium_posts_one_code_to_the_native_receiver_after_authenticator_setup(workplace):
    from pilot_tests.identity_chromium import native_receiver

    with native_receiver() as client:
        config, url = authorize(workplace, client)
        code = client.sign_in(workplace, url)
        result = exchange(config, client, code)
    assert result.sid == config.bindings["person-1"] and result.mfa
    assert workplace.enrollments == workplace.exchanges == 1
