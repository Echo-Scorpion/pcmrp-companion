"""In-memory OIDC test issuer. Only the fixed synthetic origin can reach this private TLS server."""

import hmac
import json
import re
import runpy
import secrets
import socket
import ssl
import threading
import time
from base64 import b32decode, b32encode, urlsafe_b64encode
from contextlib import closing
from hashlib import sha256
from html import escape
from html.parser import HTMLParser
from http.client import HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qsl, urlencode, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.twofactor import InvalidToken
from cryptography.hazmat.primitives.twofactor.totp import TOTP

from book_builder.service import identity_provider
from pilot_tests.test_identity_provider import CLIENT, ISSUER, MFA

ROOT = Path(__file__).resolve().parents[2]
HOST = "login.example.invalid"
PREFIX = "/organization"
FORM = "application/x-www-form-urlencoded"


def _s256(value):
    return urlsafe_b64encode(sha256(value.encode("ascii")).digest()).decode("ascii").rstrip("=")


class Desktop:
    """The small non-browser tests reserve no callback. Chromium uses the actual Rust listener."""

    def __init__(self, port=53190):
        self.port = port
        self.verifier = secrets.token_urlsafe(32)
        self.challenge = _s256(self.verifier)
        self.state = secrets.token_urlsafe(32)
        self.nonce = secrets.token_urlsafe(32)


def authenticator(setup_key):
    """An independent test device reads only the one-time setup string."""
    secret = b32decode(setup_key)
    if len(secret) != 32:
        raise ValueError("Unexpected authenticator enrollment")
    return TOTP(secret, 6, SHA256(), 30).generate(int(time.time())).decode("ascii")


def _fields(raw):
    values = parse_qsl(raw, keep_blank_values=True, strict_parsing=True, max_num_fields=16)
    if len(dict(values)) != len(values):
        raise ValueError
    return dict(values)


def _form(path, values, *, controls="", submit=False):
    fields = "".join(f'<input type="hidden" name="{escape(k)}" value="{escape(v)}">' for k, v in values.items())
    script = "<script>document.forms[0].submit()</script>" if submit else ""
    return (
        f'<!doctype html><title>Synthetic provider</title><form method="post" action="{escape(path)}" '
        f'autocomplete="off">{fields}{controls}</form>{script}'
    )


