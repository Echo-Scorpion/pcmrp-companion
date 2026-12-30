"""Separate Companion installation inputs and real private database enrollment."""

import importlib.util
import json
import os
import subprocess
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.x509.oid import ExtendedKeyUsageOID
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.service import host_enrollment as host
from book_builder.service.database import ServiceRuntimeDatabase
from book_builder.service.enrollment import Baseline
from book_builder.service.policy import PolicyService
from book_builder.service.private_tls import write_identity
from pilot_tests.test_service_enrollment import service_cluster  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, baseline
from tests.test_source_generation import INSTANCE

BASE = Path(__file__).resolve().parents[2]


@pytest.fixture
def selected(tmp_path):
    root = tmp_path / "Companion's selected installation"
    for name in ("admin/inputs", "admin/temp", "admin/operations", "database", "backend"):
        (root / name).mkdir(parents=True)
    signer = tmp_path / "signer"
    signer.mkdir()
    certificate = write_identity(signer)
    der = certificate.public_bytes(serialization.Encoding.DER)
    inputs = root / "admin/inputs"
    value = Baseline(source_id="selected-shared-store", capture_sha256="a" * 64, values=baseline())
    raw = value.model_dump_json().encode("utf-8")
    (inputs / "baseline.json").write_bytes(raw)
    (inputs / "signing-public.cer").write_bytes(der)
    (inputs / "selection.json").write_text(
        json.dumps(
            {
                "schema": "companion-install-inputs-1",
                "source_instance_id": INSTANCE,
                "administrator_sid": ADMIN.sid,
                "baseline_sha256": sha256(raw).hexdigest(),
                "signing_certificate_sha256": sha256(der).hexdigest(),
            }
        ),
        encoding="utf-8",
    )
    return root


