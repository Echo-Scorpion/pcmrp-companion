"""An owner can stage a stronger policy without weakening an existing enrollment."""

import json
from hashlib import sha256
from time import time
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest

from book_builder.service import identity_config, identity_provider
from pilot_tests.test_identity_provider import MFA, settings, token
from pilot_tests.test_identity_service import issuer  # noqa: F401


def prepare(directory, instance, key, sids=None, **overrides):
    original = settings(instance, key, "optional", sids) if sids else settings(instance, key)
    recovery = directory / "company-identity-recovery.json"
    raw = json.dumps(original).encode()
    recovery.write_bytes(raw)
    staged = (
        original
        | {
            "mfa_acr": MFA,
            "administrator_activation": {"owner_recovery_sha256": sha256(raw).hexdigest()},
        }
        | overrides
    )
    (directory / "company-identity.json").write_bytes(json.dumps(staged).encode())
    return recovery, staged


def test_staging_preserves_optional_windows_but_requires_a_recent_signed_company_factor(tmp_path, issuer):  # noqa:F811
    instance = uuid4()
    recovery, staged = prepare(tmp_path, instance, issuer)
    config = identity_config.read_identity(tmp_path, instance)
    assert config.mode == "optional" and config.recovery_current()
    params = parse_qs(urlsplit(identity_provider.authorize_url(config, 51000, "C" * 43, "S" * 43, "N" * 43)).query)
    assert params["acr_values"] == [MFA] and params["prompt"] == ["login"] and params["max_age"] == ["0"]
    digest = sha256(b"N" * 43).digest()
    now = int(time())
    proof = identity_provider.verify(config, token(issuer, "N" * 43, {"auth_time": now}), digest, now)
    assert proof.mfa and proof.authenticated_at.timestamp() == now
    for changes in ({"amr": ["pwd"]}, {"acr": "other"}, {"auth_time": now - 120}):
        with pytest.raises(identity_provider.MissingMfa):
            identity_provider.verify(config, token(issuer, "N" * 43, changes), digest, now)
    recovery.write_bytes(b"{}")
    assert not config.recovery_current() and config.current()
    (tmp_path / "company-identity.json").write_bytes(json.dumps(staged, indent=2).encode())
    assert not config.current()


def test_staging_refuses_unapproved_or_unrelated_recovery_profiles(tmp_path, issuer):  # noqa:F811
    instance = uuid4()
    recovery, staged = prepare(tmp_path, instance, issuer)
    for changes in (
        {"mode": "required_mfa"},
        {"mfa_acr": None},
        {"mfa_acr": "0"},
        {"administrator_activation": False},
        {"administrator_activation": None},
        {"administrator_activation": {"owner_recovery_sha256": "A" * 64}},
        {"administrator_activation": staged["administrator_activation"] | {"path": "another.json"}},
    ):
        with pytest.raises(ValueError):
            identity_config.parse(json.dumps(staged | changes).encode(), instance)
    for mismatch in (
        {"instance_id": str(uuid4())},
        {"bindings": staged["bindings"][:1]},
        {"mode": "off"},
        {"issuer": "https://login.example.invalid/other"},
        {"client_id": "other"},
    ):
        raw = json.dumps(settings(instance, issuer) | mismatch).encode()
        recovery.write_bytes(raw)
        fields = staged | {"administrator_activation": {"owner_recovery_sha256": sha256(raw).hexdigest()}}
        (tmp_path / "company-identity.json").write_bytes(json.dumps(fields).encode())
        config = identity_config.read_identity(tmp_path, instance)
        assert not config.recovery_current()
