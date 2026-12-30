"""ASGI admission, independent lanes, disconnect and deadline checks."""

from __future__ import annotations

import asyncio
import secrets
import time
import unittest

import jwt
from admission import CONTRACT, ISSUER, KEY_ID, TOKEN_TYPE, Request, Verifier
from backend import ProofBackend
from cryptography.hazmat.primitives.asymmetric import rsa

SID = "S-1-5-21-1-2-3-1001"


class BackendTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    async def asyncSetUp(self):
        self.verifier = Verifier(self.key.public_key())
        self.app = ProofBackend(self.verifier, "localhost:1234", SID)

    def scope(self, path="/whoami", body=b""):
        echo = path == "/echo"
        request = Request(
            "POST" if echo else "GET", path, body, "application/json" if echo else "", CONTRACT, "1" if echo else ""
        )
        now = int(time.time())
        token = jwt.encode(
            {
                "iss": ISSUER,
                "aud": self.verifier.audience,
                "sub": SID,
                "iat": now,
                "nbf": now,
                "exp": now + 10,
                "jti": secrets.token_hex(16),
                **request.bindings(),
            },
            self.key,
            algorithm="RS256",
            headers={"kid": KEY_ID, "typ": TOKEN_TYPE},
        )
        headers = [
            (b"host", b"localhost:1234"),
            (b"x-pcmrp-contract", CONTRACT.encode()),
            (b"authorization", b"Bearer " + token.encode()),
        ]
        if echo:
            headers += [
                (b"content-length", str(len(body)).encode()),
                (b"content-type", b"application/json"),
                (b"x-pcmrp-probe", b"1"),
            ]
        return {
            "type": "http",
            "scheme": "https",
            "client": ("127.0.0.1", 12345),
            "raw_path": path.encode(),
            "path": path,
            "method": request.method,
            "query_string": b"",
            "headers": headers,
        }

    async def call(self, scope, body=b""):
        messages = []
        incoming = asyncio.Queue()
        await incoming.put({"type": "http.request", "body": body})

        async def send(message):
            messages.append(message)

        await self.app(scope, incoming.get, send)
        return messages

    async def test_identity_echo_and_incremental_events(self):
        messages = await self.call(self.scope())
        self.assertEqual(messages[0]["status"], 200)
        self.assertIn(SID.encode(), messages[1]["body"])
        body = '{"text":"Ω"}'.encode()
        messages = await self.call(self.scope("/echo", body), body)
        self.assertEqual(messages[1]["body"], body)
        started = time.monotonic()
        messages = await self.call(self.scope("/events"))
        self.assertEqual([m["body"].split(b"\n")[0] for m in messages[1:-1]], [b"id: 1", b"id: 2", b"id: 3"])
        self.assertGreater(time.monotonic() - started, 0.45)
        self.assertEqual(self.app._active, {"short": 0, "stream": 0})

    async def test_untrusted_transport_authority_and_assertion_fail_before_identity(self):
        for change, status in (
            ({"scheme": "http"}, 400),
            ({"client": ("192.0.2.1", 1234)}, 400),
            ({"query_string": b"sid=admin"}, 400),
            ({"raw_path": b"/%77hoami"}, 400),
        ):
            with self.subTest(change=change):
                messages = await self.call({**self.scope(), **change})
                self.assertEqual(messages[0]["status"], status)
                self.assertNotIn(SID.encode(), messages[-1]["body"])
        for header in (b"host", b"authorization"):
            scope = self.scope()
            scope["headers"] = [(name, value) for name, value in scope["headers"] if name != header]
            messages = await self.call(scope)
            self.assertEqual(messages[0]["status"], 401 if header == b"authorization" else 400)

    async def test_replay_is_denied(self):
        scope = self.scope()
        self.assertEqual((await self.call(scope))[0]["status"], 200)
        result = await self.call(scope)
        self.assertEqual(result[0]["status"], 401)
        self.assertIn(b"assertion_replay", result[-1]["body"])

    async def test_valid_signature_does_not_authorize_an_unenrolled_person(self):
        self.app = ProofBackend(self.verifier, "localhost:1234", "S-1-5-21-1-2-3-1002")
        result = await self.call(self.scope())
        self.assertEqual(result[0]["status"], 403)
        self.assertNotIn(SID.encode(), result[-1]["body"])

    async def test_two_streams_reserve_a_short_request_lane(self):
        started = asyncio.Queue()
        release = asyncio.Event()
        requests = []

        async def hold(message):
            if message["type"] == "http.response.start":
                await started.put(True)
                await release.wait()

        for _ in range(2):
            queue = asyncio.Queue()
            await queue.put({"type": "http.request", "body": b""})
            requests.append(asyncio.create_task(self.app(self.scope("/events"), queue.get, hold)))
        try:
            await asyncio.wait_for(started.get(), 0.5)
            await asyncio.wait_for(started.get(), 0.5)
            self.assertEqual((await self.call(self.scope("/events")))[0]["status"], 503)
            self.assertEqual((await self.call(self.scope()))[0]["status"], 200)
        finally:
            release.set()
            await asyncio.gather(*requests)
        self.assertEqual(self.app._active, {"short": 0, "stream": 0})

    async def test_disconnect_after_first_event_finishes_and_releases_capacity(self):
        queue = asyncio.Queue()
        await queue.put({"type": "http.request", "body": b""})
        messages = []

        async def send(message):
            messages.append(message)
            if message.get("body", b"").startswith(b"id: 1"):
                await queue.put({"type": "http.disconnect"})

        await asyncio.wait_for(self.app(self.scope("/events"), queue.get, send), 0.5)
        self.assertEqual(len([message for message in messages if message.get("body", b"").startswith(b"id:")]), 1)
        self.assertEqual(self.app._active["stream"], 0)

    async def test_broken_send_and_cancel_do_not_leak_slot_or_start_twice(self):
        queue = asyncio.Queue()
        await queue.put({"type": "http.request", "body": b""})

        async def broken(_):
            raise OSError("synthetic disconnect")

        await self.app(self.scope(), queue.get, broken)
        self.assertEqual(self.app._active["short"], 0)
        starts = []
        await queue.put({"type": "http.request", "body": b""})

        async def blocked(message):
            starts.append(message)
            await asyncio.Event().wait()

        await asyncio.wait_for(self.app(self.scope(), queue.get, blocked), 1.5)
        self.assertEqual(len(starts), 1)
        self.assertEqual(self.app._active["short"], 0)

    async def test_stalled_and_oversized_body_reject_and_free_slot(self):
        queue = asyncio.Queue()
        sent = []

        async def send(message):
            sent.append(message)

        await asyncio.wait_for(self.app(self.scope(), queue.get, send), 2.5)
        self.assertEqual(sent[0]["status"], 400)
        self.assertIn(b"proof_timeout", sent[-1]["body"])
        sent = await self.call(self.scope("/echo", b"x" * 1025), b"x" * 1025)
        self.assertEqual(sent[0]["status"], 400)
        self.assertEqual(self.app._active["short"], 0)

    async def test_cancel_in_progress_releases_slot(self):
        queue = asyncio.Queue()

        async def send(_):
            self.fail("Cancelled body read must not send a response")

        task = asyncio.create_task(self.app(self.scope(), queue.get, send))
        await asyncio.sleep(0)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.app._active["short"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