def files(root):
    return {str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*") if path.is_file()}


def test_new_preparation_retains_distinct_identity_and_private_durable_configuration(selected):
    result = host.prepare_cluster(selected)
    bootstrap = json.loads((selected / "admin/bootstrap.json").read_bytes())
    assert result["clusterId"] != result["instanceId"] and result["sourceInstanceId"] == INSTANCE
    assert result["port"] == 15434 and result["bootstrapRole"] == "pcmrp_service_bootstrap"
    target = conninfo_to_dict(bootstrap["owner_conninfo"])
    assert target["password"] == (selected / "admin/initial-password").read_text(encoding="ascii")
    assert target["password"] not in json.dumps(result)
    config = (selected / "database/postgresql.conf").read_text(encoding="utf-8")
    assert "pcmrp.service_bootstrap" in config and "synthetic" not in config
    assert "Companion''s selected installation" in config
    for setting in ("fsync = on", "full_page_writes = on", "synchronous_commit = on", "port = 15434"):
        assert setting in config
    assert not (selected / "database/data").exists() and not any((selected / "backend").iterdir())
    before = files(selected)
    with pytest.raises(ValueError):
        host.prepare_cluster(selected)
    assert files(selected) == before


@pytest.mark.parametrize(
    "fault",
    [
        "extra_input",
        "extra_key",
        "duplicate",
        "sid",
        "source",
        "baseline_hash",
        "certificate_hash",
        "linked",
        "large",
        "invalid_baseline",
        "duplicate_baseline",
        "occupied_admin",
        "occupied_database",
        "occupied_backend",
    ],
)
def test_selection_refusal_changes_no_installer_state(selected, fault):
    inputs = selected / "admin/inputs"
    path = inputs / "selection.json"
    value = json.loads(path.read_bytes())
    if fault == "extra_input":
        (inputs / "unselected.json").write_text("unexpected", encoding="ascii")
    elif fault == "extra_key":
        value["adopt"] = True
    elif fault == "sid":
        value["administrator_sid"] = "S-1-5-32-544"
    elif fault == "source":
        value["source_instance_id"] = str(UUID(int=0))
    elif fault in ("baseline_hash", "certificate_hash"):
        value["baseline_sha256" if fault == "baseline_hash" else "signing_certificate_sha256"] = "0" * 64
    elif fault in ("invalid_baseline", "duplicate_baseline"):
        raw = b'{"values":{},"source_id":"bad","capture_sha256":"invalid"}'
        if fault == "duplicate_baseline":
            raw = (inputs / "baseline.json").read_bytes()[:-1] + b',"source_id":"different"}'
        (inputs / "baseline.json").write_bytes(raw)
        value["baseline_sha256"] = sha256(raw).hexdigest()
    elif fault.startswith("occupied_"):
        (selected / fault.removeprefix("occupied_") / "retained").write_text("owned elsewhere", encoding="ascii")
    path.write_text(json.dumps(value), encoding="utf-8")
    if fault == "duplicate":
        path.write_bytes(path.read_bytes()[:-1] + b',"schema":"companion-install-inputs-1"}')
    elif fault == "large":
        path.write_bytes(b" " * 4097)
    elif fault == "linked":
        (selected / "alias").hardlink_to(path)
    before = files(selected)
    with pytest.raises((ValueError, OSError)):
        host.prepare_cluster(selected)
    assert files(selected) == before and not (selected / "admin/prepare.launch").exists()


def test_partial_preparation_is_never_retried(selected, monkeypatch):
    original = host.write_new

    def fail(path, value):
        if path.name == "cluster.id":
            raise OSError("injected write failure")
        original(path, value)

    with monkeypatch.context() as patch:
        patch.setattr(host, "write_new", fail)
        with pytest.raises(OSError, match="injected"):
            host.prepare_cluster(selected)
    before = files(selected)
    with pytest.raises(ValueError):
        host.prepare_cluster(selected)
    assert files(selected) == before and (selected / "admin/prepare.launch").is_file()


@pytest.fixture
def prepared(selected):
    host.prepare_cluster(selected)
    return selected


@pytest.mark.parametrize(
    "fault",
    [
        "changed_selection",
        "changed_baseline",
        "cluster",
        "source",
        "service",
        "duplicate",
        "pilot",
        "remote",
        "port",
        "role",
        "incomplete",
        "claimed",
        "backend",
        "missing_complete",
    ],
)
def test_invalid_enrollment_never_reaches_database(prepared, monkeypatch, fault):
    path = prepared / "admin/bootstrap.json"
    value = json.loads(path.read_bytes())
    if fault == "changed_selection":
        selection = prepared / "admin/inputs/selection.json"
        data = json.loads(selection.read_bytes())
        data["administrator_sid"] = "S-1-5-21-1-2-3-1009"
        selection.write_text(json.dumps(data), encoding="utf-8")
    elif fault == "changed_baseline":
        (prepared / "admin/inputs/baseline.json").write_text("{}", encoding="utf-8")
    elif fault in ("cluster", "service", "source"):
        path_by_fault = {
            "cluster": "database/instance.id",
            "service": "admin/service.id",
            "source": "admin/source-instance.id",
        }
        (prepared / path_by_fault[fault]).write_text(str(uuid4()), encoding="ascii")
    elif fault == "pilot":
        value["schema"] = "pilot-bootstrap-1"
    elif fault in ("remote", "port", "role", "incomplete"):
        kwargs = {
            "remote": {"host": "192.0.2.1"},
            "port": {"port": 18447},
            "role": {"user": "postgres"},
            "incomplete": {"password": ""},
        }
        value["owner_conninfo"] = make_conninfo(value["owner_conninfo"], **kwargs[fault])
    elif fault == "claimed":
        (prepared / "admin/backend.launch").write_text("earlier attempt", encoding="ascii")
    elif fault == "backend":
        (prepared / "backend/retained").write_text("earlier attempt", encoding="ascii")
    elif fault == "missing_complete":
        (prepared / "admin/cluster.complete.json").unlink()
    path.write_text(json.dumps(value), encoding="utf-8")
    if fault == "duplicate":
        path.write_bytes(path.read_bytes()[:-1] + b',"schema":"companion-bootstrap-1"}')

    def forbidden(*args, **kwargs):
        pytest.fail("Refused installation attempted a database connection")

    monkeypatch.setattr(host, "create_service_database", forbidden)
    before = files(prepared)
    with pytest.raises((ValueError, OSError)):
        host.enroll(prepared)
    assert files(prepared) == before


def test_database_failure_keeps_claim_and_hides_diagnostics(prepared, monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("password=must-not-escape")

    monkeypatch.setattr(host, "create_service_database", fail)
    entry = load_entry()
    request = operation(prepared)
    monkeypatch.setattr("sys.argv", ["entry", "--root", str(prepared), "--mode", "Enroll", "--request", request])
    assert entry.main() == 1
    assert "must-not-escape" not in capsys.readouterr().out
    assert (prepared / "admin/backend.launch").is_file()
    assert not (prepared / "admin/backend.complete.json").exists()
    with pytest.raises(ValueError):
        host.enroll(prepared)


def load_entry():
    spec = importlib.util.spec_from_file_location("companion_enroll_entry", BASE / "scripts/service/enroll_entry.py")
    entry = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(entry)
    return entry


def operation(root):
    request = uuid4().hex
    directory = root / "admin/operations" / request
    directory.mkdir()
    (directory / "setup.launch").write_bytes(b"companion-setup-1")
    return request


def test_prepare_cli_requires_owned_request_and_preserves_result(selected, monkeypatch, capsys):
    entry = load_entry()
    request = operation(selected)
    monkeypatch.setattr("sys.argv", ["entry", "--root", str(selected), "--mode", "Prepare", "--request", request])
    assert entry.main() == 0
    path = selected / "admin/operations" / request / "operation.json"
    before = path.read_bytes()
    assert json.loads(before) == json.loads(capsys.readouterr().out)
    assert entry.main() == 1 and path.read_bytes() == before


def test_real_selected_database_and_worker_configuration(selected, service_cluster, monkeypatch):  # noqa: F811
    target = conninfo_to_dict(service_cluster.conninfo)
    monkeypatch.setattr(host, "DATABASE_PORT", int(target["port"]))
    host.prepare_cluster(selected)
    path = selected / "admin/bootstrap.json"
    bootstrap = json.loads(path.read_bytes())
    # Only this isolated fixture uses its already-owned cluster lifetime.
    bootstrap["owner_conninfo"] = service_cluster.conninfo
    bootstrap["bootstrap_token"] = str(service_cluster.bootstrap_token)
    path.write_text(json.dumps(bootstrap), encoding="utf-8")
    result = host.enroll(selected)
    assert "synthetic" not in result and "password" not in json.dumps(result)
    config = json.loads((selected / "backend/backend.json").read_bytes())
    assert config["schema"] == "companion-host-1" and config["port"] == 18450
    database = ServiceRuntimeDatabase(
        UUID(config["instance_id"]), UUID(config["source_instance_id"]), config["conninfo"]
    )
    with database.pooled() as pooled:
        policy = PolicyService(pooled, source_instance=UUID(INSTANCE)).read(ADMIN)
        assert policy.values == baseline() and policy.generation_id is None and policy.revision == 1
    with database.connect() as connection:
        assert (
            connection.execute("SELECT baseline_source_id FROM companion_service.enrollment").fetchone()[
                "baseline_source_id"
            ]
            == "selected-shared-store"
        )
    certificate = x509.load_pem_x509_certificate((selected / "backend/tls.pem").read_bytes())
    assert certificate.fingerprint(hashes.SHA256()).hex().upper() == result["certificateSha256"]
    assert certificate.not_valid_after_utc > datetime.now(UTC)
    assert (
        ExtendedKeyUsageOID.SERVER_AUTH in certificate.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    )
    key = serialization.load_pem_private_key((selected / "backend/tls-key.pem").read_bytes(), password=None)
    assert key.public_key().public_numbers() == certificate.public_key().public_numbers()
    before = files(selected)
    with pytest.raises(ValueError):
        host.enroll(selected)
    assert files(selected) == before


@pytest.mark.timeout(45, func_only=True)
def test_frozen_preparation_and_initial_database_boot(selected):
    entry = Path(os.environ.get("PCMRP_COMPANION_ENROLLMENT_FROZEN", "missing-companion-enrollment"))
    if not entry.is_file():
        pytest.skip("Rebuilt Companion enrollment payload required")
    (selected / "database-runtime/temp").mkdir(parents=True)
    for mode in ("Prepare", "PrepareDatabaseBoot"):
        request = operation(selected)
        completed = subprocess.run(
            [str(entry), "--root", str(selected), "--mode", mode, "--request", request],
            capture_output=True,
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        assert completed.returncode == 0, completed.stdout.decode()
        result = json.loads(completed.stdout)
        assert result == json.loads((selected / "admin/operations" / request / "operation.json").read_bytes())
        if mode == "PrepareDatabaseBoot":
            assert result["bootToken"] == (selected / "database-runtime/boot.id").read_text(encoding="ascii")
            assert result["instanceId"] == (selected / "admin/cluster.id").read_text(encoding="ascii")
    assert not (selected / "database/data").exists()
