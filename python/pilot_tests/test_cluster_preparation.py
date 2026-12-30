"""Actual new cluster initialization/enrollment without a Windows service install."""

import json
import os
import runpy
import shutil
import socket
import subprocess
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization

from book_builder.pilot.schema import RuntimeDatabase
from pilot_tests.conftest import OwnedCluster
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.postgres_runtime import copy_runtime
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401

BASE = Path(__file__).resolve().parents[2]
SID = "S-1-5-21-1-2-3-1001"


@pytest.fixture
def installation(tmp_path):
    root = tmp_path / "synthetic installation"
    for name in ("admin", "database", "backend"):
        (root / name).mkdir(parents=True)
    return root


def test_prepare_retains_secret_inputs_and_refuses_any_existing_state(installation, enrollment_tool):  # noqa: F811
    result = enrollment_tool.prepare_cluster(installation, SID)
    assert result["port"] == 18447
    assert result["instance_id"] == (installation / "admin/cluster.id").read_text()
    password = (installation / "admin/initial-password").read_text()
    assert len(password) >= 32 and password not in json.dumps(result)
    assert not (installation / "database/data").exists()
    assert "ssl = off" in (installation / "database/postgresql.conf").read_text()
    before = {
        str(path.relative_to(installation)): path.read_bytes() for path in installation.rglob("*") if path.is_file()
    }
    with pytest.raises(ValueError):
        enrollment_tool.prepare_cluster(installation, SID)
    assert before == {
        str(path.relative_to(installation)): path.read_bytes() for path in installation.rglob("*") if path.is_file()
    }


@pytest.mark.parametrize("fault", ["sid", "existing_admin", "existing_database", "existing_backend"])
def test_prepare_rejects_before_writing(installation, enrollment_tool, fault):  # noqa: F811
    sid = "S-1-5-21-01-2-3-1001" if fault == "sid" else SID
    if fault.startswith("existing_"):
        (installation / fault.removeprefix("existing_") / "retained").write_text("old input")
    with pytest.raises(ValueError):
        enrollment_tool.prepare_cluster(installation, sid)
    assert not (installation / "admin/cluster.id").exists()


