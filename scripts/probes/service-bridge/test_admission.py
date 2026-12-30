"""Real cryptography/Framework vectors for the standalone admission interface."""

from __future__ import annotations

import base64
import concurrent.futures
import json
import secrets
import subprocess
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import jwt
from admission import (
    CONTRACT,
    ISSUER,
    KEY_ID,
    MAX_TOKEN_BYTES,
    TOKEN_TYPE,
    Rejected,
    Request,
    Verifier,
)
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fixture_support import SID, SIGNER, write_request, write_signing_key


def _base64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


class AdmissionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        self.verifier = Verifier(self.key.public_key())
        self.request = Request("GET", "/whoami", b"", "", CONTRACT, "")

    def claims(self, request=None, verifier=None):
        now = int(time.time())
        return {
            "iss": ISSUER,
            "aud": (verifier or self.verifier).audience,
            "sub": SID,
            "iat": now,
            "nbf": now,
            "exp": now + 10,
            "jti": secrets.token_hex(16),
            **(request or self.request).bindings(),
        }

    def sign(self, claims=None, *, headers=None, key=None):
        return jwt.encode(
            claims or self.claims(),
            key or self.key,
            algorithm="RS256",
            headers=headers or {"kid": KEY_ID, "typ": TOKEN_TYPE},
        )

    def raw_signed(self, header: bytes, payload: bytes):
        wire = (_base64(header) + "." + _base64(payload)).encode("ascii")
        signature = self.key.sign(wire, padding.PKCS1v15(), hashes.SHA256())
        return wire.decode("ascii") + "." + _base64(signature)

    def test_accepts_one_actor_then_rejects_replay(self):
        token = self.sign()
        actor = self.verifier.admit(token, self.request)
        self.assertEqual(actor.sid, SID)
        with self.assertRaisesRegex(Rejected, "assertion_replay"):
            self.verifier.admit(token, self.request)

    def test_subject_is_authenticated_claim_not_caller_role(self):
        claims = self.claims()
        claims["role"] = "Administrator"
        with self.assertRaisesRegex(Rejected, "assertion_claims"):
            self.verifier.admit(self.sign(claims), self.request)

    def test_wrong_signature_does_not_consume_valid_id(self):
        claims = self.claims()
        with self.assertRaisesRegex(Rejected, "assertion_invalid"):
            self.verifier.admit(self.sign(claims, key=self.other_key), self.request)
        self.assertEqual(self.verifier.admit(self.sign(claims), self.request).sid, SID)

    def test_restart_uses_different_audience(self):
        token = self.sign()
        restarted = Verifier(self.key.public_key())
        self.assertNotEqual(self.verifier.audience, restarted.audience)
        with self.assertRaisesRegex(Rejected, "assertion_recipient"):
            restarted.admit(token, self.request)

    def test_required_claims(self):
        for name in self.claims():
            with self.subTest(name=name):
                claims = self.claims()
                del claims[name]
                with self.assertRaises(Rejected):
                    self.verifier.admit(self.sign(claims), self.request)

    def test_strict_claim_types_values_and_bindings(self):
        changes = [
            ("iss", "other"),
            ("aud", [self.verifier.audience]),
            ("aud", "other"),
            ("sub", "Administrator"),
            ("sub", "S-1-5-21-1-2-3-01001"),
            ("sub", "S-1-5-21-1-2-3-4294967296"),
            ("sub", 1001),
            ("jti", ""),
            ("jti", []),
            ("jti", "A" * 32),
            ("jti", "0" * 33),
            ("method", "POST"),
            ("path", "/events"),
            ("body_sha256", "0" * 64),
            ("content_type", "text/plain"),
            ("contract", "bridge-proof-2"),
            ("probe", "1"),
        ]
        for name in ("iat", "nbf", "exp"):
            changes.extend((name, value) for value in (True, False, "123", 123.0, None, [], 0, 2**53))
        for name, value in changes:
            with self.subTest(name=name, value=value):
                claims = self.claims()
                claims[name] = value
                with self.assertRaises(Rejected):
                    self.verifier.admit(self.sign(claims), self.request)

    def test_rejects_expired_future_or_excess_lifetime(self):
        for offset, lifetime, not_before_offset in ((-60, 10, 0), (60, 10, 0), (0, 30, 0), (0, 10, -1)):
            with self.subTest(offset=offset, lifetime=lifetime, not_before_offset=not_before_offset):
                claims = self.claims()
                claims["iat"] += offset
                claims["nbf"] = claims["iat"] + not_before_offset
                claims["exp"] = claims["iat"] + lifetime
                with self.assertRaises(Rejected):
                    self.verifier.admit(self.sign(claims), self.request)

    def test_duplicate_fields_and_json_shapes_rejected_even_with_valid_signature(self):
        header = json.dumps({"alg": "RS256", "kid": KEY_ID, "typ": TOKEN_TYPE}).encode()
        payload = json.dumps(self.claims()).encode()
        for invalid_header, invalid_payload in (
            (header[:-1] + b',"alg":"RS256"}', payload),
            (header, payload[:-1] + b',"sub":"' + SID.encode() + b'"}'),
            (header, b"[]"),
            (b"[]", payload),
            (header, b'{"nested":' + b"[" * 1500 + b"0" + b"]" * 1500 + b"}"),
        ):
            with self.subTest(shape=invalid_payload[:18]):
                with self.assertRaises(Rejected):
                    self.verifier.admit(self.raw_signed(invalid_header, invalid_payload), self.request)

    def test_unknown_header_algorithm_key_or_extensions_rejected(self):
        payload = json.dumps(self.claims()).encode()
        valid = {"alg": "RS256", "kid": KEY_ID, "typ": TOKEN_TYPE}
        for change in (
            {"alg": "none"},
            {"alg": "HS256"},
            {"alg": "PS256"},
            {"kid": "unknown"},
            {"typ": "JWT"},
            {"jku": "https://example.invalid/key"},
            {"jwk": {}},
            {"crit": []},
            {"b64": False},
        ):
            with self.subTest(change=change):
                token = self.raw_signed(json.dumps({**valid, **change}).encode(), payload)
                with self.assertRaisesRegex(Rejected, "assertion_header"):
                    self.verifier.admit(token, self.request)

    def test_token_bounds_and_canonical_encoding(self):
        token = self.sign()
        header, payload, signature = token.split(".")
        for invalid in (
            "",
            "x" * (MAX_TOKEN_BYTES + 1),
            token + ".x",
            token + "=",
            token + "\n",
            "é",
            ".".join((header + "=", payload, signature)),
        ):
            with self.subTest(length=len(invalid)):
                with self.assertRaises(Rejected):
                    self.verifier.admit(invalid, self.request)
        # Change only unused pad bits: same decoded signature, different string.
        alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        replacement = alphabet[alphabet.index(signature[-1]) + 1]
        with self.assertRaisesRegex(Rejected, "assertion_encoding"):
            self.verifier.admit(".".join((header, payload, signature[:-1] + replacement)), self.request)

    def test_concurrent_replay_has_exactly_one_winner(self):
        token = self.sign()

        def attempt(_):
            try:
                self.verifier.admit(token, self.request)
                return True
            except Rejected:
                return False

        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            outcomes = list(pool.map(attempt, range(36)))
        self.assertEqual(sum(outcomes), 1)

    def test_capacity_fails_closed(self):
        verifier = Verifier(self.key.public_key(), capacity=1)
        verifier.admit(self.sign(self.claims(verifier=verifier)), self.request)
        with self.assertRaisesRegex(Rejected, "assertion_capacity"):
            verifier.admit(self.sign(self.claims(verifier=verifier)), self.request)

    def test_wire_uses_exact_utf8_bytes(self):
        body = '{"text":"Å Ω 中文"}'.encode()
        request = Request("POST", "/echo", body, "application/json", CONTRACT, "1")
        token = self.sign(self.claims(request=request))
        parsed, supplied = Request.from_wire("POST", b"/echo", b"", self.headers(token, body), body)
        self.assertEqual(self.verifier.admit(supplied, parsed).sid, SID)

    @staticmethod
    def headers(token: str, body: bytes):
        return [
            (b"host", b"localhost:1234"),
            (b"content-length", str(len(body)).encode()),
            (b"content-type", b"application/json"),
            (b"x-pcmrp-contract", CONTRACT.encode()),
            (b"x-pcmrp-probe", b"1"),
            (b"authorization", b"Bearer " + token.encode()),
        ]

    def test_wire_rejects_ambiguous_or_additional_semantics(self):
        body = b"{}"
        token = self.sign()
        headers = self.headers(token, body)
        cases = [
            ("POST", b"/echo/", b"", headers, body),
            ("POST", b"/%65cho", b"", headers, body),
            ("post", b"/echo", b"", headers, body),
            ("POST", b"/echo", b"actor=admin", headers, body),
            ("POST", b"/echo", b"", headers, b"x" * 1025),
            ("POST", b"/echo", b"", headers, b"changed"),
        ]
        for addition in (
            (b"Authorization", b"Bearer forged"),
            (b"origin", b"https://example.invalid"),
            (b"x-user", b"Administrator"),
            (b"content-encoding", b"gzip"),
            (b"last-event-id", b"3"),
            (b"idempotency-key", b"new"),
        ):
            cases.append(("POST", b"/echo", b"", [*headers, addition], body))
        for case in cases:
            with self.subTest(method=case[0], path=case[1], headers=len(case[3])):
                with self.assertRaises(Rejected):
                    Request.from_wire(*case)

    def test_expired_ids_free_capacity_without_reopening_replay_on_clock_rollback(self):
        start = int(time.time())
        values = {"wall": float(start), "elapsed": 0.0}
        verifier = Verifier(
            self.key.public_key(), capacity=1, wall_clock=lambda: values["wall"], monotonic=lambda: values["elapsed"]
        )

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime.fromtimestamp(values["wall"], tz)

        first = self.claims(verifier=verifier)
        first.update(iat=start, nbf=start, exp=start + 10)
        with patch("jwt.api_jwt.datetime", Clock):
            verifier.admit(self.sign(first), self.request)
            values.update(wall=start + 13.0, elapsed=13.0)
            second = {**first, "iat": start + 13, "nbf": start + 13, "exp": start + 23, "jti": secrets.token_hex(16)}
            verifier.admit(self.sign(second), self.request)
            values["wall"] = float(start)
            with self.assertRaisesRegex(Rejected, "assertion_clock"):
                verifier.admit(self.sign(first), self.request)
            values["wall"] = start + 13.0
            with self.assertRaisesRegex(Rejected, "assertion_clock"):
                verifier.admit(self.sign({**second, "jti": secrets.token_hex(16)}), self.request)

    def test_private_or_weak_keys_and_bad_capacity_rejected(self):
        for key in (self.key, rsa.generate_private_key(public_exponent=65537, key_size=1024).public_key(), "pem"):
            with self.subTest(key_type=type(key).__name__):
                with self.assertRaises(ValueError):
                    Verifier(key)
        for capacity in (0, -1, True, 4097):
            with self.subTest(capacity=capacity):
                with self.assertRaises(ValueError):
                    Verifier(self.key.public_key(), capacity=capacity)

    def test_actual_framework_signer_interoperability(self):
        if not SIGNER.is_file():
            self.fail("Build the locked Framework signer fixture before running this suite.")
        with tempfile.TemporaryDirectory(prefix="pcmrp-bridge-vectors-") as directory:
            root = Path(directory)
            key_file = root / "synthetic-key.xml"
            write_signing_key(self.key, key_file)
            for request in (
                self.request,
                Request("GET", "/events", b"", "", CONTRACT, ""),
                Request("POST", "/echo", '{"text":"Å Ω 中文"}'.encode(), "application/json", CONTRACT, "1"),
            ):
                with self.subTest(path=request.path):
                    input_file = root / "request.json"
                    write_request(input_file, request, self.verifier.audience)
                    result = subprocess.run(
                        [str(SIGNER), str(key_file), str(input_file)],
                        capture_output=True,
                        text=True,
                        timeout=10,
                        check=False,
                        creationflags=subprocess.CREATE_NO_WINDOW,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    token = result.stdout.strip()
                    self.assertEqual(self.verifier.admit(token, request).sid, SID)


if __name__ == "__main__":
    unittest.main(verbosity=2)
