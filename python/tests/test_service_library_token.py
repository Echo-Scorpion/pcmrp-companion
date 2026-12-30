"""Certificate assertions are bounded, app-only and never persisted."""

import base64
import json
import time
from io import BytesIO
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.parse import parse_qs
from uuid import UUID

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from book_builder.service import library_token
from book_builder.service.library_inventory import LibraryError
from book_builder.service.library_token import EntraCertificateToken

TENANT = "2c605da8-0ea0-4dd0-8ffb-7c6322e67c47"
APP = "4d7e9b72-2f49-48f0-8c53-857a8053a77f"


def decoded(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


class Signer:
    certificate_sha256 = "a" * 64

    def __init__(self):
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def __call__(self, value):
        return self.key.sign(value, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32), hashes.SHA256())


class Response(BytesIO):
    status = 200

    def __init__(self, body):
        super().__init__(json.dumps(body).encode() if isinstance(body, dict) else body)


class Opener:
    def __init__(self, body=None):
        self.body = (
            body
            if body is not None
            else {"token_type": "Bearer", "expires_in": 3600, "access_token": "synthetic-token"}
        )
        self.requests = []

    def open(self, request, timeout):
        self.requests.append(request)
        assert 0 < timeout <= 30
        if isinstance(self.body, Exception):
            raise self.body
        return Response(self.body)


@pytest.fixture
def provider():
    result = EntraCertificateToken(TENANT, APP, Signer())
    result._http = Opener()
    return result


def assertion(provider, position=0):
    request = provider._http.requests[position]
    form = parse_qs(request.data.decode())
    return form["client_assertion"][0].split(".")


def test_ps256_assertion_and_app_only_request_cache(provider):
    assert provider() == provider() == "synthetic-token"
    assert len(provider._http.requests) == 1
    request = provider._http.requests[0]
    assert request.method == "POST"
    assert request.full_url == f"https://login.microsoftonline.com/{TENANT}/oauth2/v2.0/token"
    assert request.get_header("Authorization") is None
    form = parse_qs(request.data.decode())
    assert form["scope"] == ["https://graph.microsoft.com/.default"]
    assert form["grant_type"] == ["client_credentials"]
    assert form["client_id"] == [APP]
    header, payload, signature = assertion(provider)
    assert json.loads(decoded(header)) == {
        "alg": "PS256",
        "typ": "JWT",
        "x5t#S256": base64.urlsafe_b64encode(bytes.fromhex("a" * 64)).rstrip(b"=").decode(),
    }
    claims = json.loads(decoded(payload))
    assert claims["aud"] == request.full_url and claims["iss"] == claims["sub"] == APP
    assert claims["exp"] - claims["iat"] == 300 and claims["iat"] - claims["nbf"] == 30
    assert UUID(claims["jti"]).int
    provider._signer.key.public_key().verify(
        decoded(signature),
        (header + "." + payload).encode(),
        padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32),
        hashes.SHA256(),
    )
    assert 3500 < provider._expires - time.monotonic() <= 3540


def test_refresh_uses_new_assertion_and_never_expired_cached_token(provider):
    assert provider() == "synthetic-token"
    first_nonce = json.loads(decoded(assertion(provider)[1]))["jti"]
    provider._expires = 0
    assert provider() == "synthetic-token"
    assert json.loads(decoded(assertion(provider, 1)[1]))["jti"] != first_nonce
    provider._expires = 0
    provider._http.body = OSError("private response")
    with pytest.raises(LibraryError):
        provider()


@pytest.mark.parametrize(
    "changes",
    [
        {"access_token": "bad token"},
        {"access_token": ""},
        {"expires_in": 30},
        {"expires_in": True},
        {"expires_in": 86401},
        {"token_type": "other"},
    ],
)
def test_invalid_response_cannot_populate_cache(provider, changes):
    provider._http.body.update(changes)
    with pytest.raises(LibraryError):
        provider()
    assert provider._token is None


@pytest.mark.parametrize(
    "body", [b'{"access_token":"one","access_token":"two"}', b"x" * 65537], ids=["duplicate", "oversized"]
)
def test_invalid_json_or_oversized_body_is_refused(provider, body):
    provider._http.body = body
    with pytest.raises(LibraryError):
        provider()
    assert provider._token is None


def test_http_redirect_refusal_closes_response_without_retry(provider):
    body = BytesIO(b"synthetic-private-response")
    provider._http.body = HTTPError("https://secret.invalid", 302, "private", {}, body)
    with pytest.raises(LibraryError) as failure:
        provider()
    assert body.closed and len(provider._http.requests) == 1
    assert "private" not in str(failure.value) and "secret" not in str(failure.value)


def test_expired_deadline_refuses_even_cached_token(provider):
    provider()
    provider._deadline = 0
    with pytest.raises(LibraryError, match="deadline"):
        provider()
    assert len(provider._http.requests) == 1


def test_token_response_that_consumed_usable_lifetime_never_enters_cache(provider, monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(library_token, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    provider._deadline = 900

    def delayed(request, timeout):
        clock[0] = 70.0
        return Response({"token_type": "Bearer", "expires_in": 61, "access_token": "late-token"})

    provider._http.open = delayed
    with pytest.raises(LibraryError, match="too late"):
        provider()
    assert provider._token is None and provider._expires == 0


@pytest.mark.parametrize("tenant,app", [("common", APP), (TENANT, "bad"), (str(UUID(int=0)), APP)])
def test_non_enrolled_endpoint_identity_is_refused(tenant, app):
    with pytest.raises(LibraryError):
        EntraCertificateToken(tenant, app, Signer())
