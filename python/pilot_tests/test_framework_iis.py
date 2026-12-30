"""Actual IIS policy adapter and TLS/service with a mocked Windows context."""

import asyncio
import json
import subprocess
import time
from pathlib import Path
from uuid import uuid4

import pytest
from pilot_tests.test_framework_signer import write_framework_key
from pilot_tests.test_framework_transport import serving_policy
from pilot_tests.test_service_admission import signing_key  # noqa: F401

from book_builder.pilot.policy import Actor
from book_builder.pilot.report import render_report


def test_framework_iis_adapter_reaches_policy_events_and_exact_pdf(
    policy_instance,
    instance_owner,
    signing_key,  # noqa: F811
    tmp_path,
):
    began = time.monotonic()
    phases = []

    def phase(name):
        phases.append({"phase": name, "elapsed_ms": round((time.monotonic() - began) * 1000)})
        (tmp_path / "phase-times.json").write_text(json.dumps(phases), encoding="utf-8")

    phase("begin")
    fixture = (
        Path(__file__).resolve().parents[2]
        / "scripts/probes/service-bridge/iis-tests/bin/Release/net481/Pcmrp.IisBridgeTests.exe"
    )
    if not fixture.is_file():
        pytest.skip("Build the Framework IIS adapter fixture before this integration check")
    identity = subprocess.run(
        [str(fixture), "--identity"],
        capture_output=True,
        text=True,
        check=True,
        timeout=5,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ).stdout.strip()
    phase("identity_read")
    # Only this owned synthetic database is enrolled for the fixture principal.
    # Supplying WindowsPrincipal to a mock context is not an IIS logon test.
    instance_owner.execute("UPDATE pilot.principals SET sid = %s", (identity,))
    key_path = write_framework_key(signing_key, tmp_path)

    async def exercise():
        async with serving_policy(policy_instance, signing_key, tmp_path) as (admission, jobs, enrollment):
            phase("listener_ready")
            report = jobs.prepare(Actor(identity, uuid4()), command_id=uuid4(), revision=1)
            with jobs.worker() as worker:
                attempt = worker.claim()
                artifact = render_report(attempt.capture)
                worker.complete(attempt, artifact)
            phase("report_retained")
            config_path = tmp_path / "native-pilot-iis.json"
            config_path.write_text(
                json.dumps(
                    {
                        **enrollment,
                        "audience": admission.audience,
                        "report_id": str(report.report_id),
                        "artifact_sha256": artifact.sha256,
                    }
                ),
                encoding="utf-8",
            )
            result = await asyncio.to_thread(
                subprocess.run,
                [str(fixture), "--pilot-native", str(key_path), str(config_path)],
                capture_output=True,
                text=True,
                check=False,
                timeout=20,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            (tmp_path / "adapter-phases.log").write_text(result.stderr, encoding="utf-8")
            phase("native_completed")
            assert result.returncode == 0, result.stderr
            assert json.loads(result.stdout) == {
                "principalMatched": True,
                "interleavedCommit": True,
                "incrementalEvents": True,
                "conflictPreserved": True,
                "artifactMatched": True,
                "disconnectCompleted": True,
            }

    asyncio.run(exercise())
    phase("listener_closed")
