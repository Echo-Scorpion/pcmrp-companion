"""Read one protected workforce issuer and pre-approved immutable subject mappings."""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from types import MappingProxyType
from urllib.parse import urlsplit
from uuid import UUID

import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey

from book_builder.bridge_assertions import valid_sid
from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import read_bytes

LIMIT = 2 * 1024 * 1024
_BASE = {"schema", "instance_id", "mode"}
_FIELDS = {"issuer", "authorization_endpoint", "token_endpoint", "client_id", "provider", "mfa_acr", "keys", "bindings"}
_INVALID = "Invalid company identity configuration"


@dataclass(frozen=True, repr=False)
class IdentityConfig:
    instance_id: UUID
    mode: str
    binding: str
    source: Path | None
    provider: str | None = None
    issuer: str = ""
    client_id: str = ""
    authorization_endpoint: str = ""
    token_endpoint: str = ""
    mfa_acr: str | None = None
    keys: Mapping[str, RSAPublicKey] = field(default_factory=dict)
    bindings: Mapping[str, str] = field(default_factory=dict)
    recovery_binding: str | None = None

    @property
    def requires_company_factor(self):
        # Staging tests the very same company challenge employees will face after
        # activation. Only the effective database policy admits Windows/passwords.
        return self.mode == "required_mfa" or self.recovery_binding is not None

    def recovery_current(self):
        """Verify the owner's prior optional enrollment. Never switch to it here."""
        if self.source is None or self.recovery_binding is None:
            return False
        try:
            raw = read_bytes(self.source, LIMIT)
            previous = read_bytes(self.source.with_name("company-identity-recovery.json"), LIMIT)
            if sha256(raw).hexdigest() != self.binding or sha256(previous).hexdigest() != self.recovery_binding:
                return False
            fields = read_object(raw)
            fields.pop("administrator_activation", None)
            fields["mfa_acr"] = None
            return fields == read_object(previous)
        except (OSError, ValueError):
            return False

    def current(self):
        if self.source is None:
            return True
        try:
            return sha256(read_bytes(self.source, LIMIT)).hexdigest() == self.binding
        except (OSError, ValueError):
            return False


def _ascii(value, limit=255):
    return isinstance(value, str) and 1 <= len(value) <= limit and value.isascii() and value.isprintable()


def _endpoint(value):
    if not _ascii(value, 1024) or not re.fullmatch(r"https://[a-z0-9.-]+(?:/[a-zA-Z0-9._~-]*)*", value):
        raise ValueError(_INVALID)
    parts = urlsplit(value)
    labels = parts.netloc.split(".")
    if (
        len(labels) < 2
        or len(parts.netloc) > 253
        or not labels[-1].isalpha()
        or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
        or any(segment in (".", "..") for segment in parts.path.split("/"))
    ):
        raise ValueError(_INVALID)
    return parts


def _keys(items):
    if not isinstance(items, list) or not 1 <= len(items) <= 16:
        raise ValueError(_INVALID)
    keys = {}
    for item in items:
        if (
            not isinstance(item, dict)
            or set(item) - {"key_ops"} != {"kty", "kid", "alg", "use", "n", "e"}
            or item.get("key_ops", ["verify"]) != ["verify"]
            or item["kty"] != "RSA"
            or item["alg"] != "RS256"
            or item["use"] != "sig"
            or not _ascii(item["kid"], 128)
            or item["kid"] in keys
            or not _ascii(item["n"], 1400)
            or not _ascii(item["e"], 12)
            or not re.fullmatch(r"[A-Za-z0-9_-]+", item["n"])
            or not re.fullmatch(r"[A-Za-z0-9_-]+", item["e"])
        ):
            raise ValueError(_INVALID)
        try:
            key = jwt.PyJWK.from_dict(item, algorithm="RS256").key
        except (jwt.PyJWTError, ValueError, TypeError, OverflowError):
            raise ValueError(_INVALID) from None
        if not isinstance(key, RSAPublicKey) or not 2048 <= key.key_size <= 8192:
            raise ValueError(_INVALID)
        keys[item["kid"]] = key
    return MappingProxyType(keys)


def _bindings(items):
    if not isinstance(items, list) or not 1 <= len(items) <= 10000:
        raise ValueError(_INVALID)
    subjects = {}
    seen = set()
    for item in items:
        if (
            not isinstance(item, dict)
            or set(item) != {"subject", "sid"}
            or not _ascii(item["subject"])
            or not item["subject"].strip()
            or not valid_sid(item["sid"])
            or item["subject"] in subjects
            or item["sid"] in seen
        ):
            raise ValueError(_INVALID)
        subjects[item["subject"]] = item["sid"]
        seen.add(item["sid"])
    return MappingProxyType(subjects)


def parse(raw, instance_id, source=None):
    value = read_object(raw)
    if (
        not isinstance(instance_id, UUID)
        or not instance_id.int
        or len(raw) > LIMIT
        or value.get("schema") != "companion-identity-1"
        or value.get("instance_id") != str(instance_id)
    ):
        raise ValueError(_INVALID)
    digest = sha256(raw).hexdigest()
    if set(value) == _BASE and value["mode"] == "off":
        return IdentityConfig(instance_id, "off", digest, source)
    recovery = None
    if "administrator_activation" in value:
        stage = value.pop("administrator_activation")
        if (
            value.get("mode") != "optional"
            or not isinstance(stage, dict)
            or set(stage) != {"owner_recovery_sha256"}
            or not isinstance(stage["owner_recovery_sha256"], str)
            or not re.fullmatch("[0-9a-f]{64}", stage["owner_recovery_sha256"])
        ):
            raise ValueError(_INVALID)
        recovery = stage["owner_recovery_sha256"]
    if set(value) != _BASE | _FIELDS or value["mode"] not in ("optional", "required_mfa"):
        raise ValueError(_INVALID)
    issuer = _endpoint(value["issuer"])
    auth = _endpoint(value["authorization_endpoint"])
    token = _endpoint(value["token_endpoint"])
    acr = value["mfa_acr"]
    challenge = value["mode"] == "required_mfa" or recovery is not None
    if (
        not issuer.netloc == auth.netloc == token.netloc
        or auth.path == token.path
        or not auth.path
        or not token.path
        or not _ascii(value["client_id"])
        or " " in value["client_id"]
        or not _ascii(value["provider"], 60)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 .&()-]*", value["provider"])
        or (challenge and (not _ascii(acr) or " " in acr or acr == "0"))
        or (not challenge and acr is not None)
    ):
        raise ValueError(_INVALID)
    return IdentityConfig(
        instance_id,
        value["mode"],
        digest,
        source,
        value["provider"],
        value["issuer"],
        value["client_id"],
        value["authorization_endpoint"],
        value["token_endpoint"],
        acr,
        _keys(value["keys"]),
        _bindings(value["bindings"]),
        recovery,
    )


def read_identity(enrollment: Path, instance_id: UUID):
    source = enrollment / "company-identity.json"
    try:
        source.lstat()
    except FileNotFoundError:
        return None
    return parse(read_bytes(source, LIMIT), instance_id, source)
