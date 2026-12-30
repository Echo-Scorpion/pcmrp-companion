"""Fixed service enrollment rejects redirects and ambiguous configuration."""

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.admission import BoundRequest
from book_builder.pilot.host_worker import configuration
from pilot_tests.frozen_package import check_pilot_assets, copy_frozen_package
from pilot_tests.native_deadline import write_service_deadline
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_runtime import (  # noqa: F401
    report_host,
    runtime_config,  # noqa: F401
    signing_key,
)


@pytest.fixture
def prepared_host_root(runtime_config):  # noqa: F811
    root = runtime_config.runtime.parent
    runtime_config.enrollment.rename(root / "backend")
    (root / "runtime" / "reports").mkdir()
    (root / "runtime" / "boot.id").write_text(runtime_config.boot_id.hex, encoding="ascii")
    (root / "backend" / "backend.json").write_text(
        json.dumps(
            {
                "schema": "policy-host-1",
                "synthetic": True,
                "instance_id": str(runtime_config.database.instance_id),
                "conninfo": runtime_config.database.conninfo,
            }
        ),
        encoding="utf-8",
    )
    return root


@pytest.fixture
def host_root(prepared_host_root):
    root = prepared_host_root
    for directory, filename in (("report-host", "Pcmrp.ReportHost.exe"), ("report-worker", "PilotReportWorker.exe")):
        (root / directory).mkdir()
        # Configuration parsing only checks for ordinary unlinked files.
        (root / directory / filename).write_bytes(b"inert fixture")
    return root


def test_host_configuration_uses_only_enrolled_instance_and_fixed_local_paths(host_root):
    config = configuration(host_root)
    assert config.boot_id.hex == (host_root / "runtime/boot.id").read_text()
    assert (
        str(config.database.instance_id) == json.loads((host_root / "backend/backend.json").read_text())["instance_id"]
    )
    assert (config.port, config.lease_seconds) == (18446, 1800)


@pytest.mark.parametrize(
    "fault", ["extra", "duplicate", "synthetic", "schema", "instance", "large", "boot", "nil_boot", "linked"]
)
def test_host_configuration_fails_before_any_connection_or_execution(host_root, fault):
    path = host_root / "backend/backend.json"
    value = json.loads(path.read_text())
    if fault == "duplicate":
        path.write_text('{"schema":"policy-host-1","schema":"policy-host-1"}', encoding="utf-8")
    elif fault == "large":
        path.write_text(" " * 16385, encoding="ascii")
    elif fault == "boot":
        (host_root / "runtime/boot.id").write_text(str(uuid4()), encoding="ascii")
    elif fault == "nil_boot":
        (host_root / "runtime/boot.id").write_text("0" * 32, encoding="ascii")
    elif fault == "linked":
        (host_root / "shared-enrollment").hardlink_to(path)
    else:
        value |= {
            "extra": {"endpoint": "https://example.invalid"},
            "synthetic": {"synthetic": False},
            "schema": {"schema": "bridge-host-1"},
            "instance": {"instance_id": "another"},
        }[fault]
        path.write_text(json.dumps(value), encoding="utf-8")
    with pytest.raises(ValueError):
        configuration(host_root)
    assert not (host_root / "runtime/ready.json").exists()


