"""Pipe the Rust library's opt-in test transport to a detached signed service.

The test runner owns the process, synthetic credentials and transient database.
Rust receives only fixture context and responses. No listener is started.
"""

import base64
import json
import os
import subprocess
from contextlib import contextmanager
from pathlib import Path
from threading import Timer

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import ServiceRequest
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import sign
from pilot_tests.test_inventory_api import context
from pilot_tests.test_service_policy import ADMIN


class NativeClient:
    def __init__(self, process, operations, key, sid):
        self.process = process
        self.operations = operations
        self.key = key
        self.sid = sid
        self._write(context(operations, sid=sid))

    def _write(self, message):
        self.process.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
        self.process.stdin.flush()

    def _dispatch(self, fields, lose_reply):
        request = ServiceRequest(**(fields | {"body": fields["body"].encode("utf-8")}))
        token = sign(self.key, self.operations.admission, request, changes={"sub": self.sid})
        try:
            status, result = self.operations.execute(token, request)
        except Forbidden:
            status, result = 403, {}
        except ContextChanged:
            status, result = 409, {}
        except Rejected:
            status, result = 400, {}
        if (
            status == 200
            and request.command_id
            and (
                lose_reply == request.path
                or (lose_reply is True and request.path not in ("/lean/sop-upload", "/lean/skills-upload"))
            )
        ):
            return {"lost": True}
        payload = json.dumps(result, separators=(",", ":")).encode("utf-8")
        return {"status": status, "body_base64": base64.b64encode(payload).decode("ascii")}

    def ask(self, message, *, lose_reply=False):
        self._write(message)
        for line in self.process.stdout:
            if not line.startswith("@pilot "):
                continue
            item = json.loads(line[7:])
            if "result" in item:
                return item["result"]
            self._write(self._dispatch(item["request"], lose_reply))
        raise AssertionError(f"Rust fixture exited unexpectedly ({self.process.poll()})")

    def prepare(self, change, *, initial=False):
        return self.ask({"op": "initial" if initial else "prepare", "change": change})

    def submit(self, *, lose_reply=False):
        return self.ask({"op": "submit"}, lose_reply=lose_reply)


@contextmanager
def native_client(operations, admitted, signing_key, sid=ADMIN.sid):
    """Set PCMRP_TEST_PILOT_CLIENT to the test artifact from cargo test --lib --no-run."""
    binary = os.environ.get("PCMRP_TEST_PILOT_CLIENT")
    if not binary:
        pytest.skip("PCMRP_TEST_PILOT_CLIENT is unset")
    path = Path(binary).resolve(strict=True)
    assert path.name.startswith("pcmrp_pilot_client-") and path.is_file()
    assert admitted.instance_id == operations.admission.instance_id
    test = "integration::tests::detached::signed_client"
    with subprocess.Popen(
        [str(path), "--ignored", "--exact", test, "--nocapture", "--test-threads=1"],
        env=os.environ | {"PCMRP_TEST_STDIO": "1"},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as process:
        watchdog = Timer(24, process.kill)
        watchdog.start()
        try:
            fixture = NativeClient(process, operations, signing_key, sid)
            yield fixture
            fixture._write({"op": "quit"})
            assert process.wait(timeout=3) == 0
        finally:
            watchdog.cancel()
            if process.poll() is None:
                process.kill()
