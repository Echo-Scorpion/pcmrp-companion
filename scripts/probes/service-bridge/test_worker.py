"""Source/frozen worker parity through actual TLS and Framework signing/forwarding."""

from __future__ import annotations

import http.client
import json
import os
import ssl
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from admission import CONTRACT, Request
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fixture_support import native_process, write_request, write_signing_key, write_tls_identity

FROZEN = os.environ.get("PCMRP_BRIDGE_FROZEN")
HERE = Path(__file__).resolve().parent
IIS_FIXTURE = HERE / "iis-tests/bin/Release/net481/Pcmrp.IisBridgeTests.exe"


class WorkerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.receipts = {}
        identity = subprocess.run(
            [str(IIS_FIXTURE), "--identity"], capture_output=True, timeout=5, creationflags=subprocess.CREATE_NO_WINDOW
        )
        if identity.returncode != 0:
            raise RuntimeError("Adapter fixture could not read its own Windows identity")
        cls.sid = identity.stdout.decode().strip()

    def native(self, root, ready, request, *, forward=True, sid=None):
        input_file = root / "request.json"
        transport = (
            {"endpoint": ready["endpoint"], "certificate_sha256": ready["certificate_sha256"]} if forward else {}
        )
        write_request(input_file, request, ready["audience"], sid=self.sid if sid is None else sid, **transport)
        process = native_process(root / "signer.xml", input_file)
        try:
            out, error = process.communicate(timeout=9)
            self.assertEqual(process.returncode, 0, error.decode())
            return out
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=3)
            process.stdout.close()
            process.stderr.close()

    @staticmethod
    def private_get(root, ready, token=None, path="/whoami"):
        port = int(ready["endpoint"].split(":")[-1].strip("/"))
        context = ssl.create_default_context(cafile=str(root / "tls.pem"))
        connection = http.client.HTTPSConnection("127.0.0.1", port, context=context, timeout=3)
        try:
            connection.putrequest("GET", path, skip_accept_encoding=True)
            connection.putheader("X-PCMRP-Contract", CONTRACT)
            if token is not None:
                connection.putheader("Authorization", "Bearer " + token)
            connection.endheaders()
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    @staticmethod
    def ready(process, root):
        deadline = time.monotonic() + 12
        while process.poll() is None and time.monotonic() < deadline:
            try:
                return json.loads((root / "ready.json").read_text(encoding="utf-8"))
            except (FileNotFoundError, json.JSONDecodeError):
                time.sleep(0.02)
        raise AssertionError("Owned worker did not publish readiness")

    @staticmethod
    def start(command, root):
        return subprocess.Popen(
            [*command, "--root", str(root)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

    def exercise(self, command):
        with tempfile.TemporaryDirectory(prefix="bridge-worker-") as directory:
            root = Path(directory)
            write_tls_identity(root)
            write_signing_key(self.key, root / "signer.xml")
            (root / "signer-public.pem").write_bytes(
                self.key.public_key().public_bytes(
                    serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
                )
            )
            (root / "fixture.json").write_text(
                json.dumps({"synthetic": True, "allowed_sid": self.sid}), encoding="utf-8"
            )
            process = self.start(command, root)
            try:
                ready = self.ready(process, root)
                self.assertEqual(ready["jwt_version"], "2.15.0")
                who = Request("GET", "/whoami", b"", "", CONTRACT, "")
                identity = json.loads(self.native(root, ready, who))
                self.assertEqual(identity["sid"], self.sid)
                body = '{"text":"Å Ω 中文"}'.encode()
                self.assertEqual(
                    self.native(root, ready, Request("POST", "/echo", body, "application/json", CONTRACT, "1")), body
                )
                frames = self.native(root, ready, Request("GET", "/events", b"", "", CONTRACT, ""))
                self.assertEqual(
                    [line for line in frames.splitlines() if line.startswith(b"id:")], [b"id: 1", b"id: 2", b"id: 3"]
                )
                self.assertEqual(self.private_get(root, ready)[0], 401)
                token = self.native(root, ready, who, forward=False).decode().strip()
                self.assertEqual(self.private_get(root, ready, token)[0], 200)
                self.assertEqual(self.private_get(root, ready, token)[0], 401)
                wrong_person = self.native(root, ready, who, forward=False, sid="S-1-5-21-1-2-3-1002").decode().strip()
                self.assertEqual(self.private_get(root, ready, wrong_person)[0], 403)
                adapter_config = root / "adapter.json"
                adapter_config.write_text(
                    json.dumps({name: ready[name] for name in ("endpoint", "certificate_sha256", "audience")}),
                    encoding="utf-8",
                )
                adapter = subprocess.run(
                    [str(IIS_FIXTURE), str(root / "signer.xml"), str(adapter_config)],
                    capture_output=True,
                    timeout=12,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
                self.assertEqual(adapter.returncode, 0, adapter.stderr.decode())
                adapter_receipt = json.loads(adapter.stdout)
                self.assertEqual(
                    adapter_receipt,
                    {
                        "principalMatched": True,
                        "interleavedEcho": True,
                        "incrementalEvents": True,
                        "disconnectCompleted": True,
                    },
                )
                # Kill only this fixture's retained process handle; restart with
                # the same keys/enrollment and prove a fresh verifier audience.
                previous_token = self.native(root, ready, who, forward=False).decode().strip()
                previous_audience = ready["audience"]
                process.kill()
                process.wait(timeout=3)
                process.stdout.close()
                process.stderr.close()
                (root / "ready.json").unlink()
                (root / "audience.txt").unlink()
                process = self.start(command, root)
                ready = self.ready(process, root)
                self.assertNotEqual(ready["audience"], previous_audience)
                self.assertEqual(self.private_get(root, ready, previous_token)[0], 401)
                self.assertEqual(json.loads(self.native(root, ready, who)), identity)
                (root / "stop.request").write_text("stop owned fixture", encoding="ascii")
                out, error = process.communicate(timeout=6)
                self.assertEqual(process.returncode, 0, error.decode())
                self.assertEqual(json.loads(out), {"synthetic": True, "shutdown_complete": True})
                return {
                    "identity": identity,
                    "echo": body.decode(),
                    "frames": frames.decode(),
                    "anonymous_rejected": True,
                    "replay_rejected": True,
                    "unenrolled_denied": True,
                    "jwt_version": ready["jwt_version"],
                    "shutdown_complete": True,
                    "adapter": adapter_receipt,
                    "failed_worker_recovered": True,
                    "previous_boot_rejected": True,
                }
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=3)
                process.stdout.close()
                process.stderr.close()

    def test_source_worker(self):
        self.receipts["source"] = self.exercise([sys.executable, str(HERE / "run_fixture.py")])

    @unittest.skipUnless(FROZEN, "Set PCMRP_BRIDGE_FROZEN to exercise the separately built worker")
    def test_frozen_worker(self):
        self.assertTrue(Path(FROZEN).is_file(), "Configured frozen worker is missing")
        self.receipts["frozen"] = self.exercise([FROZEN])

    @unittest.skipUnless(FROZEN, "Frozen parity requires the separately built worker")
    def test_z_matching_receipts(self):
        self.assertEqual(set(self.receipts), {"source", "frozen"})
        self.assertEqual(self.receipts["source"], self.receipts["frozen"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
