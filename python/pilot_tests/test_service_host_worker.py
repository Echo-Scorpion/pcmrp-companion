"""Protected startup configuration rejects ambiguity without contacting a database."""

import json
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.service.host_worker import configuration


@pytest.fixture
def enrolled(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Configuration must not contact PostgreSQL")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    for name in ("backend", "runtime/views", "generations", "view-host", "view-worker"):
        (tmp_path / name).mkdir(parents=True)
    for name in (
        "backend/signer-public.pem",
        "backend/tls.pem",
        "backend/tls-key.pem",
        "view-host/Pcmrp.InventoryViewHost.exe",
        "view-worker/InventoryViewWorker.exe",
    ):
        (tmp_path / name).write_bytes(b"synthetic configuration fixture; never executed")
    instance, source, boot = uuid4(), uuid4(), uuid4()
    (tmp_path / "runtime/boot.id").write_text(boot.hex, encoding="ascii")
    value = {
        "schema": "companion-host-1",
        "instance_id": str(instance),
        "source_instance_id": str(source),
        "port": 18450,
        "conninfo": make_conninfo(
            host="127.0.0.1",
            port=15433,
            dbname="pcmrp_service_" + instance.hex,
            user="service_runtime_" + instance.hex,
            password="synthetic-runtime-password" * 2,
            sslmode="disable",
            connect_timeout=5,
        ),
    }
    (tmp_path / "backend/backend.json").write_text(json.dumps(value), encoding="utf-8")
    return tmp_path, value, boot


def test_complete_configuration_keeps_fixed_paths_and_private_database(enrolled):
    root, value, boot = enrolled
    config = configuration(root)
    assert str(config.database.instance_id) == value["instance_id"]
    assert str(config.database.source_instance) == value["source_instance_id"]
    assert config.boot_id == boot and config.port == 18450
    assert config.generations == root / "generations"
    assert config.view_workspace == root / "runtime/views"
    assert config.view_executable == root / "view-worker/InventoryViewWorker.exe"
    assert config.library_publications is None
    assert "synthetic-runtime-password" not in repr(config)


def library_enrollment(root, instance_id):
    for directory in ("library/generations", "library/publications"):
        (root / directory).mkdir(parents=True)
    value = {
        "schema": "companion-library-enrollment-1",
        "instance_id": instance_id,
        "resource_id": str(uuid4()),
        "drive_id": "test-drive",
        "folder_id": "pdfs",
    }
    (root / "backend/library.json").write_text(json.dumps(value))
    return value


def test_library_read_configuration_uses_only_enrolled_fixed_root(enrolled):
    root, database, _ = enrolled
    value = library_enrollment(root, database["instance_id"])
    config = configuration(root)
    assert config.library_publications.root == root / "library"
    assert config.library_publications.resource.resource_id == value["resource_id"]
    assert config.library_publications.current() is None


@pytest.mark.parametrize(
    "mutation", ["instance", "schema", "path", "credential", "resource", "missing_root", "duplicate", "oversize"]
)
def test_library_read_configuration_refuses_foreign_or_ambiguous_enrollment(enrolled, mutation):
    root, database, _ = enrolled
    value = library_enrollment(root, database["instance_id"])
    if mutation == "instance":
        value["instance_id"] = str(uuid4())
    elif mutation == "schema":
        value["schema"] = "other"
    elif mutation == "path":
        value["root"] = "../foreign"
    elif mutation == "credential":
        value["token"] = "not-a-real-token"
    elif mutation == "resource":
        value["resource_id"] = "00000000-0000-0000-0000-000000000000"
    elif mutation == "missing_root":
        (root / "library/generations").rmdir()
    raw = json.dumps(value)
    if mutation == "duplicate":
        raw = raw[:-1] + ',"schema":"companion-library-enrollment-1"}'
    if mutation == "oversize":
        raw += " " * 8193
    (root / "backend/library.json").write_text(raw)
    with pytest.raises((ValueError, OSError)):
        configuration(root)


@pytest.mark.parametrize(
    "mutation",
    [
        "schema",
        "source",
        "nil_instance",
        "port_bool",
        "port_zero",
        "extra_path",
        "remote_db",
        "pilot_db",
        "ambient_password",
        "options",
        "boot",
        "nil_boot",
        "missing_worker",
        "missing_workspace",
        "duplicate",
        "oversize",
    ],
)
def test_configuration_refuses_ambiguous_or_unenrolled_inputs(enrolled, mutation):
    root, value, _ = enrolled
    if mutation == "schema":
        value["schema"] = "policy-host-1"
    elif mutation == "source":
        value["source_instance_id"] = value["source_instance_id"].upper()
    elif mutation == "nil_instance":
        value["instance_id"] = "00000000-0000-0000-0000-000000000000"
    elif mutation.startswith("port_"):
        value["port"] = False if mutation == "port_bool" else 0
    elif mutation == "extra_path":
        value["generations"] = "untrusted"
    elif mutation in ("remote_db", "pilot_db", "ambient_password", "options"):
        target = conninfo_to_dict(value["conninfo"])
        if mutation == "remote_db":
            target["host"] = "192.0.2.1"
        elif mutation == "pilot_db":
            target["dbname"] = "pcmrp_pilot_" + value["instance_id"].replace("-", "")
        elif mutation == "ambient_password":
            del target["password"]
        else:
            target["options"] = "-c role=postgres"
        value["conninfo"] = make_conninfo(**target)
    elif mutation in ("boot", "nil_boot"):
        (root / "runtime/boot.id").write_text("0" * 32 if mutation == "nil_boot" else "invalid", encoding="ascii")
    elif mutation == "missing_worker":
        (root / "view-worker/InventoryViewWorker.exe").unlink()
    elif mutation == "missing_workspace":
        (root / "runtime/views").rmdir()
    encoded = json.dumps(value)
    if mutation == "duplicate":
        encoded = '{"port":18450,' + encoded[1:]
    elif mutation == "oversize":
        encoded += " " * 16384
    (root / "backend/backend.json").write_text(encoded, encoding="utf-8")
    with pytest.raises((ValueError, OSError)):
        configuration(root)
