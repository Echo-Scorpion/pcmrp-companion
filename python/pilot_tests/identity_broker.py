"""Private SAML and OIDC interoperability with one pinned, isolated Keycloak process."""

import json
import runpy
import shutil
import socket
import ssl
from base64 import b32encode, b64encode
from contextlib import contextmanager
from hashlib import sha256
from http.client import HTTPSConnection
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from book_builder.service import identity_config, identity_provider
from pilot_tests.identity_broker_tools import running, tools
from pilot_tests.identity_chromium import _pipe
from pilot_tests.identity_https import HOST, ROOT, authenticator
from pilot_tests.identity_realms import ISSUER, Person, broker_realm, source_realm
from pilot_tests.test_identity_provider import CLIENT, FIRST, MFA, SECOND

WRITE_CERT = runpy.run_path(str(ROOT / "scripts/probes/service-bridge/tls_identity.py"))["write_tls_identity"]


def _signer(work, realm):
    # Separate, per-run, synthetic realm signing identities. Keycloak handles
    # the protocol, signature generation and SAML verification internally.
    folder = work / realm
    folder.mkdir()
    certificate = WRITE_CERT(folder, hostname=HOST)
    key = (folder / "tls-key.pem").read_text("ascii").splitlines()[1:-1]
    return ("".join(key), b64encode(certificate.public_bytes(Encoding.DER)).decode("ascii")), certificate.public_key()


class Setup:
    def __init__(self, work, kc):
        self.people = [Person("fixture-a"), Person("fixture-b")]
        self.instance = uuid4()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        tls = WRITE_CERT(work, hostname=HOST)
        self.certificate = tls.public_bytes(Encoding.PEM).decode("ascii")
        spki = tls.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        self.pin = b64encode(sha256(spki).digest()).decode("ascii")
        source, _ = _signer(work, "source")
        bridge, self.key = _signer(work, "bridge")
        directory = kc / "data/import"
        directory.mkdir(parents=True, exist_ok=True)
        for realm in (source_realm(self.people, source, bridge), broker_realm(self.people, source, bridge)):
            (directory / (realm["realm"] + "-realm.json")).write_text(json.dumps(realm), encoding="ascii")

    def connection(self, host, *, timeout, context):
        if host != HOST or not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
            raise AssertionError("Unexpected private TLS configuration")
        context.load_verify_locations(cadata=self.certificate)
        conn = HTTPSConnection(host, timeout=timeout, context=context)
        conn._create_connection = lambda *a, **kw: socket.create_connection(("127.0.0.1", self.port), timeout)
        return conn

    def ready(self):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        conn = self.connection(HOST, timeout=2, context=context)
        try:
            conn.request("GET", "/realms/bridge/protocol/openid-connect/certs")
            response = conn.getresponse()
            if response.status != 200:
                return False
            body = json.loads(response.read(65537))
        except ssl.SSLError:
            raise
        except OSError:
            return False
        finally:
            conn.close()
        expected = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.key))
        found = [
            j
            for j in body["keys"]
            if j["use"] == "sig" and j["alg"] == "RS256" and j["n"] == expected["n"] and j["e"] == expected["e"]
        ]
        if len(found) != 1:
            raise AssertionError("Issuer does not advertise its assigned signing key")
        self.public = expected | {"alg": "RS256", "kid": found[0]["kid"], "use": "sig"}
        return True

    def configuration(self, proof, instance=None, sids=(FIRST, SECOND)):
        instance = instance or self.instance
        raw = {
            "schema": "companion-identity-1",
            "instance_id": str(instance),
            "mode": "required_mfa",
            "provider": "Synthetic broker",
            "issuer": ISSUER,
            "authorization_endpoint": ISSUER + "/protocol/openid-connect/auth",
            "token_endpoint": ISSUER + "/protocol/openid-connect/token",
            "client_id": CLIENT if proof else CLIENT + "-incomplete",
            "mfa_acr": MFA,
            "keys": [self.public],
            "bindings": [
                {"subject": person.subject, "sid": sid} for person, sid in zip(self.people, sids, strict=True)
            ],
        }
        return identity_config.parse(json.dumps(raw).encode("ascii"), instance)


@contextmanager
def broker(monkeypatch):
    with tools() as (work, kc, jdk), monkeypatch.context() as patch:
        setup = Setup(work, kc)
        patch.setattr(identity_provider, "HTTPSConnection", setup.connection)
        with running(work, kc, jdk, setup.port, setup.ready):
            yield setup


def receive(setup, desktop, person, url):
    node = shutil.which("node")
    if not node:
        raise AssertionError("A local Node runtime is required")
    with _pipe([node, ROOT / "scripts/quality/company-sign-in/broker.mjs"]) as (send, read):
        send(
            json.dumps(
                {
                    "url": url,
                    "port": setup.port,
                    "pin": setup.pin,
                    "name": person.name,
                    "callbackPort": desktop.port,
                    "password": person.password,
                }
            )
        )
        for stage in ("loaded", "browser", "open", "login", "submitted", "factor"):
            if read() != stage:
                raise AssertionError("Unexpected private broker stage")
        # Start this rehearsal receiver's 21-second deadline only after cold
        # browser and Java initialization. The port was bound before the request.
        desktop._send(desktop.state)
        send(authenticator(b32encode(person.seed.encode("ascii"))))
        if read() != "ok":
            raise AssertionError("Broker did not complete the private handoff")
    return desktop._read()