@pytest.mark.parametrize("frozen", [False, True], ids=["source", "frozen"])
@pytest.mark.parametrize("owner", ["job", "service"])
def test_owned_host_serves_and_renders_with_nested_process_cleanup(
    prepared_host_root,
    report_host,  # noqa: F811
    framework_signer,  # noqa: F811
    frozen,
    owner,
):
    report_worker = os.environ.get("PCMRP_PILOT_REPORT_FROZEN")
    service_worker = Path(os.environ.get("PCMRP_PILOT_SERVICE_FROZEN", "missing-service-worker"))
    if not report_worker or (frozen and not service_worker.is_file()):
        pytest.skip("Built frozen Report and service workers required for host parity")
    if frozen:
        check_pilot_assets(service_worker)
    host_root = prepared_host_root
    (host_root / "report-host").mkdir()
    shutil.copyfile(report_host, host_root / "report-host/Pcmrp.ReportHost.exe")
    copy_frozen_package(report_worker, host_root / "report-worker", expected="PilotReportWorker.exe")
    (host_root / "synthetic.marker").write_text("owned pilot fixture", encoding="ascii")
    supervisor = (
        Path(__file__).resolve().parents[2]
        / "scripts/probes/service-bridge/service-tests/bin/Release/net481/Pcmrp.OwnedWorkerTests.exe"
    )
    command = [str(service_worker)] if frozen else [sys.executable, "-m", "book_builder.pilot.host_worker"]
    mode = "pilot-worker"
    if owner == "service":
        supervisor = (
            Path(__file__).resolve().parents[2]
            / "scripts/probes/policy-service/service-tests/bin/Release/net481/Pcmrp.PilotServiceTests.exe"
        )
        mode = "runtime"
        (host_root / "runtime/temp").mkdir()
        instance = json.loads((host_root / "backend/backend.json").read_text())["instance_id"]
        (host_root / "backend/instance.id").write_text(instance, encoding="ascii")
        write_service_deadline(host_root)
        if not frozen:
            # A venv launcher creates a redirector child. The service requires
            # readiness from its exact retained process handle, so this source
            # fixture starts the real interpreter with explicitly enrolled
            # test dependencies, without ambient user/environment discovery.
            packages = str(Path(sys.prefix) / "Lib/site-packages")
            code = (
                f"import site,runpy; site.addsitedir({packages!r}); "
                "runpy.run_module('book_builder.pilot.host_worker',run_name='__main__')"
            )
            command = [sys._base_executable, "-I", "-c", code]
    process = subprocess.Popen(
        [
            str(supervisor),
            mode,
            str(host_root),
            command[0],
            subprocess.list2cmdline([*command[1:], "--root", str(host_root)]),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    runtime = host_root / "runtime"
    try:
        deadline = time.monotonic() + 10
        while not (runtime / "ready.json").exists():
            assert process.poll() is None, "Owned pilot exited before readiness"
            assert time.monotonic() < deadline, "Owned pilot readiness deadline"
            time.sleep(0.02)
        published = json.loads((runtime / "ready.json").read_text())
        assert published["endpoint"] == "https://127.0.0.1:18446/"

        def send(method, path, body=b"", command_id=""):
            result = framework_signer(
                BoundRequest(method, path, body, "application/json" if body else "", "pilot-v2", "", command_id),
                published["audience"],
                binary=True,
                endpoint=published["endpoint"],
                certificate_sha256=published["certificate_sha256"],
            )
            assert result.returncode == 0, result.stderr.decode()
            head, _, content = result.stdout.partition(b"\n")
            return json.loads(head), content

        head, content = send("POST", "/reports", b'{"policy_revision":"1"}', str(uuid4()))
        assert head["status"] == 202
        report_id = json.loads(content)["report"]["report_id"]
        deadline = time.monotonic() + 12
        while True:
            head, content = send("GET", f"/reports/{report_id}")
            state = json.loads(content)["report"]["state"]
            assert state in ("queued", "running", "completed")
            if state == "completed":
                break
            assert time.monotonic() < deadline, "Owned Report rendering deadline"
            time.sleep(0.05)
        head, content = send("GET", f"/reports/{report_id}/artifact")
        assert head["status"] == 200 and content.startswith(b"%PDF")
        receipt = json.loads(next((runtime / "reports").glob("*/*/process.json")).read_text())
        assert receipt["identity"]["bootId"] == published["boot_id"]
        assert receipt["jobEmpty"] and not receipt["forcedStop"]
        (runtime / "stop.request").write_text("stop", encoding="ascii")
        _, error = process.communicate(timeout=8)
        assert process.returncode == 0, error.decode()
        assert not (runtime / "ready.json").exists()
        assert not (runtime / "audience.txt").exists()
        if owner == "service":
            status = json.loads((runtime / "supervisor.json").read_text())
            assert status["phase"] == "stopped" and status["jobEmpty"] and not status["forcedStop"]
            assert status["instanceId"] == published["instance_id"]
            assert status["bootToken"] == published["boot_id"].replace("-", "")
            assert status["workerExitCode"] == 0
    finally:
        if process.poll() is None:
            (runtime / "stop.request").write_text("stop", encoding="ascii")
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()  # Closes the retained supervisor's owning Job.
                process.wait(timeout=3)
        process.stdout.close()
        process.stderr.close()
