"""Explicit new Companion host preparation, separate from service startup.

The administrator host protects every input/ancestor, owns the initializer and
database processes, verifies their receipts and keeps public access withdrawn.
No source discovery, old-store adoption, service control or automatic retry.
"""

import json
import os
import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.bridge_assertions import valid_sid
from book_builder.pilot.enrollment_files import ordinary, read_bytes, read_text, unique_object, write_new
from book_builder.postgres_runtime import TARGET_KEYS
from book_builder.private_cluster import write_configuration

from .enrollment import Baseline, create_service_database
from .private_tls import write_identity

DATABASE_PORT = 15434
BACKEND_PORT = 18450
BOOTSTRAP_ROLE = "pcmrp_service_bootstrap"


def _uuid(value):
    if not isinstance(value, str):
        raise ValueError("Invalid Companion installation identity")
    result = UUID(value)
    if not result.int or str(result) != value:
        raise ValueError("Invalid Companion installation identity")
    return result


def _digest(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None


def _json(path, limit):
    value = read_bytes(path, limit)
    return json.loads(value, object_pairs_hook=unique_object), sha256(value).hexdigest()


@dataclass(frozen=True)
class SelectedInputs:
    source_instance: UUID
    administrator_sid: str
    inputs_sha256: str
    baseline: Baseline = field(repr=False)
    signing_key: rsa.RSAPublicKey = field(repr=False)


def selected_inputs(root: Path) -> SelectedInputs:
    inputs = root / "admin/inputs"
    ordinary(inputs)
    if set(path.name for path in inputs.iterdir()) != {"selection.json", "baseline.json", "signing-public.cer"}:
        raise ValueError("Expected the exact selected Companion installation inputs")
    value, digest = _json(inputs / "selection.json", 4096)
    if (
        not isinstance(value, dict)
        or set(value)
        != {"schema", "source_instance_id", "administrator_sid", "baseline_sha256", "signing_certificate_sha256"}
        or value["schema"] != "companion-install-inputs-1"
        or not valid_sid(value["administrator_sid"])
        or not _digest(value["baseline_sha256"])
        or not _digest(value["signing_certificate_sha256"])
    ):
        raise ValueError("Invalid selected Companion installation inputs")
    source = _uuid(value["source_instance_id"])
    raw = read_bytes(inputs / "baseline.json", 17 * 1024 * 1024)
    if sha256(raw).hexdigest() != value["baseline_sha256"]:
        raise ValueError("Selected baseline bytes differ from enrollment")
    json.loads(raw, object_pairs_hook=unique_object)
    baseline = Baseline.model_validate_json(raw)
    der = read_bytes(inputs / "signing-public.cer", 8192)
    if sha256(der).hexdigest() != value["signing_certificate_sha256"]:
        raise ValueError("Selected signing identity differs from enrollment")
    certificate = x509.load_der_x509_certificate(der)
    key, now = certificate.public_key(), datetime.now(UTC)
    if (
        not isinstance(key, rsa.RSAPublicKey)
        or not 2048 <= key.key_size <= 4096
        or not certificate.not_valid_before_utc <= now < certificate.not_valid_after_utc
    ):
        raise ValueError("Invalid Companion signing certificate")
    return SelectedInputs(source, value["administrator_sid"], digest, baseline, key)


def prepare_cluster(root: Path) -> dict:
    """Claim new configuration only. Native initdb runs as a separate owned step."""
    selected = selected_inputs(root)
    admin, database, backend = (root / name for name in ("admin", "database", "backend"))
    for path in (root, admin, database, backend):
        ordinary(path)
        if not path.is_dir():
            raise ValueError("Missing Companion preparation directory")
    for path in admin.iterdir():
        ordinary(path)
        if not path.is_dir() or path.name not in {"inputs", "temp", "operations"}:
            raise ValueError("Cluster preparation requires unused administrator inputs")
    if any(database.iterdir()) or any(backend.iterdir()):
        raise ValueError("Cluster preparation requires new empty directories")
    write_new(admin / "prepare.launch", b"companion-cluster-prepare-1")
    cluster, service, token = uuid4(), uuid4(), uuid4()
    password = secrets.token_urlsafe(32)
    for path, identity in (
        (admin / "cluster.id", cluster),
        (database / "instance.id", cluster),
        (admin / "service.id", service),
        (admin / "source-instance.id", selected.source_instance),
    ):
        write_new(path, str(identity).encode("ascii"))
    write_new(admin / "initial-password", password.encode("ascii"))
    bootstrap = {
        "schema": "companion-bootstrap-1",
        "cluster_id": str(cluster),
        "service_id": str(service),
        "source_instance_id": str(selected.source_instance),
        "bootstrap_token": str(token),
        "inputs_sha256": selected.inputs_sha256,
        "owner_conninfo": make_conninfo(
            host="127.0.0.1",
            port=DATABASE_PORT,
            dbname="postgres",
            user=BOOTSTRAP_ROLE,
            password=password,
            connect_timeout=5,
            sslmode="disable",
        ),
    }
    write_new(admin / "bootstrap.json", json.dumps(bootstrap).encode("utf-8"))
    write_configuration(database, port=DATABASE_PORT, marker="pcmrp.service_bootstrap", token=token)
    result = {
        "schema": "companion-cluster-prepared-1",
        "clusterId": str(cluster),
        "instanceId": str(service),
        "sourceInstanceId": str(selected.source_instance),
        "inputsSha256": selected.inputs_sha256,
        "port": DATABASE_PORT,
        "bootstrapRole": BOOTSTRAP_ROLE,
    }
    write_new(admin / "cluster.complete.json", json.dumps(result, indent=2).encode("utf-8"))
    return result


@dataclass(frozen=True)
class Bootstrap:
    cluster: UUID
    service: UUID
    token: UUID = field(repr=False)
    owner_conninfo: str = field(repr=False)


def _bootstrap(root, selected):
    value, _ = _json(root / "admin/bootstrap.json", 16384)
    if (
        not isinstance(value, dict)
        or set(value)
        != {
            "schema",
            "cluster_id",
            "service_id",
            "source_instance_id",
            "bootstrap_token",
            "inputs_sha256",
            "owner_conninfo",
        }
        or value["schema"] != "companion-bootstrap-1"
        or value["inputs_sha256"] != selected.inputs_sha256
        or _uuid(value["source_instance_id"]) != selected.source_instance
        or not isinstance(value["owner_conninfo"], str)
        or not 1 <= len(value["owner_conninfo"]) <= 4096
    ):
        raise ValueError("Companion preparation differs from selected inputs")
    cluster, service, token = (_uuid(value[key]) for key in ("cluster_id", "service_id", "bootstrap_token"))
    if cluster == service:
        raise ValueError("Companion service and cluster require separate identities")
    for path, identity in (
        ("admin/cluster.id", cluster),
        ("database/instance.id", cluster),
        ("admin/service.id", service),
        ("admin/source-instance.id", selected.source_instance),
    ):
        if _uuid(read_text(root / path, 36)) != identity:
            raise ValueError("Companion administrator identity changed")
    target = conninfo_to_dict(value["owner_conninfo"])
    if (
        set(target) != TARGET_KEYS
        or target["host"] != "127.0.0.1"
        or target["port"] != str(DATABASE_PORT)
        or target["dbname"] != "postgres"
        or target["user"] != BOOTSTRAP_ROLE
        or target["sslmode"] != "disable"
        or target["connect_timeout"] != "5"
        or not 32 <= len(target["password"]) <= 256
    ):
        raise ValueError("Expected the complete private Companion bootstrap connection")
    complete, _ = _json(root / "admin/cluster.complete.json", 4096)
    expected = {
        "schema": "companion-cluster-prepared-1",
        "clusterId": str(cluster),
        "instanceId": str(service),
        "sourceInstanceId": str(selected.source_instance),
        "inputsSha256": selected.inputs_sha256,
        "port": DATABASE_PORT,
        "bootstrapRole": BOOTSTRAP_ROLE,
    }
    if complete != expected or read_bytes(root / "admin/prepare.launch", 64) != b"companion-cluster-prepare-1":
        raise ValueError("Companion cluster preparation is incomplete")
    return Bootstrap(cluster, service, token, value["owner_conninfo"])


def enroll(root: Path) -> dict:
    """Create one private database and worker configuration from pinned selections."""
    selected = selected_inputs(root)
    bootstrap = _bootstrap(root, selected)
    admin, backend = root / "admin", root / "backend"
    ordinary(backend)
    if (
        any(backend.iterdir())
        or os.path.lexists(admin / "backend.launch")
        or os.path.lexists(admin / "backend.complete.json")
    ):
        raise ValueError("Backend preparation already attempted; inspect retained evidence")
    write_new(admin / "backend.launch", bootstrap.service.hex.encode("ascii"))
    database = create_service_database(
        bootstrap.owner_conninfo,
        bootstrap_token=bootstrap.token,
        instance_id=bootstrap.service,
        source_instance=selected.source_instance,
        administrator_sid=selected.administrator_sid,
        runtime_password=secrets.token_urlsafe(32),
        baseline=selected.baseline,
    )
    write_new(
        backend / "signer-public.pem",
        selected.signing_key.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo),
    )
    certificate = write_identity(backend)
    write_new(backend / "instance.id", str(bootstrap.service).encode("ascii"))
    write_new(backend / "source-instance.id", str(selected.source_instance).encode("ascii"))
    write_new(
        backend / "backend.json",
        json.dumps(
            {
                "schema": "companion-host-1",
                "instance_id": str(bootstrap.service),
                "source_instance_id": str(selected.source_instance),
                "conninfo": database.conninfo,
                "port": BACKEND_PORT,
            }
        ).encode("utf-8"),
    )
    result = {
        "schema": "companion-backend-enrolled-1",
        "clusterId": str(bootstrap.cluster),
        "instanceId": str(bootstrap.service),
        "sourceInstanceId": str(selected.source_instance),
        "inputsSha256": selected.inputs_sha256,
        "baselinePolicySha256": selected.baseline.values.digest,
        "certificateSha256": certificate.fingerprint(hashes.SHA256()).hex().upper(),
        "certificateExpiresAtUtc": certificate.not_valid_after_utc.isoformat(),
        "files": [
            {"path": path.name, "sha256": sha256(read_bytes(path, 16384)).hexdigest().upper()}
            for path in sorted(backend.iterdir())
        ],
    }
    write_new(admin / "backend.complete.json", json.dumps(result, indent=2).encode("utf-8"))
    return result


