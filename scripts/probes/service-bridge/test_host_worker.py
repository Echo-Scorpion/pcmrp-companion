"""Actual source/frozen service entry point, using disposable enrollment only."""

from __future__ import annotations

import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

import test_worker
from admission import CONTRACT, Request
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from fixture_support import native_process, write_request, write_signing_key
from host_worker import configuration

HERE = Path(__file__).resolve().parent
FROZEN = os.environ.get("PCMRP_BRIDGE_HOST_FROZEN")
SID = "S-1-5-21-1-2-3-1001"


class HostWorkerTests(unittest.TestCase):
    receipts = {}

    def test_invalid_enrollment(self):
        with tempfile.TemporaryDirectory(prefix="bridge-host-invalid-") as directory:
            root = Path(directory)
            (root / "backend").mkdir()
            (root / "runtime").mkdir()
            valid = {"schema": "bridge-host-1", "synthetic": True, "allowed_sid": SID}
            path = root / "backend/backend.json"
            for change in ({"synthetic": False}, {"schema": "another"}, {"allowed_sid": "S-1-5-18"}, {"sql": "none"}):
                path.write_text(json.dumps(valid | change), encoding="utf-8")
                with self.assertRaises(ValueError):
                    configuration(root)
            path.write_text(json.dumps(valid), encoding="utf-8")
            config = configuration(root)
            self.assertEqual((config.port, config.lease_seconds), (18444, 1800))

    def exercise(self, command, *, service=False):
        with tempfile.TemporaryDirectory(prefix="bridge-host-runtime-") as directory:
            root = Path(directory)
            backend, runtime = root / "backend", root / "runtime"
            backend.mkdir()
            runtime.mkdir()
            key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Synthetic bridge signer")])
            now = dt.datetime.now(dt.UTC)
            cert = (
                x509.CertificateBuilder()
                .subject_name(subject)
                .issuer_name(subject)
                .public_key(key.public_key())
                .serial_number(x509.random_serial_number())
                .not_valid_before(now - dt.timedelta(minutes=1))
                .not_valid_after(now + dt.timedelta(hours=1))
                .sign(key, hashes.SHA256())
            )
            (root / "signing-public.cer").write_bytes(cert.public_bytes(serialization.Encoding.DER))
            initialize = [*command, "--initialize", "--root", str(root), "--allowed-sid", SID]
            result = subprocess.run(
                initialize, capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW
            )
            self.assertEqual(result.returncode, 0, "synthetic enrollment failed")
            identities = {p.name: p.read_bytes() for p in backend.iterdir()}
            result = subprocess.run(
                initialize, capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW
            )
            self.assertNotEqual(result.returncode, 0, "existing enrollment was overwritten")
            self.assertEqual(identities, {p.name: p.read_bytes() for p in backend.iterdir()})
            write_signing_key(key, root / "signer.xml")
            # An interrupted prior boot must require explicit disabled preparation.
            (runtime / "audience.txt").write_text("stale", encoding="ascii")
            result = subprocess.run(
                [*command, "--root", str(root)],
                capture_output=True,
                timeout=10,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            self.assertNotEqual(result.returncode, 0)
            (runtime / "audience.txt").unlink()
            (root / "synthetic.marker").write_text("owned test", encoding="ascii")
            supervisor = HERE / "service-tests/bin/Release/net481/Pcmrp.OwnedWorkerTests.exe"
            mode = "host-worker"
            if service:
                supervisor = HERE.parent / "policy-service/service-tests/bin/Release/net481/Pcmrp.PilotServiceTests.exe"
                mode = "bridge-runtime"
                (runtime / "temp").mkdir()
                (runtime / "boot.id").write_text(uuid4().hex, encoding="ascii")
                if len(command) > 1:
                    packages = str(Path(sys.prefix) / "Lib/site-packages")
                    code = (
                        f"import site,sys,runpy; site.addsitedir({packages!r}); sys.path.insert(0,{str(HERE)!r}); "
                        f"runpy.run_path({str(HERE / 'host_worker.py')!r},run_name='__main__')"
                    )
                    command = [sys._base_executable, "-I", "-c", code]
            process = subprocess.Popen(
                [
                    str(supervisor),
                    mode,
                    str(root),
                    command[0],
                    subprocess.list2cmdline([*command[1:], "--root", str(root)]),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            try:
                ready = test_worker.WorkerTests.ready(process, runtime)
                self.assertEqual(ready["endpoint"], "https://127.0.0.1:18444/")
                self.assertGreater(ready["process_id"], 0)
                self.assertEqual((runtime / "audience.txt").read_text(encoding="ascii"), ready["audience"])
                request = root / "request.json"
                write_request(
                    request,
                    Request("GET", "/whoami", b"", "", CONTRACT, ""),
                    ready["audience"],
                    sid=SID,
                    endpoint=ready["endpoint"],
                    certificate_sha256=ready["certificate_sha256"],
                )
                native = native_process(root / "signer.xml", request)
                try:
                    out, _ = native.communicate(timeout=9)
                    self.assertEqual(native.returncode, 0)
                    self.assertEqual(json.loads(out)["sid"], SID)
                finally:
                    if native.poll() is None:
                        native.kill()
                        native.wait(timeout=3)
                    native.stdout.close()
                    native.stderr.close()
                self.assertEqual(test_worker.WorkerTests.private_get(backend, ready)[0], 401)
                (runtime / "stop.request").write_text("stop", encoding="ascii")
                _, error = process.communicate(timeout=6)
                self.assertEqual(process.returncode, 0, error.decode())
                self.assertFalse((runtime / "ready.json").exists())
                self.assertFalse((runtime / "audience.txt").exists())
                self.assertEqual(identities, {p.name: p.read_bytes() for p in backend.iterdir()})
                if service:
                    status = json.loads((runtime / "supervisor.json").read_text())
                    self.assertEqual(status["phase"], "stopped")
                    self.assertTrue(status["jobEmpty"])
                    self.assertFalse(status["forcedStop"])
                    self.assertEqual(status["bootToken"], (runtime / "boot.id").read_text())
                return {
                    "enrolled_sid": SID,
                    "private_rejection": 401,
                    "stale_rejected": True,
                    "enrollment_unchanged": True,
                    "shutdown_complete": True,
                }
            finally:
                if process.poll() is None:
                    (runtime / "stop.request").write_text("stop", encoding="ascii")
                    try:
                        process.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        process.kill()  # Last Job handle closes; includes redirector children.
                        process.wait(timeout=3)
                process.stdout.close()
                process.stderr.close()

    def test_source(self):
        self.receipts["source"] = self.exercise([sys.executable, str(HERE / "host_worker.py")])

    def test_source_service(self):
        self.exercise([sys.executable, str(HERE / "host_worker.py")], service=True)

    @unittest.skipUnless(FROZEN, "Set PCMRP_BRIDGE_HOST_FROZEN for actual frozen host entry point")
    def test_frozen(self):
        self.receipts["frozen"] = self.exercise([FROZEN])

    @unittest.skipUnless(FROZEN, "Set PCMRP_BRIDGE_HOST_FROZEN for actual frozen service lifetime")
    def test_frozen_service(self):
        self.exercise([FROZEN], service=True)

    @unittest.skipUnless(FROZEN, "Frozen host parity requires separately built worker")
    def test_z_parity(self):
        self.assertEqual(set(self.receipts), {"source", "frozen"})
        self.assertEqual(self.receipts["source"], self.receipts["frozen"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
