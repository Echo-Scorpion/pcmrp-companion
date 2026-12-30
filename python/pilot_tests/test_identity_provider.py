"""Ephemeral provider keys, scripted HTTPS, no browser, live issuer, credentials or database."""

import json
import sys
import time
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from book_builder.service import identity_config as config
from book_builder.service import identity_provider as provider

FIRST = "S-1-5-21-1-2-3-1001"
SECOND = "S-1-5-21-1-2-3-1002"
ISSUER = "https://login.example.invalid/organization"
CLIENT = "fixture-desktop"
MFA = "urn:example:two-factor"


def settings(instance, key, mode="optional", sids=(FIRST, SECOND)):
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    return {
        "schema": "companion-identity-1",
        "instance_id": str(instance),
        "mode": mode,
        "provider": "Example workplace",
        "issuer": ISSUER,
        "client_id": CLIENT,
        "authorization_endpoint": ISSUER + "/authorize",
        "token_endpoint": ISSUER + "/token",
        "keys": [public | {"kid": "fixture-1", "use": "sig", "alg": "RS256"}],
        "bindings": [{"subject": "person-" + str(n + 1), "sid": sid} for n, sid in enumerate(sids)],
        "mfa_acr": MFA if mode == "required_mfa" else None,
    }


def token(key, nonce, changes=None):
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "aud": CLIENT,
        "sub": "person-1",
        "iat": now,
        "exp": now + 600,
        "nonce": nonce,
        "auth_time": now,
        "acr": MFA,
        "amr": ["mfa", "pwd", "hwk"],
    }
    return jwt.encode(claims | (changes or {}), key, algorithm="RS256", headers={"kid": "fixture-1"})


class ProviderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.signer = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.instance = uuid4()

    def setUp(self):
        self.fields = settings(self.instance, self.signer, "required_mfa")
        self.config = self.parse(self.fields)
        self.nonce = "q" * 43
        self.started = int(time.time())

    def parse(self, data):
        return config.parse(json.dumps(data).encode(), self.instance)

    def result(self, changes=None, key=None):
        raw = token(key or self.signer, self.nonce, changes)
        return provider.verify(self.config, raw, sha256(self.nonce.encode()).digest(), self.started)

    def test_explicit_binding_is_the_only_source_of_identity(self):
        result = self.result(
            {"email": "second@example.invalid", "preferred_username": "person-2", "roles": ["Administrator"]}
        )
        self.assertEqual(result.sid, FIRST)
        self.assertTrue(result.mfa)
        self.assertNotIn("person-1", repr(self.config))
        self.assertNotIn(FIRST, repr(result))

    def test_no_endpoint_overrides_or_ambiguous_enrollment(self):
        for changes in [
            {"instance_id": str(uuid4())},
            {"bindings": [self.fields["bindings"][0]] * 2},
            {"keys": self.fields["keys"] * 2},
            {"mfa_acr": None},
            {"keys": []},
            {"client_secret": "example"},
            {"keys": [self.fields["keys"][0] | {"key_ops": ["sign"]}]},
            {"keys": [self.fields["keys"][0] | {"e": "AQAB."}]},
            {"keys": [self.fields["keys"][0] | {"d": "unexpected"}]},
            {"issuer": "http://login.example.invalid/"},
            {"token_endpoint": ISSUER + "?return_to=elsewhere"},
            {"token_endpoint": "https://other.example.invalid/token"},
            {"authorization_endpoint": "https://name@login.example.invalid/authorize"},
        ]:
            with self.assertRaises(ValueError):
                self.parse(self.fields | changes)

    def test_file_changes_and_duplicate_enrollment_field_are_refused(self):
        raw = json.dumps(self.fields).encode()
        source = Path("fixture-only")
        with patch.object(config, "read_bytes", return_value=raw) as read:
            selected = config.parse(raw, self.instance, source)
            self.assertTrue(selected.current())
            read.return_value = raw + b" "
            self.assertFalse(selected.current())
            read.side_effect = FileNotFoundError
            self.assertFalse(selected.current())
        with self.assertRaises(ValueError):
            config.parse(b'{"mode":"off",' + raw[1:], self.instance)

    def test_authentication_claims_are_independent_of_profile_email(self):
        for changes in [
            {"iss": ISSUER + "-other"},
            {"aud": "other"},
            {"aud": [CLIENT, "other"]},
            {"azp": "other"},
            {"nonce": "other"},
            {"sub": "unmapped", "email": "person-1@example.invalid"},
            {"exp": self.started - 300},
            {"iat": self.started - 3600},
            {"iat": self.started + 900},
            {"amr": ["pwd"]},
            {"amr": "mfa"},
            {"acr": "0"},
            {"acrs": ["c1"], "amr": []},
            {"auth_time": self.started - 3600},
            {"auth_time": self.started + 900},
        ]:
            with self.subTest(fields=list(changes)), self.assertRaises(provider.InvalidIdentity):
                self.result(changes)
        with self.assertRaises(provider.InvalidIdentity):
            self.result(key=rsa.generate_private_key(public_exponent=65537, key_size=2048))

    def test_optional_provider_still_requires_a_verified_subject_and_fresh_issuance(self):
        self.config = self.parse(settings(self.instance, self.signer))
        self.assertFalse(self.result({"amr": [], "acr": "0"}).mfa)
        with self.assertRaises(provider.InvalidIdentity):
            self.result({"sub": "unknown"})

    def test_authorization_uses_external_browser_form_post_and_pkce(self):
        url = provider.authorize_url(self.config, 49152, "d" * 43, "s" * 43, self.nonce)
        query = parse_qs(urlsplit(url).query, strict_parsing=True)
        self.assertEqual(query["redirect_uri"], ["http://127.0.0.1:49152/companion/callback"])
        self.assertEqual(query["response_mode"], ["form_post"])
        self.assertEqual(query["response_type"], ["code"])
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertEqual(query["scope"], ["openid"])
        self.assertEqual(query["nonce"], [self.nonce])
        self.assertEqual(query["acr_values"], [MFA])
        self.assertNotIn("code_verifier", query)
        self.assertNotIn("client_secret", query)

    def test_callback_fields_are_strict_and_redacted_on_failure(self):
        from book_builder.service.identity_auth import CompanySignInFinish

        reply = {"state": self.nonce, "code": "fixture+code.value", "code_verifier": "v" * 43}
        parsed = CompanySignInFinish.model_validate_json(json.dumps(reply))
        for secret in reply.values():
            self.assertNotIn(secret, repr(parsed))
        for change in ({"code": "fixture+code.value\n"}, {"code_verifier": "v" * 42}, {"provider": "custom"}):
            with self.assertRaises(ValueError) as exc:
                CompanySignInFinish.model_validate_json(json.dumps(reply | change))
            for secret in reply.values():
                self.assertNotIn(secret, str(exc.exception))

    def test_form_encoded_single_use_exchange_never_follows_redirects(self):
        with (
            patch.object(provider, "HTTPSConnection") as factory,
            patch.object(provider.ssl.SSLContext, "load_default_certs"),
        ):
            endpoint = factory.return_value
            response = Mock(status=200)
            response.getheader.return_value = "application/json; charset=utf-8"
            response.read.return_value = b'{"id_token":"fake.token.value","access_token":"unused"}'
            endpoint.getresponse.return_value = response
            self.assertEqual(provider.redeem(self.config, 49152, "a+code&x=1", "v" * 43), "fake.token.value")
            args = endpoint.request.call_args
            self.assertEqual(args.args[:2], ("POST", "/organization/token"))
            sent = parse_qs(args.kwargs["body"].decode("ascii"))
            self.assertEqual(sent["code"], ["a+code&x=1"])
            self.assertEqual(sent["code_verifier"], ["v" * 43])
            self.assertNotIn("client_secret", sent)
            response.status = 302
            with self.assertRaises(provider.ProviderUnavailable):
                provider.redeem(self.config, 49152, "another", "v" * 43)
            self.assertEqual(factory.call_count, 2)
            self.assertEqual(endpoint.close.call_count, 2)


if __name__ == "__main__":
    unittest.main()
