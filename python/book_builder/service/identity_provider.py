"""OIDC authorization code flow for one enrolled native public client. No token persistence."""

import hmac
import re
import ssl
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
from urllib.parse import urlencode, urlsplit

import jwt

from book_builder.contract_json import read_object


class InvalidIdentity(ValueError):
    pass


class MissingMfa(InvalidIdentity):
    pass


class ProviderUnavailable(Exception):
    pass


@dataclass(frozen=True, repr=False)
class VerifiedIdentity:
    sid: str
    mfa: bool
    expires: datetime
    authenticated_at: datetime | None = None


def redirect(port):
    if type(port) is not int or not 1024 <= port <= 65535:
        raise InvalidIdentity
    return f"http://127.0.0.1:{port}/companion/callback"


def authorize_url(config, port, challenge, state, nonce):
    values = {
        "response_type": "code",
        "response_mode": "form_post",
        "client_id": config.client_id,
        "redirect_uri": redirect(port),
        "scope": "openid",
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    if config.requires_company_factor:
        values.update(prompt="login", max_age="0", acr_values=config.mfa_acr)
    return config.authorization_endpoint + "?" + urlencode(values)


def redeem(config, port, code, verifier):
    """Direct TLS POST only. Ignore access tokens and discard all provider diagnostics."""
    endpoint = urlsplit(config.token_endpoint)
    body = urlencode(
        {
            "grant_type": "authorization_code",
            "client_id": config.client_id,
            "code": code,
            "redirect_uri": redirect(port),
            "code_verifier": verifier,
        }
    ).encode("ascii")
    conn = None
    try:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_default_certs()
        conn = HTTPSConnection(endpoint.hostname, timeout=8, context=context)
        conn.request(
            "POST",
            endpoint.path,
            body=body,
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": "application/json",
                "Cache-Control": "no-store",
            },
        )
        reply = conn.getresponse()
        if reply.status in (400, 401, 403):
            raise InvalidIdentity
        if (
            reply.status != 200
            or (reply.getheader("Content-Type") or "").split(";")[0].strip().lower() != "application/json"
        ):
            raise ProviderUnavailable
        raw = reply.read(65537)
        if len(raw) > 65536:
            raise ProviderUnavailable
        result = read_object(raw)
        token = result.get("id_token")
        if "error" in result or not isinstance(token, str) or not 1 <= len(token) <= 32768:
            raise InvalidIdentity
        return token
    except InvalidIdentity:
        raise
    except (HTTPException, OSError, ValueError, RecursionError):
        raise ProviderUnavailable from None
    finally:
        if conn:
            conn.close()


def _claims(config, raw):
    # The issuer, allowed algorithm and key material all come from protected
    # enrollment. The unverified kid can only select an existing trusted key.
    try:
        header = jwt.get_unverified_header(raw)
        if (
            set(header) - {"typ", "kid", "alg", "x5t", "x5t#S256"}
            or header.get("typ", "JWT") != "JWT"
            or header.get("alg") != "RS256"
            or not isinstance(header.get("kid"), str)
        ):
            raise InvalidIdentity
        return jwt.decode(
            raw,
            config.keys[header["kid"]],
            algorithms=["RS256"],
            audience=config.client_id,
            issuer=config.issuer,
            leeway=30,
            options={"strict_aud": True, "require": ["iss", "aud", "sub", "exp", "iat", "nonce"]},
        )
    except (jwt.PyJWTError, KeyError, TypeError, ValueError, OverflowError, RecursionError):
        raise InvalidIdentity from None


def verify(config, raw, nonce_digest, started):
    claims = _claims(config, raw)
    now = int(time.time())
    nonce = claims["nonce"]
    if (
        claims.get("azp", config.client_id) != config.client_id
        or claims["aud"] != config.client_id
        or any(type(claims[k]) is not int for k in ("iat", "exp", "nbf") if k in claims)
        or not started - 30 <= claims["iat"] <= now + 30
        or claims["exp"] <= max(claims["iat"], now)
        or not isinstance(nonce, str)
        or not re.fullmatch("[A-Za-z0-9_-]{43}", nonce)
        or not hmac.compare_digest(sha256(nonce.encode("ascii")).digest(), nonce_digest)
        or not isinstance(claims["sub"], str)
        or claims["sub"] not in config.bindings
    ):
        raise InvalidIdentity
    required = config.requires_company_factor
    authenticated_at = None
    if required:
        methods = claims.get("amr")
        auth = claims.get("auth_time")
        if (
            type(auth) is not int
            or not started - 30 <= auth <= min(now + 30, claims["iat"] + 30)
            or claims.get("acr") != config.mfa_acr
            or not isinstance(methods, list)
            or not all(isinstance(method, str) for method in methods)
            or "mfa" not in methods
        ):
            raise MissingMfa
        authenticated_at = datetime.fromtimestamp(auth, UTC)
    return VerifiedIdentity(
        config.bindings[claims["sub"]],
        required,
        datetime.fromtimestamp(min(now + 3600, claims["exp"]), UTC),
        authenticated_at,
    )