def publish_initial(root: Path) -> dict:
    """Publish one pinned prepared generation into a new enrolled backend.

    Host orchestration keeps the app disabled and the private database ready.
    This operation has a durable create-only claim: uncertain publication is
    retained for inspection rather than retried or replaced automatically.
    """
    from pcmrp.source_generation import PreparedSourceGeneration

    from .host_configuration import read_database_configuration
    from .policy import PolicyService
    from .source_publication import SourcePublications

    selected = selected_inputs(root)
    bootstrap = _bootstrap(root, selected)
    database, port = read_database_configuration(root / "backend")
    if (
        database.instance_id != bootstrap.service
        or database.source_instance != selected.source_instance
        or port != BACKEND_PORT
        or conninfo_to_dict(database.conninfo)["port"] != str(DATABASE_PORT)
    ):
        raise ValueError("Initial publication target differs from enrollment")
    for name, identity in (("instance.id", bootstrap.service), ("source-instance.id", selected.source_instance)):
        if _uuid(read_text(root / "backend" / name, 36)) != identity:
            raise ValueError("Initial publication backend identity differs")
    admin = root / "admin"
    complete, _ = _json(admin / "backend.complete.json", 16384)
    if (
        complete["schema"] != "companion-backend-enrolled-1"
        or complete["clusterId"] != str(bootstrap.cluster)
        or complete["instanceId"] != str(bootstrap.service)
        or complete["sourceInstanceId"] != str(selected.source_instance)
        or complete["inputsSha256"] != selected.inputs_sha256
    ):
        raise ValueError("Backend completion differs from selected enrollment")
    expected = {"backend.json", "instance.id", "source-instance.id", "signer-public.pem", "tls.pem", "tls-key.pem"}
    if {path.name for path in (root / "backend").iterdir()} != expected:
        raise ValueError("Unexpected physical backend enrollment membership")
    for item in complete["files"]:
        if item["path"] not in expected:
            raise ValueError("Unexpected backend enrollment file")
        expected.remove(item["path"])
        if sha256(read_bytes(root / "backend" / item["path"], 16384)).hexdigest().upper() != item["sha256"]:
            raise ValueError("Backend file differs from its enrollment receipt")
    if expected:
        raise ValueError("Incomplete backend enrollment file inventory")
    if any(os.path.lexists(admin / name) for name in ("initial-source.launch", "initial-source.complete.json")):
        raise ValueError("Initial publication already attempted; inspect retained evidence")
    selection, selection_digest = _json(admin / "initial-source.json", 4096)
    if (
        not isinstance(selection, dict)
        or set(selection) != {"schema", "storage_key", "generation_id"}
        or selection["schema"] != "companion-initial-source-1"
        or not isinstance(selection["storage_key"], str)
        or not _digest(selection["generation_id"])
    ):
        raise ValueError("Invalid initial source selection")
    storage = UUID(hex=selection["storage_key"])
    if not storage.int or storage.hex != selection["storage_key"]:
        raise ValueError("Invalid initial source storage identity")
    generations = root / "generations"
    directory = generations / storage.hex
    ordinary(generations)
    ordinary(directory)
    manifest, manifest_digest = _json(directory / "generation.json", 16384)
    snapshot = directory / "snapshot.db"
    ordinary(snapshot)
    if (
        manifest_digest != selection["generation_id"]
        or manifest["schema"] != "pcmrp-prepared-source-1"
        or manifest["backendPublished"] is not False
        or not _digest(manifest["snapshotSha256"])
        or not _digest(manifest["receipt"]["receiptSha256"])
        or manifest["receipt"]["instanceId"] != str(selected.source_instance)
        or type(manifest["snapshotBytes"]) is not int
        or not 1 <= manifest["snapshotBytes"] <= 1024 * 1024 * 1024
        or not snapshot.is_file()
        or snapshot.stat().st_nlink != 1
        or snapshot.stat().st_size != manifest["snapshotBytes"]
    ):
        raise ValueError("Initial source differs from its protected selection")
    generation = PreparedSourceGeneration(
        directory,
        manifest_digest,
        manifest["snapshotSha256"],
        manifest["receipt"]["receiptSha256"],
        manifest["capturedAtUtc"],
    )
    sources = SourcePublications(database, generations=generations, source_instance=selected.source_instance)
    policy = PolicyService(database, source_instance=selected.source_instance).for_refresh()
    if (
        policy.generation_id is not None
        or policy.revision != 1
        or policy.cursor != 0
        or policy.values != selected.baseline.values
    ):
        raise ValueError("Initial publication requires the unchanged enrolled baseline")
    write_new(admin / "initial-source.launch", selection_digest.encode("ascii"))
    publication = sources.publish(generation, expected_generation=None, expected_policy_revision=1)
    result = {
        "schema": "companion-initial-source-published-1",
        "clusterId": str(bootstrap.cluster),
        "instanceId": str(bootstrap.service),
        "sourceInstanceId": str(selected.source_instance),
        "selectionSha256": selection_digest,
        "generationId": publication.generation.generation_id,
        "cursor": str(publication.cursor),
        "observationCount": publication.observation_count,
    }
    write_new(admin / "initial-source.complete.json", json.dumps(result, indent=2).encode("utf-8"))
    return result