@pytest.mark.timeout(150, func_only=True)
@pytest.mark.parametrize("frozen", [False, True], ids=["source", "frozen"])
def test_real_cluster_then_enrollment_preserves_disabled_install_boundary(installation, enrollment_tool, frozen):  # noqa: F811
    native = BASE / "scripts/probes/policy-service/setup-host/bin/Release/net481/Pcmrp.PilotSetup.exe"
    frozen_tool = os.environ.get("PCMRP_PILOT_ENROLLMENT_FROZEN")
    pg_ctl = shutil.which("pg_ctl")
    if not native.is_file() or not pg_ctl or (frozen and not frozen_tool):
        pytest.skip("Built preparation host, selected PostgreSQL and frozen enrollment are required")
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", 18447))
        except OSError:
            pytest.skip("Fixed pilot database port is occupied; no existing listener is touched")
    copy_runtime(Path(pg_ctl), installation / "postgres")
    (installation / "admin/temp").mkdir()
    if frozen:
        copy_frozen_package(frozen_tool, installation / "enrollment", expected="PilotBackendEnrollment.exe")
        (installation / "admin/operations").mkdir()
        request = uuid4().hex
        command = [
            str(native),
            "--root",
            str(installation),
            "--operation",
            "Prepare",
            "--request",
            request,
            "--allowed-sid",
            SID,
        ]
        subprocess.run(command, capture_output=True, timeout=75, check=True)
        prepared = json.loads((installation / "admin/operations" / request / "setup.result.json").read_text())
        assert prepared["jobEmpty"] is True and prepared["forcedStop"] is False and prepared["exitCode"] == 0
    else:
        enrollment_tool.prepare_cluster(installation, SID)
    signer = installation.parent / "signer"
    signer.mkdir()
    runpy.run_path(str(BASE / "scripts/probes/service-bridge/tls_identity.py"))["write_tls_identity"](signer)
    cert = x509.load_pem_x509_certificate((signer / "tls.pem").read_bytes())
    (installation / "signing-public.cer").write_bytes(cert.public_bytes(serialization.Encoding.DER))
    initialize = [str(native), "--root", str(installation), "--operation", "Initialize"]
    subprocess.run(initialize, check=True, capture_output=True, timeout=75)
    initial = json.loads((installation / "admin/initialize.result.json").read_text())
    assert initial["jobEmpty"] is True and initial["forcedStop"] is False and initial["exitCode"] == 0
    assert initial["instanceId"] == (installation / "admin/cluster.id").read_text()
    assert (installation / "database/data/PG_VERSION").read_text().strip() == "17"
    assert subprocess.run(initialize, capture_output=True, timeout=10).returncode == 1
    value = json.loads((installation / "admin/bootstrap.json").read_text())
    environment = {key: val for key, val in os.environ.items() if not key.startswith("PG")}
    cluster = OwnedCluster(
        value["owner_conninfo"],
        UUID(value["bootstrap_token"]),
        str(installation / "postgres/bin/pg_ctl.exe"),
        installation / "database",
        environment,
    )
    try:
        with (installation / "admin/control.log").open("ab") as log:
            subprocess.run(
                [
                    cluster.executable,
                    "start",
                    "-D",
                    str(cluster.root),
                    "-l",
                    str(cluster.root / "startup.log"),
                    "-w",
                    "-t",
                    "20",
                ],
                env=environment,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                timeout=30,
                check=True,
            )
        with psycopg.connect(value["owner_conninfo"]) as owner:
            for setting in ("fsync", "full_page_writes", "synchronous_commit"):
                assert owner.execute(f"SHOW {setting}").fetchone()[0] == "on"
            assert owner.execute("SHOW ssl").fetchone()[0] == "off"
            assert owner.execute("SHOW listen_addresses").fetchone()[0] == "127.0.0.1"
            assert owner.execute("SHOW pcmrp.synthetic_bootstrap").fetchone()[0] == value["bootstrap_token"]
        if frozen:
            enroll = [str(native), "--root", str(installation), "--operation", "Enroll"]
            subprocess.run(enroll, capture_output=True, timeout=75, check=True)
            receipt = json.loads((installation / "admin/enroll.result.json").read_text())
            assert receipt["jobEmpty"] is True and receipt["forcedStop"] is False and receipt["exitCode"] == 0
            assert subprocess.run(enroll, capture_output=True, timeout=10).returncode == 1
        else:
            enrollment_tool.enroll(installation)
        backend = json.loads((installation / "backend/backend.json").read_text())
        with RuntimeDatabase(UUID(backend["instance_id"]), backend["conninfo"]).connect() as runtime:
            assert runtime.execute("SELECT days FROM pilot.state").fetchone()["days"] == 15
        if frozen:
            # The installed administrator path uses this same frozen child and
            # native owner; this local fixture makes no SCM/IIS/account changes.
            def principal(mode, revision=None, role="Operator", enabled="false", expected_exit=0):
                request_id = uuid4().hex
                command = [str(native), "--root", str(installation), "--operation", mode, "--request", request_id]
                if revision is not None:
                    command += ["--expected-revision", str(revision), "--role", role, "--enabled", enabled]
                completed = subprocess.run(command, capture_output=True, timeout=75)
                assert completed.returncode == expected_exit
                directory = installation / "admin/operations" / request_id
                terminal = json.loads((directory / "setup.result.json").read_text())
                assert terminal["jobEmpty"] is True and terminal["forcedStop"] is False
                assert terminal["exitCode"] == expected_exit
                if expected_exit:
                    assert not (directory / "operation.json").exists()
                    return None
                return json.loads((directory / "operation.json").read_text())

            assert principal("ReadPrincipal")["revision"] == 1
            changed = principal("ChangePrincipal", 1)
            assert (changed["revision"], changed["role"], changed["enabled"]) == (2, "Operator", False)
            principal("ChangePrincipal", 1, expected_exit=1)
            assert principal("ReadPrincipal")["enabled"] is False
            restored = principal("ChangePrincipal", 2, "Administrator", "true")
            assert (restored["revision"], restored["role"], restored["enabled"]) == (3, "Administrator", True)
            with RuntimeDatabase(UUID(backend["instance_id"]), backend["conninfo"]).connect() as runtime:
                assert runtime.execute("SELECT days, revision, cursor FROM pilot.state").fetchone() == {
                    "days": 15,
                    "revision": 1,
                    "cursor": 0,
                }
        assert not (installation / "runtime").exists()
    finally:
        if cluster.control("status") == 0:
            assert cluster.control("stop") == 0
        assert cluster.control("status") == 3
