"""Admitted named Report operations, including binary artifact integrity."""

import asyncio
import json
from hashlib import sha256
from uuid import UUID, uuid4

from book_builder.pilot.admission import BoundRequest, PilotAdmission
from book_builder.pilot.api import PolicyOperations
from book_builder.pilot.http import PolicyBackend
from book_builder.pilot.policy import PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportJobs
from pilot_tests.test_policy_http import exchange, scope_for
from pilot_tests.test_service_admission import signed_request, signing_key  # noqa: F401


def test_signed_report_submission_poll_and_download(policy_instance, signing_key):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    jobs = ReportJobs(policy_instance)
    operations = PolicyOperations(admission, PolicyService(policy_instance), jobs)
    app = PolicyBackend(operations, "127.0.0.1:18446")

    async def call(method, path, body=b"", command=""):
        request = BoundRequest(method, path, body, "application/json" if body else "", "pilot-v2", "", command)
        return await exchange(app, scope_for(request, signed_request(signing_key, admission, request)), body)

    async def exercise():
        wrong_context = {"instance_id": str(policy_instance.instance_id), "actor_sid": "S-1-5-21-1-2-3-1002"}
        for path, body in [
            ("/reports", {"policy_revision": "1"}),
            (f"/reports/{uuid4()}/retry", {"expected_revision": "1"}),
        ]:
            body["expected_context"] = wrong_context
            assert await call("POST", path, json.dumps(body).encode(), str(uuid4())) == (
                409,
                {"error": "context_changed"},
            )
        command = str(uuid4())
        status, prepared = await call("POST", "/reports", b'{"policy_revision":"1"}', command)
        assert status == 202 and prepared["report"]["state"] == "queued"
        report_id = UUID(prepared["report"]["report_id"])
        assert await call("POST", "/reports", b'{"policy_revision":"1"}', command) == (202, prepared)
        assert await call("POST", "/reports", b'{"policy_revision":"2"}', command) == (
            409,
            {"error": "changed_command"},
        )
        assert await call("POST", f"/reports/{report_id}/retry", b'{"expected_revision":"1"}', str(uuid4())) == (
            409,
            {"error": "stale_revision"},
        )
        assert await call("GET", f"/reports/{uuid4()}") == (404, {"error": "not_found"})
        assert await call("POST", "/reports", b'{"policy_revision":"1","path":"outside.pdf"}', str(uuid4())) == (
            400,
            {"error": "invalid"},
        )
        with jobs.worker() as worker:
            attempt = worker.claim()
            artifact = render_report(attempt.capture)
            worker.complete(attempt, artifact)
        status, completed = await call("GET", f"/reports/{report_id}")
        assert status == 200 and completed["report"]["state"] == "completed"
        request = BoundRequest("GET", f"/reports/{report_id}/artifact", b"", "", "pilot-v2", "")
        incoming = asyncio.Queue()
        await incoming.put({"type": "http.request", "body": b""})
        sent = []

        async def send(message):
            sent.append(message)

        await app(scope_for(request, signed_request(signing_key, admission, request)), incoming.get, send)
        assert sent[0]["status"] == 200
        headers = dict(sent[0]["headers"])
        content = b"".join(message.get("body", b"") for message in sent[1:])
        assert content == artifact.content
        assert headers[b"content-type"] == b"application/pdf"
        assert headers[b"x-pcmrp-artifact-sha256"].decode() == sha256(content).hexdigest()
        assert headers[b"content-length"] == str(len(content)).encode()
        assert await call("POST", "/reports", b'{"policy_revision":"999"}', str(uuid4())) == (400, {"error": "invalid"})

    try:
        asyncio.run(exercise())
    finally:
        app.close()
