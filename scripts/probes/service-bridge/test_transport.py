"""Actual Framework HTTPS to Uvicorn: fixed identity, TLS rejection and events."""

from __future__ import annotations

import asyncio
import http.client
import queue
import ssl
import tempfile
import threading
import time
import unittest
from pathlib import Path

from admission import CONTRACT, Request
from cryptography.hazmat.primitives.asymmetric import rsa
from fixture_support import SID, native_process, tls_backend, write_request, write_signing_key


class TransportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def run_native(self, root, server, request):
        key_file, request_file = root / "signer.xml", root / "request.json"
        write_signing_key(self.key, key_file)
        write_request(
            request_file,
            request,
            server["audience"],
            endpoint=server["endpoint"],
            certificate_sha256=server["certificate_sha256"],
        )
        process = native_process(key_file, request_file)
        try:
            out, error = process.communicate(timeout=9)
            return process.returncode, out, error
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=3)
            process.stdout.close()
            process.stderr.close()

    def test_native_identity_and_exact_echo(self):
        with tempfile.TemporaryDirectory(prefix="bridge-tls-") as directory:
            root = Path(directory)
            with tls_backend(root, self.key) as server:
                for request in (
                    Request("GET", "/whoami", b"", "", CONTRACT, ""),
                    Request("POST", "/echo", '{"text":"Å Ω 中文"}'.encode(), "application/json", CONTRACT, "1"),
                ):
                    with self.subTest(path=request.path):
                        code, out, error = self.run_native(root, server, request)
                        self.assertEqual(code, 0, (error.decode(), server["observations"]))
                        if request.path == "/echo":
                            self.assertEqual(out, request.body)
                        else:
                            self.assertIn(SID.encode(), out)

    def test_anonymous_loopback_still_requires_assertion(self):
        with tempfile.TemporaryDirectory(prefix="bridge-anonymous-") as directory:
            root = Path(directory)
            with tls_backend(root, self.key) as server:
                context = ssl.create_default_context(cafile=str(server["certificate_file"]))
                connection = http.client.HTTPSConnection("127.0.0.1", server["port"], context=context, timeout=3)
                try:
                    connection.putrequest("GET", "/whoami", skip_accept_encoding=True)
                    connection.putheader("X-PCMRP-Contract", CONTRACT)
                    connection.endheaders()
                    response = connection.getresponse()
                    self.assertEqual(response.status, 401, server["observations"])
                    self.assertNotIn(SID.encode(), response.read())
                finally:
                    connection.close()

    def test_certificate_pin_name_expiry_and_usage_rejected(self):
        for options in (
            {"wrong_pin": True},
            {"hostname": "example.invalid"},
            {"expired": True},
            {"server_usage": False},
        ):
            with self.subTest(options=options), tempfile.TemporaryDirectory(prefix="bridge-bad-tls-") as directory:
                root = Path(directory)
                with tls_backend(
                    root, self.key, **{key: value for key, value in options.items() if key != "wrong_pin"}
                ) as server:
                    if options.get("wrong_pin"):
                        server["certificate_sha256"] = "0" * 64
                    code, out, error = self.run_native(root, server, Request("GET", "/whoami", b"", "", CONTRACT, ""))
                    self.assertEqual(code, 1)
                    self.assertEqual(out, b"")
                    self.assertEqual(error.strip(), b"Synthetic signing fixture rejected its input.")
                    self.assertEqual(server["observations"], [], "TLS rejection must precede assertion forwarding")

    def test_redirect_metadata_size_and_stalled_response_fail(self):
        for failure in ("redirect", "type", "header", "size", "stall"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory(prefix="bridge-upstream-") as directory:
                root = Path(directory)

                def factory(_verifier, _port, mode=failure):
                    async def faulty(scope, receive, send):
                        if scope["type"] == "lifespan":
                            while True:
                                item = await receive()
                                if item["type"] == "lifespan.startup":
                                    await send({"type": "lifespan.startup.complete"})
                                else:
                                    await send({"type": "lifespan.shutdown.complete"})
                                    return
                        if mode == "stall":
                            while (await receive())["type"] != "http.disconnect":
                                await asyncio.sleep(0)
                            return
                        headers = [(b"content-type", b"text/html" if mode == "type" else b"application/json")]
                        if mode == "redirect":
                            headers += [(b"location", b"https://example.invalid/never-follow")]
                        if mode == "header":
                            headers += [(b"x-caller-role", b"Administrator")]
                        await send(
                            {
                                "type": "http.response.start",
                                "status": 302 if mode == "redirect" else 200,
                                "headers": headers,
                            }
                        )
                        await send({"type": "http.response.body", "body": b"x" * (2049 if mode == "size" else 2)})

                    return faulty

                with tls_backend(root, self.key, app_factory=factory) as server:
                    start = time.monotonic()
                    code, out, _ = self.run_native(root, server, Request("GET", "/whoami", b"", "", CONTRACT, ""))
                    self.assertEqual(code, 1)
                    self.assertLess(time.monotonic() - start, 8)
                    if failure != "size":
                        self.assertEqual(out, b"")
                    else:
                        self.assertLessEqual(len(out), 2048)

    def test_frames_arrive_incrementally_through_framework(self):
        with tempfile.TemporaryDirectory(prefix="bridge-events-") as directory:
            root = Path(directory)
            with tls_backend(root, self.key) as server:
                key_file, request_file = root / "signer.xml", root / "events.json"
                write_signing_key(self.key, key_file)
                write_request(
                    request_file,
                    Request("GET", "/events", b"", "", CONTRACT, ""),
                    server["audience"],
                    endpoint=server["endpoint"],
                    certificate_sha256=server["certificate_sha256"],
                )
                process = native_process(key_file, request_file)
                arrivals = queue.Queue()
                started = time.monotonic()

                def read_frames():
                    frame = bytearray()
                    while chunk := process.stdout.read(1):
                        frame.extend(chunk)
                        if frame.endswith(b"\n\n"):
                            arrivals.put((time.monotonic() - started, bytes(frame)))
                            frame.clear()

                reader = threading.Thread(target=read_frames, daemon=True)
                reader.start()
                try:
                    frames = [arrivals.get(timeout=7) for _ in range(3)]
                    self.assertEqual([frame[1].split(b"\n")[0] for frame in frames], [b"id: 1", b"id: 2", b"id: 3"])
                    self.assertGreater(frames[1][0] - frames[0][0], 0.1)
                    self.assertGreater(frames[2][0] - frames[1][0], 0.1)
                    self.assertEqual(process.wait(timeout=2), 0, process.stderr.read().decode())
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait(timeout=3)
                    reader.join(timeout=2)
                    process.stdout.close()
                    process.stderr.close()
                    self.assertFalse(reader.is_alive(), "Owned output reader did not finish")


if __name__ == "__main__":
    unittest.main(verbosity=2)
