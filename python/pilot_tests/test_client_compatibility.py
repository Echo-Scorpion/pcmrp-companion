"""Unmodified previous/current generated clients against ASGI and owned PostgreSQL.

An owned stdio adapter replaces only HTTP transport. Keys stay in this process;
no socket, Windows sign-in, application database or production path is used.
"""

import asyncio
import base64
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from book_builder.pilot.admission import BoundRequest, PilotAdmission
from book_builder.pilot.api import PolicyOperations
from book_builder.pilot.http import PolicyBackend
from book_builder.pilot.policy import PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportJobs
from pilot_tests.test_service_admission import signed_request, signing_key  # noqa: F401


@pytest.fixture(scope="module")
def compatibility_client(tmp_path_factory):
    root = Path(__file__).resolve().parents[2]
    node = shutil.which("node")
    if not node or not (root / "apps/aerial-book-builder/node_modules/esbuild").is_dir():
        pytest.skip("Generated-client compatibility requires Node and installed locked frontend dependencies")
    output = tmp_path_factory.mktemp("pilot-client-compatibility") / "client.mjs"
    subprocess.run(
        [node, str(root / "scripts/probes/policy-service/client/build-compatibility.mjs"), str(output)],
        check=True,
        capture_output=True,
        timeout=30,
        cwd=root,
    )
    return node, output


async def request_from_client(app, admission, key, message):
    headers = message["headers"]
    body = message["body"].encode()
    assert set(headers) <= {"x-pcmrp-contract", "x-pcmrp-command-id", "content-type", "last-event-id"}
    assert len(body) <= 8192
    request = BoundRequest(
        message["method"],
        message["path"],
        body,
        headers.get("content-type", ""),
        headers.get("x-pcmrp-contract", ""),
        headers.get("last-event-id", ""),
        headers.get("x-pcmrp-command-id", ""),
    )
    # This is the synthetic bridge boundary. Keep every generated header/body;
    # add only bridge authority, framing and its request-bound assertion.
    token = signed_request(key, admission, request)
    fields = [(key.encode(), value.encode()) for key, value in headers.items()]
    fields += [(b"host", b"127.0.0.1:18446"), (b"authorization", ("Bearer " + token).encode())]
    if request.method == "POST":
        fields.append((b"content-length", str(len(body)).encode()))
    scope = {
        "type": "http",
        "method": request.method,
        "raw_path": request.path.encode(),
        "query_string": b"",
        "scheme": "https",
        "client": ("127.0.0.1", 12345),
        "headers": fields,
    }
    incoming = asyncio.Queue()
    incoming.put_nowait({"type": "http.request", "body": body})
    sent = []

    async def send(message):
        sent.append(message)
        assert sum(len(item.get("body", b"")) for item in sent) <= 1048576
        if request.path == "/events" and b"data:" in message.get("body", b""):
            # Finite frame parsing only. Native incremental delivery has its own test.
            incoming.put_nowait({"type": "http.disconnect"})

    await asyncio.wait_for(app(scope, incoming.get, send), timeout=10)
    return {
        "status": sent[0]["status"],
        "headers": {key.decode(): value.decode() for key, value in sent[0]["headers"]},
        "bodyBase64": base64.b64encode(b"".join(item.get("body", b"") for item in sent[1:])).decode(),
    }


def test_retained_generated_clients_share_commands_reports_and_current_authorization(
    policy_instance,
    instance_owner,
    signing_key,  # noqa: F811
    compatibility_client,
    tmp_path,
):
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    jobs = ReportJobs(policy_instance)
    app = PolicyBackend(PolicyOperations(admission, PolicyService(policy_instance), jobs), "127.0.0.1:18446")

    async def exercise():
        node, script = compatibility_client
        with (tmp_path / "client-stderr.log").open("wb") as error_log:
            process = await asyncio.create_subprocess_exec(
                node,
                str(script),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=error_log,
                limit=16384,
            )
            try:
                async with asyncio.timeout(24):
                    for _ in range(81):
                        line = await asyncio.wait_for(process.stdout.readline(), timeout=10)
                        assert line, (tmp_path / "client-stderr.log").read_text()
                        message = json.loads(line)
                        kind = message["kind"]
                        if kind == "passed":
                            assert 20 <= message["requests"] <= 80
                            assert len(message["retainedHash"]) == 64
                            assert await asyncio.wait_for(process.wait(), timeout=3) == 0
                            return
                        if kind == "http":
                            reply = await request_from_client(app, admission, signing_key, message)
                        else:
                            # Internal fixture controls never become service routes.
                            assert kind in ("fail_report", "complete_report", "revoke_role")
                            if kind == "revoke_role":
                                instance_owner.execute("UPDATE pilot.principals SET role = 'Operator'")
                            else:
                                with jobs.worker() as worker:
                                    attempt = worker.claim()
                                    assert attempt is not None
                                    assert attempt.capture["policy_revision"] == 2
                                    assert attempt.capture["items"][0]["lead_days"] == 16
                                    if kind == "fail_report":
                                        worker.fail(attempt, "render_failed")
                                    else:
                                        worker.complete(attempt, render_report(attempt.capture))
                            reply = {"status": 200, "headers": {}, "bodyBase64": ""}
                        process.stdin.write((json.dumps(reply) + "\n").encode())
                        await asyncio.wait_for(process.stdin.drain(), timeout=3)
                    pytest.fail("Generated-client fixture did not finish within its request bound")
            finally:
                if process.returncode is None:
                    process.kill()  # Exact child handle; no process-name cleanup.
                await asyncio.wait_for(process.wait(), timeout=5)
                process.stdin.close()

    try:
        asyncio.run(exercise())
    finally:
        app.close()
