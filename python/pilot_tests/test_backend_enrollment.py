"""Administrator preparation is explicit, create-once and separate from startup."""

import importlib.util
import json
import runpy
from pathlib import Path
from uuid import uuid4

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from psycopg.conninfo import conninfo_to_dict


@pytest.fixture
def enrollment_tool(monkeypatch):
    path = Path(__file__).resolve().parents[2] / "scripts/probes/policy-service/enroll_backend.py"
    monkeypatch.syspath_prepend(str(path.parent.parent / "service-bridge"))
    spec = importlib.util.spec_from_file_location("enroll_backend", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def enrollment_root(tmp_path, local_postgres, enrollment_tool, monkeypatch):
    root = tmp_path / "installation"
    for name in ("admin", "backend"):
        (root / name).mkdir(parents=True)
    # Reuse the fixture's DER certificate; enrollment exports only its public key.
    signer = tmp_path / "signer"
    signer.mkdir()
    helper = Path(__file__).resolve().parents[2] / "scripts/probes/service-bridge/tls_identity.py"
    runpy.run_path(str(helper))["write_tls_identity"](signer)
    cert = x509.load_pem_x509_certificate((signer / "tls.pem").read_bytes())
    (root / "signing-public.cer").write_bytes(cert.public_bytes(serialization.Encoding.DER))
    target = conninfo_to_dict(local_postgres.conninfo)
    monkeypatch.setattr(enrollment_tool, "DATABASE_PORT", int(target["port"]))
    monkeypatch.setattr(enrollment_tool, "BOOTSTRAP_ROLE", target["user"])
    instance = str(uuid4())
    (root / "admin/cluster.id").write_text(instance, encoding="ascii")
    (root / "admin/bootstrap.json").write_text(
        json.dumps(
            {
                "schema": "pilot-bootstrap-1",
                "synthetic": True,
                "instance_id": instance,
                "bootstrap_token": str(local_postgres.bootstrap_token),
                "administrator_sid": "S-1-5-21-1-2-3-1001",
                "owner_conninfo": local_postgres.conninfo,
            }
        ),
        encoding="utf-8",
    )
    return root


def test_new_stockroom_bootstrap_starts_with_two_fixed_operators(enrollment_root, enrollment_tool):
    """Exercise the protected pair against an actual owned cluster, including its runtime grants."""
    from hashlib import sha256
    from uuid import UUID

    from book_builder.pilot.bootstrap_enrollment import preparation_claim
    from book_builder.pilot.schema import RuntimeDatabase

    root = enrollment_root / "admin"
    bootstrap = json.loads((root / "bootstrap.json").read_bytes())
    administrator, stockroom = bootstrap["administrator_sid"], "S-1-5-21-1-2-3-1002"
    payload = json.dumps(bootstrap | {"schema": "pilot-bootstrap-2", "stockroom_sid": stockroom}).encode()
    claim = preparation_claim(administrator, stockroom)
    (root / "prepare.launch").write_bytes(claim)
    (root / "bootstrap.json").write_bytes(payload)
    (root / "cluster.complete.json").write_text(
        json.dumps(
            {
                "schema": "pilot-cluster-prepared-1",
                "synthetic": True,
                "instance_id": bootstrap["instance_id"],
                "bootstrapSha256": sha256(payload).hexdigest().upper(),
                "claimSha256": sha256(claim).hexdigest().upper(),
            }
        )
    )
    enrollment_tool.enroll(enrollment_root)
    runtime = json.loads((enrollment_root / "backend/backend.json").read_bytes())
    with RuntimeDatabase(UUID(runtime["instance_id"]), runtime["conninfo"]).connect() as connection:
        assert connection.execute("SELECT sid, role, enabled FROM pilot.principals ORDER BY sid").fetchall() == [
            {"sid": administrator, "role": "Administrator", "enabled": True},
            {"sid": stockroom, "role": "Operator", "enabled": True},
        ]
        assert connection.execute(
            "SELECT administrator_sid, stockroom_sid, last_entry FROM pilot.area_trial"
        ).fetchall() == [{"administrator_sid": administrator, "stockroom_sid": stockroom, "last_entry": 0}]
        assert not connection.execute("SELECT 1 FROM pilot.area_journal").fetchone()


def test_enroll_backend_seeds_exact_instance_and_preserves_create_once_evidence(enrollment_root, enrollment_tool):
    from uuid import UUID

    from book_builder.pilot.schema import RuntimeDatabase

    result = enrollment_tool.enroll(enrollment_root)
    value = json.loads((enrollment_root / "backend/backend.json").read_text())
    with RuntimeDatabase(UUID(value["instance_id"]), value["conninfo"]).connect() as connection:
        assert connection.execute("SELECT days, revision FROM pilot.state").fetchone() == {"days": 15, "revision": 1}
        assert connection.execute("SELECT role FROM pilot.principals").fetchone()["role"] == "Administrator"
    assert result["instance_id"] == value["instance_id"]
    assert result["schema"] == "pilot-backend-enrolled-1"
    assert (enrollment_root / "backend/instance.id").read_text() == value["instance_id"]
    assert "password" not in json.dumps(result)
    before = {path.name: path.read_bytes() for path in (enrollment_root / "backend").iterdir()}
    with pytest.raises(ValueError):
        enrollment_tool.enroll(enrollment_root)
    assert before == {path.name: path.read_bytes() for path in (enrollment_root / "backend").iterdir()}
    assert (enrollment_root / "admin/backend.launch").is_file()
    assert json.loads((enrollment_root / "admin/backend.complete.json").read_text()) == result


@pytest.mark.parametrize(
    "fault",
    [
        "extra",
        "duplicate",
        "instance",
        "token",
        "sid",
        "sid_leading_zero",
        "instance_mismatch",
        "remote",
        "port",
        "ssl",
        "database",
        "role",
        "large",
        "linked",
        "occupied",
        "claimed",
    ],
)
def test_bad_enrollment_never_reaches_database(enrollment_root, enrollment_tool, monkeypatch, fault):
    path = enrollment_root / "admin/bootstrap.json"
    value = json.loads(path.read_text())
    if fault == "extra":
        value["arbitrary"] = True
    elif fault in ("instance", "token"):
        value["instance_id" if fault == "instance" else "bootstrap_token"] = "AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA"
    elif fault == "sid":
        value["administrator_sid"] = "S-1-5-32-544"
    elif fault == "sid_leading_zero":
        value["administrator_sid"] = "S-1-5-21-01-2-3-1001"
    elif fault == "instance_mismatch":
        value["instance_id"] = str(uuid4())
    elif fault in ("remote", "port", "ssl", "database", "role"):
        from psycopg.conninfo import make_conninfo

        overrides = {
            "remote": {"host": "example.invalid"},
            "port": {"port": 5432},
            "ssl": {"sslmode": "prefer"},
            "database": {"dbname": "production"},
            "role": {"user": "postgres"},
        }
        value["owner_conninfo"] = make_conninfo(value["owner_conninfo"], **overrides[fault])
    path.write_text(json.dumps(value), encoding="utf-8")
    if fault == "duplicate":
        path.write_text('{"schema":"pilot-bootstrap-1","schema":"pilot-bootstrap-1"}')
    elif fault == "large":
        path.write_text(" " * 16385)
    elif fault == "linked":
        (enrollment_root / "alias").hardlink_to(path)
    elif fault == "occupied":
        (enrollment_root / "backend/unexpected").write_text("retained")
    elif fault == "claimed":
        (enrollment_root / "admin/backend.launch").write_text("previous attempt")

    def forbidden(*args, **kwargs):
        pytest.fail("Invalid enrollment reached database bootstrap")

    monkeypatch.setattr(enrollment_tool, "create_synthetic_instance", forbidden)
    with pytest.raises((ValueError, FileExistsError)):
        enrollment_tool.enroll(enrollment_root)
    assert not (enrollment_root / "admin/backend.complete.json").exists()


def test_failed_bootstrap_retains_claim_and_does_not_publish_configuration(
    enrollment_root, enrollment_tool, monkeypatch
):
    def fail(*args, **kwargs):
        raise RuntimeError("Injected database failure")

    monkeypatch.setattr(enrollment_tool, "create_synthetic_instance", fail)
    with pytest.raises(RuntimeError, match="Injected"):
        enrollment_tool.enroll(enrollment_root)
    assert (enrollment_root / "admin/backend.launch").is_file()
    assert not (enrollment_root / "backend/backend.json").exists()
    assert not (enrollment_root / "admin/backend.complete.json").exists()
    with pytest.raises((ValueError, FileExistsError)):
        enrollment_tool.enroll(enrollment_root)