class _Form(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.fields = {}
        self.action = None
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        item = dict(attrs)
        if tag == "form" and item["method"] == "post":
            self.action = item["action"]
        elif tag == "input" and item.get("type") == "hidden":
            self.fields[item["name"]] = item["value"]


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # Do not emit the request line, a code, or an issuer diagnostic.
        pass

    def do_GET(self):
        self._respond(False)

    def do_POST(self):
        self._respond(True)

    def _respond(self, post):
        provider = self.server.workplace
        target = urlsplit(self.path)
        token = target.path == PREFIX + "/token"
        html = "text/html; charset=utf-8"
        kind = "application/json" if token else html
        status = 200
        try:
            if self.headers.get("Host") != HOST or self.headers.get("Authorization") or self.headers.get("Cookie"):
                raise ValueError
            if post:
                size = int(self.headers["Content-Length"] or "0")
                if not 0 < size < 8192 or target.query or self.headers.get_content_type() != FORM:
                    raise ValueError
                data = _fields(self.rfile.read(size).decode("ascii"))
                if token:
                    result = provider.exchange(data)
                elif target.path == PREFIX + "/login":
                    result = provider.password_step(data)
                elif target.path == PREFIX + "/factor":
                    result = provider.factor_step(data)
                else:
                    raise ValueError
            elif target.path == PREFIX + "/authorize":
                result = provider.authorization(_fields(target.query))
            else:
                raise ValueError
        except (KeyError, ValueError, InvalidToken):
            status, result = 400, '{"error":"invalid_grant"}' if token else "Not authorized"
        raw = result.encode("ascii")
        self.send_response(status)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(raw)


class SyntheticProvider:
    def __init__(self, monkeypatch):
        self.signing_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.password = secrets.token_urlsafe(32)
        self.exchanges = 0
        self.enrollments = 0
        self.trust_leaf = True
        self._accounts = set()
        self._login = {}
        self._factors = {}
        self._codes = {}
        self._patch = monkeypatch

    def __enter__(self):
        writer = runpy.run_path(str(ROOT / "scripts/probes/service-bridge/tls_identity.py"))["write_tls_identity"]
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.minimum_version = ssl.TLSVersion.TLSv1_2
        with TemporaryDirectory() as temp:
            root = Path(temp)
            writer(root, hostname=HOST)
            self.cert = (root / "tls.pem").read_text(encoding="ascii")
            tls.load_cert_chain(root / "tls.pem", root / "tls-key.pem")
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.workplace = self
        self._server.socket = tls.wrap_socket(self._server.socket, server_side=True)
        self.port = self._server.server_port
        self._thread = threading.Thread(target=self._server.serve_forever, args=(0.05,), daemon=True)
        self._thread.start()
        self._patch.setattr(identity_provider, "HTTPSConnection", self._connection)
        return self

    def __exit__(self, *_):
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=2)
        self._accounts.clear()
        self._login.clear()
        self._factors.clear()
        self._codes.clear()

    def _connection(self, host, *, timeout, context):
        # The runtime still creates the context, verifies the hostname, makes
        # the TLS POST and parses its own response. No DNS or OS trust changes.
        if host != HOST or not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
            raise AssertionError("Unexpected identity origin or TLS context")
        if self.trust_leaf:
            context.load_verify_locations(cadata=self.cert)
        conn = HTTPSConnection(host, timeout=timeout, context=context)
        conn._create_connection = lambda *args, **kwargs: socket.create_connection(("127.0.0.1", self.port), timeout)
        return conn

    def authorization(self, data):
        expected = {
            "response_type": "code",
            "response_mode": "form_post",
            "scope": "openid",
            "client_id": CLIENT,
            "prompt": "select_account",
            "code_challenge_method": "S256",
        }
        if data.get("prompt") == "login":
            expected.update(prompt="login", max_age="0", acr_values=MFA)
        if any(not re.fullmatch("[A-Za-z0-9_-]{43}", data[k]) for k in ("state", "nonce", "code_challenge")):
            raise ValueError
        match = re.fullmatch(r"http://127\.0\.0\.1:(\d{4,5})/companion/callback", data["redirect_uri"])
        if not match or not 1024 <= int(match[1]) <= 65535:
            raise ValueError
        if {k: v for k, v in data.items() if k not in {"state", "nonce", "code_challenge", "redirect_uri"}} != expected:
            raise ValueError
        handle = secrets.token_urlsafe(24)
        self._login[handle] = data
        return _form(
            PREFIX + "/login",
            {"handle": handle},
            controls='<label>Test user<input name="account"></label><label>Test password<input name="password" '
            'type="password"></label><button>Sign in</button>',
        )

    def password_step(self, data):
        info = self._login.pop(data["handle"])
        if data["account"] not in ("person-1", "person-2") or not hmac.compare_digest(data["password"], self.password):
            raise ValueError
        info["sub"] = data["account"]
        if info["prompt"] != "login":
            return self._grant(info, ["pwd"])
        if info["sub"] in self._accounts:
            raise ValueError
        handle, secret = secrets.token_urlsafe(24), secrets.token_bytes(32)
        self._factors[handle] = info, secret
        return _form(
            PREFIX + "/factor",
            {"handle": handle},
            controls=f'<output id="setup">{b32encode(secret).decode("ascii")}</output>'
            '<label>Authenticator code<input name="otp" inputmode="numeric"></label><button>Confirm setup</button>',
        )

    def factor_step(self, data):
        info, secret = self._factors.pop(data["handle"])
        if not data.get("otp"):
            return _form(info["redirect_uri"], {"state": info["state"], "error": "access_denied"}, submit=True)
        totp = TOTP(secret, 6, SHA256(), 30)
        now = int(time.time())
        value = data["otp"].encode("ascii")
        try:
            totp.verify(value, now)
        except InvalidToken:
            # A form can cross a 30-second boundary. Each handle is valid once.
            totp.verify(value, now - 30)
        self._accounts.add(info["sub"])
        self.enrollments += 1
        return self._grant(info, ["pwd", "otp", "mfa"])

    def _grant(self, info, methods):
        code = secrets.token_urlsafe(32) + "+/="
        self._codes[code] = info, int(time.time()), methods
        return _form(info["redirect_uri"], {"state": info["state"], "code": code}, submit=True)

    def exchange(self, data):
        info, authenticated, methods = self._codes.pop(data.pop("code"))
        verifier = data.pop("code_verifier")
        if data != {"grant_type": "authorization_code", "client_id": CLIENT, "redirect_uri": info["redirect_uri"]}:
            raise ValueError
        now = int(time.time())
        if not hmac.compare_digest(_s256(verifier), info["code_challenge"]) or now - authenticated > 60:
            raise ValueError
        claims = {
            "iss": ISSUER,
            "aud": CLIENT,
            "sub": info["sub"],
            "auth_time": authenticated,
            "iat": now,
            "exp": now + 240,
            "nonce": info["nonce"],
            "amr": methods,
        }
        if "mfa" in methods:
            claims["acr"] = MFA
        signed = jwt.encode(claims, self.signing_key, algorithm="RS256", headers={"kid": "fixture-1"})
        self.exchanges += 1
        return json.dumps({"id_token": signed, "token_type": "Bearer", "access_token": secrets.token_urlsafe(32)})

    def _page(self, route, data=None):
        with closing(self._connection(HOST, timeout=4, context=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT))) as conn:
            if data is None:
                conn.request("GET", route)
            else:
                conn.request("POST", route, body=urlencode(data), headers={"Content-Type": FORM})
            response = conn.getresponse()
            if response.status != 200 or response.getheader("Cache-Control") != "no-store":
                raise AssertionError("Private TLS provider rejected a form")
            return response.read().decode("ascii")

    def sign_in(self, url, account="person-1", *, cancel_enrollment=False):
        """Drive the TLS forms without a browser in the default test suite."""
        if not url.startswith(ISSUER + "/authorize?"):
            raise AssertionError("Unexpected sign-in origin")
        request = _fields(urlsplit(url).query)
        login = _Form(self._page(url.removeprefix("https://" + HOST)))
        page = self._page(login.action, login.fields | {"account": account, "password": self.password})
        next_form = _Form(page)
        if request["prompt"] == "login":
            setup = re.search(r'<output id="setup">([A-Z2-7=]+)</output>', page)
            if next_form.action != PREFIX + "/factor" or not setup:
                raise AssertionError("Authenticator enrollment was not offered")
            otp = "" if cancel_enrollment else authenticator(setup[1])
            next_form = _Form(self._page(next_form.action, next_form.fields | {"otp": otp}))
        if next_form.action != request["redirect_uri"] or next_form.fields["state"] != request["state"]:
            raise AssertionError("Unexpected callback")
        if cancel_enrollment and next_form.fields.get("error") == "access_denied":
            return None
        return next_form.fields["code"]
