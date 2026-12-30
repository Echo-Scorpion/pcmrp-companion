"""Synthetic request admission; not connected to the application or operational data."""

from __future__ import annotations

import hashlib
import secrets
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey

from book_builder.bridge_assertions import (
    CLOCK_ALLOWANCE_SECONDS,
    MAX_TOKEN_BYTES,
    AssertionProfile,
    Rejected,
    SignedAssertions,
)

ISSUER = "urn:pcmrp:windows-bridge-proof"
AUDIENCE_PREFIX = "urn:pcmrp:python-bridge-proof:"
TOKEN_TYPE = "pcmrp-bridge-proof+jwt"
KEY_ID = "proof-rsa-1"
CONTRACT = "bridge-proof-1"
MAX_BODY_BYTES = 1024
_ROUTES = {b"/whoami": "GET", b"/echo": "POST", b"/events": "GET"}
_HEADER_NAMES = {
    b"host",
    b"connection",
    b"content-length",
    b"content-type",
    b"authorization",
    b"x-pcmrp-contract",
    b"x-pcmrp-probe",
}


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    body: bytes
    content_type: str
    contract: str
    probe: str

    @classmethod
    def from_wire(
        cls, method: str, raw_path: bytes, query: bytes, headers: Sequence[tuple[bytes, bytes]], body: bytes
    ) -> tuple[Request, str]:
        """Validate the actual private-hop bytes before interpreting an assertion."""
        if query or raw_path not in _ROUTES or method != _ROUTES[raw_path]:
            raise Rejected("request_route")
        if not isinstance(body, bytes) or len(body) > MAX_BODY_BYTES:
            raise Rejected("request_body")
        if len(headers) > len(_HEADER_NAMES):
            raise Rejected("request_headers")
        fields: dict[bytes, str] = {}
        for name, value in headers:
            name = name.lower()
            if name not in _HEADER_NAMES or name in fields or len(value) > MAX_TOKEN_BYTES + 7:
                raise Rejected("request_headers")
            try:
                decoded = value.decode("ascii")
            except UnicodeDecodeError as exc:
                raise Rejected("request_headers") from exc
            if any(ord(char) < 32 or ord(char) > 126 for char in decoded) or decoded.strip() != decoded:
                raise Rejected("request_headers")
            fields[name] = decoded
        content_length = fields.get(b"content-length")
        if content_length is not None and content_length != str(len(body)):
            raise Rejected("request_length")
        content_type = fields.get(b"content-type", "")
        probe = fields.get(b"x-pcmrp-probe", "")
        if raw_path == b"/echo":
            if content_type != "application/json" or probe != "1" or content_length is None:
                raise Rejected("request_echo")
        elif body or content_type or probe:
            raise Rejected("request_body")
        if fields.get(b"x-pcmrp-contract") != CONTRACT:
            raise Rejected("request_contract")
        authorization = fields.get(b"authorization", "")
        if not authorization.startswith("Bearer "):
            raise Rejected("assertion_missing")
        return cls(method, raw_path.decode("ascii"), body, content_type, CONTRACT, probe), authorization[7:]

    def bindings(self) -> dict[str, str]:
        return {
            "method": self.method,
            "path": self.path,
            "body_sha256": hashlib.sha256(self.body).hexdigest(),
            "content_type": self.content_type,
            "contract": self.contract,
            "probe": self.probe,
        }


@dataclass(frozen=True)
class Actor:
    sid: str
    assertion_id: str


class Verifier:
    """One process/boot only. Fresh audience prevents reuse after this store is lost.

    There is deliberately no setter/import for a retained audience. A real shared
    service must replace this proof store with atomic durable replay admission.
    """

    def __init__(
        self,
        public_key: RSAPublicKey,
        *,
        capacity: int = 128,
        wall_clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
    ):
        if not isinstance(public_key, RSAPublicKey) or not 2048 <= public_key.key_size <= 4096:
            raise ValueError("proof requires an RSA public verification key of 2048 to 4096 bits")
        if type(capacity) is not int or not 1 <= capacity <= 4096:
            raise ValueError("invalid proof replay capacity")
        self._audience = AUDIENCE_PREFIX + secrets.token_hex(16)
        self._signatures = SignedAssertions(public_key, AssertionProfile(ISSUER, self._audience, TOKEN_TYPE, KEY_ID))
        self._capacity = capacity
        self._wall_clock, self._monotonic = wall_clock, monotonic
        self._start_wall, self._start_monotonic = wall_clock(), monotonic()
        self._clock_failed = False
        self._lock = threading.Lock()
        self._seen: dict[tuple[str, str], int] = {}

    @property
    def audience(self) -> str:
        return self._audience

    def admit(self, token: str, request: Request) -> Actor:
        verified = self._signatures.verify(token, request.bindings())
        with self._lock:
            # Anchor expiry to monotonic elapsed time. Clock rollback cannot make
            # a pruned ID valid again; material clock changes fail this boot closed.
            now = self._start_wall + self._monotonic() - self._start_monotonic
            if abs(self._wall_clock() - now) > CLOCK_ALLOWANCE_SECONDS:
                self._clock_failed = True
            if self._clock_failed:
                raise Rejected("assertion_clock")
            if (
                verified.issued_at > now + CLOCK_ALLOWANCE_SECONDS
                or verified.expires_at <= now - CLOCK_ALLOWANCE_SECONDS
            ):
                raise Rejected("assertion_time")
            self._seen = {key: until for key, until in self._seen.items() if until > now}
            identity = (ISSUER, verified.assertion_id)
            if identity in self._seen:
                raise Rejected("assertion_replay")
            if len(self._seen) >= self._capacity:
                raise Rejected("assertion_capacity")
            self._seen[identity] = verified.expires_at + CLOCK_ALLOWANCE_SECONDS
        return Actor(verified.sid, verified.assertion_id)
