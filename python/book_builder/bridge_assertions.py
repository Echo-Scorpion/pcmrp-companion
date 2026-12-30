"""Shared strict assertion verification for the proof and isolated service.

Signature verification alone is not admission. The caller must atomically
reserve the verified assertion ID before dispatch and resolve current roles.
"""

import base64
import json
import re
from dataclasses import dataclass, field
from hashlib import sha256
from uuid import UUID

import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey

MAX_TOKEN_BYTES = 8192
LIFETIME_SECONDS = 10
CLOCK_ALLOWANCE_SECONDS = 2
_IDENTITY_CLAIMS = {"iss", "aud", "sub", "iat", "nbf", "exp", "jti"}


class Rejected(ValueError):
    """Bounded category only; never include tokens, bodies or personal identity."""


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Rejected("assertion_duplicate_field")
        result[key] = value
    return result


def _segment(value: str, *, json_object: bool = True):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise Rejected("assertion_encoding")
    try:
        raw = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
        if base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") != value:
            raise Rejected("assertion_encoding")
        if not json_object:
            return raw
        decoded = json.loads(raw.decode("utf-8"), object_pairs_hook=_object)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise Rejected("assertion_encoding") from exc
    if not isinstance(decoded, dict):
        raise Rejected("assertion_shape")
    return decoded


def valid_sid(value: object) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r"S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}", value):
        return False
    return all(str(int(field)) == field and int(field) <= 0xFFFFFFFF for field in value.split("-")[4:])


MANAGED_SID_PREFIX = "S-1-5-21-0-0-1-"
BOOTSTRAP_SUBJECT = "auth:signin"


def service_subject(value):
    if valid_sid(value):
        return not value.startswith(MANAGED_SID_PREFIX)
    return value == BOOTSTRAP_SUBJECT or isinstance(value, str) and bool(re.fullmatch("session:[0-9a-f]{64}", value))


@dataclass(frozen=True)
class AssertionProfile:
    issuer: str
    audience: str
    token_type: str
    key_id: str


@dataclass(frozen=True)
class VerifiedAssertion:
    sid: str
    assertion_id: str
    issued_at: int
    expires_at: int


@dataclass(frozen=True)
class Actor:
    """Internal identity after durable admission; roles remain server-owned."""

    sid: str
    assertion_id: UUID
    session_digest: str | None = None


@dataclass(frozen=True)
class RequestBinding:
    """Exact bytes/metadata signed by the Windows gateway after authentication.

    Each installed surface supplies its own strict route/size validation before
    signature verification. The common binding format has no caller identity.
    """

    method: str
    path: str
    body: bytes = field(repr=False)  # May contain a one-time PDF password or other private input.
    content_type: str
    contract: str
    cursor: str
    command_id: str = ""

    def bindings(self) -> dict[str, str]:
        return {
            "method": self.method,
            "path": self.path,
            "body_sha256": sha256(self.body).hexdigest(),
            "content_type": self.content_type,
            "contract": self.contract,
            "cursor": self.cursor,
            "command_id": self.command_id,
        }


class SignedAssertions:
    def __init__(self, public_key: RSAPublicKey, profile: AssertionProfile):
        if not isinstance(public_key, RSAPublicKey) or not 2048 <= public_key.key_size <= 4096:
            raise ValueError("RSA verification key must be 2048 to 4096 bits")
        if not all(
            isinstance(value, str) and 1 <= len(value) <= 128 and value.isascii()
            for value in (profile.issuer, profile.audience, profile.token_type, profile.key_id)
        ):
            raise ValueError("Invalid enrolled assertion profile")
        self._key = public_key
        self._profile = profile

    def verify(self, token: str, bindings: dict[str, str]) -> VerifiedAssertion:
        if not isinstance(token, str) or not token.isascii() or not 1 <= len(token) <= MAX_TOKEN_BYTES:
            raise Rejected("assertion_size")
        if not bindings or _IDENTITY_CLAIMS.intersection(bindings) or len(bindings) > 16:
            raise ValueError("Invalid server request bindings")
        segments = token.split(".")
        if len(segments) != 3:
            raise Rejected("assertion_encoding")
        header = _segment(segments[0])
        claims = _segment(segments[1])
        signature = _segment(segments[2], json_object=False)
        if (
            header != {"alg": "RS256", "kid": self._profile.key_id, "typ": self._profile.token_type}
            or len(signature) != self._key.key_size // 8
        ):
            raise Rejected("assertion_header")
        required = _IDENTITY_CLAIMS | bindings.keys()
        if set(claims) != required:
            raise Rejected("assertion_claims")
        if (
            not (
                service_subject(claims["sub"])
                if self._profile.token_type == "pcmrp-service+jwt"
                else valid_sid(claims["sub"])
            )
            or not isinstance(claims["jti"], str)
            or not re.fullmatch(r"[0-9a-f]{32}", claims["jti"])
        ):
            raise Rejected("assertion_identity")
        if any(type(claims[name]) is not int or not 0 < claims[name] < 2**53 for name in ("iat", "nbf", "exp")):
            raise Rejected("assertion_time")
        if claims["nbf"] != claims["iat"] or claims["exp"] - claims["iat"] != LIFETIME_SECONDS:
            raise Rejected("assertion_time")
        if claims["iss"] != self._profile.issuer or claims["aud"] != self._profile.audience:
            raise Rejected("assertion_recipient")
        if any(claims[name] != value for name, value in bindings.items()):
            raise Rejected("assertion_binding")
        try:
            jwt.decode(
                token,
                self._key,
                algorithms=["RS256"],
                issuer=self._profile.issuer,
                audience=self._profile.audience,
                leeway=CLOCK_ALLOWANCE_SECONDS,
                options={"require": sorted(required), "strict_aud": True},
            )
        except jwt.PyJWTError as exc:
            raise Rejected("assertion_invalid") from exc
        return VerifiedAssertion(claims["sub"], claims["jti"], claims["iat"], claims["exp"])
