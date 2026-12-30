"""Explicit administrator preparation of one new synthetic backend, never startup."""

import argparse
import hashlib
import json
import os
import secrets
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from book_builder.pilot.bootstrap_enrollment import (
    BOOTSTRAP_ROLE,
    DATABASE_PORT,
    preparation_claim,
    read_bootstrap,
)
from book_builder.pilot.enrollment_files import ordinary, read_bytes
from book_builder.pilot.enrollment_files import write_new as _write_new
from book_builder.pilot.schema import area_digest, create_synthetic_instance
from book_builder.private_cluster import write_configuration
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from psycopg.conninfo import make_conninfo
from tls_identity import write_tls_identity


def prepare_cluster(
    root: Path, administrator_sid: str, *, stockroom_sid: str | None = None
):
    """Write new private-cluster inputs; never execute PostgreSQL or register it."""
    claim = preparation_claim(administrator_sid, stockroom_sid)
    for path in (root, root / "admin", root / "database", root / "backend"):
        ordinary(path)
        if not path.is_dir():
            raise ValueError("Missing pilot preparation directory")
    admin, database = root / "admin", root / "database"
    for path in admin.iterdir():
        ordinary(path)
        if path.name not in {"temp", "operations"} or not path.is_dir():
            raise ValueError("Cluster preparation requires unused administrator inputs")
    if any(database.iterdir()) or any((root / "backend").iterdir()):
        raise ValueError("Cluster preparation requires new empty directories")
    _write_new(admin / "prepare.launch", claim)
    instance, token, password = uuid4(), uuid4(), secrets.token_urlsafe(32)
    _write_new(admin / "cluster.id", str(instance).encode("ascii"))
    _write_new(database / "instance.id", str(instance).encode("ascii"))
    _write_new(admin / "initial-password", password.encode("ascii"))
    owner = make_conninfo(
        host="127.0.0.1",
        port=DATABASE_PORT,
        dbname="postgres",
        user=BOOTSTRAP_ROLE,
        password=password,
        connect_timeout=5,
        sslmode="disable",
    )
    bootstrap = {
        "schema": "pilot-bootstrap-1",
        "synthetic": True,
        "instance_id": str(instance),
        "bootstrap_token": str(token),
        "administrator_sid": administrator_sid,
        "owner_conninfo": owner,
    }
    if stockroom_sid is not None:
        bootstrap.update(schema="pilot-bootstrap-2", stockroom_sid=stockroom_sid)
    data = json.dumps(bootstrap).encode("utf-8")
    _write_new(admin / "bootstrap.json", data)

    write_configuration(
        database, port=DATABASE_PORT, marker="pcmrp.synthetic_bootstrap", token=token
    )
    result = {
        "schema": "pilot-cluster-prepared-1",
        "synthetic": True,
        "instance_id": str(instance),
        "port": DATABASE_PORT,
        "bootstrapRole": BOOTSTRAP_ROLE,
    }
    if stockroom_sid is not None:
        result["bootstrapSha256"] = hashlib.sha256(data).hexdigest().upper()
        result["claimSha256"] = hashlib.sha256(claim).hexdigest().upper()
    _write_new(
        admin / "cluster.complete.json", json.dumps(result, indent=2).encode("utf-8")
    )
    return result


def enroll(root: Path):
    """The caller protects ACLs and owns cluster/service lifetime outside this tool.

    Credentials come only from the administrator-owned enrollment file. Failure
    keeps the launch claim and partial resources; there is no implicit retry,
    deletion or adoption. A completion receipt is required before activation.
    """
    for path in (root, root / "admin", root / "backend"):
        ordinary(path)
        if not path.is_dir():
            raise ValueError("Missing pilot preparation directory")
    admin, backend = root / "admin", root / "backend"
    if (
        any(backend.iterdir())
        or (admin / "backend.launch").exists()
        or (admin / "backend.complete.json").exists()
    ):
        raise ValueError(
            "Backend preparation has already been attempted; inspect retained evidence"
        )
    bootstrap = read_bootstrap(root, port=DATABASE_PORT, role=BOOTSTRAP_ROLE)
    instance, token = bootstrap.instance_id, bootstrap.bootstrap_token
    certificate = x509.load_der_x509_certificate(
        read_bytes(root / "signing-public.cer", 8192)
    )
    key = certificate.public_key()
    now = datetime.now(UTC)
    if (
        not isinstance(key, rsa.RSAPublicKey)
        or not 2048 <= key.key_size <= 4096
        or not certificate.not_valid_before_utc <= now < certificate.not_valid_after_utc
    ):
        raise ValueError("Invalid enrolled signing certificate")

    _write_new(admin / "backend.launch", instance.hex.encode("ascii"))
    database = create_synthetic_instance(
        bootstrap.owner_conninfo,
        bootstrap_token=token,
        instance_id=instance,
        administrator_sid=bootstrap.administrator_sid,
        stockroom_sid=bootstrap.stockroom_sid,
        runtime_password=secrets.token_urlsafe(32),
    )
    with database.connect() as connection:
        if bootstrap.stockroom_sid is not None:
            people = connection.execute(
                "SELECT i.migration_sha256, t.fixture, t.administrator_sid, t.stockroom_sid, "
                "a.role AS administrator_role, s.role AS stockroom_role "
                "FROM pilot.area_trial t JOIN pilot.instance i USING (singleton) "
                "JOIN pilot.principals a ON a.sid = t.administrator_sid "
                "JOIN pilot.principals s ON s.sid = t.stockroom_sid "
                "WHERE t.singleton AND t.last_entry = 0 AND a.enabled AND s.enabled"
            ).fetchone()
            if people != {
                "migration_sha256": area_digest(),
                "fixture": "PILOT-STOCK-1/v1",
                "administrator_sid": bootstrap.administrator_sid,
                "stockroom_sid": bootstrap.stockroom_sid,
                "administrator_role": "Administrator",
                "stockroom_role": "Operator",
            }:
                raise ValueError("Prepared stockroom differs from enrollment")
    _write_new(
        backend / "signer-public.pem",
        key.public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        ),
    )
    tls = write_tls_identity(backend)
    _write_new(backend / "instance.id", str(instance).encode("ascii"))
    _write_new(
        backend / "backend.json",
        json.dumps(
            {
                "schema": "policy-host-1",
                "synthetic": True,
                "instance_id": str(instance),
                "conninfo": database.conninfo,
            }
        ).encode("utf-8"),
    )
    result = {
        "schema": "pilot-backend-enrolled-1",
        "synthetic": True,
        "instance_id": str(instance),
        "certificateSha256": tls.fingerprint(hashes.SHA256()).hex().upper(),
        "files": [
            {
                "path": path.name,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest().upper(),
            }
            for path in sorted(backend.iterdir())
        ],
    }
    _write_new(
        admin / "backend.complete.json", json.dumps(result, indent=2).encode("utf-8")
    )
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument(
        "--mode",
        choices=(
            "Prepare",
            "Enroll",
            "PrepareBoot",
            "RecoverReport",
            "ReadPrincipal",
            "ChangePrincipal",
            "ExportBackup",
        ),
        default="Enroll",
    )
    parser.add_argument("--allowed-sid", action="append", default=[])
    parser.add_argument("--stockroom-sid", action="append", default=[])
    parser.add_argument("--profile", choices=("app", "database"))
    parser.add_argument("--request")
    args = parser.parse_args()
    try:
        if (args.mode == "PrepareBoot") != (args.profile is not None):
            raise ValueError("Boot profile belongs only to boot preparation")
        if (
            args.mode in ("ReadPrincipal", "ChangePrincipal", "ExportBackup")
            and args.request is None
        ):
            raise ValueError("Maintenance requires a native request")
        result_path = None
        if args.request is not None:
            request = UUID(args.request)
            if not request.int or request.hex != args.request:
                raise ValueError("Invalid native operation identity")
            operation = args.root / "admin/operations" / args.request
            ordinary(operation)
            read_bytes(operation / "setup.launch", 1024)
            result_path = operation / "operation.json"
            if os.path.lexists(result_path):
                raise ValueError("Native operation already produced a result")
        if args.mode == "Prepare":
            if len(args.allowed_sid) != 1 or len(args.stockroom_sid) > 1:
                raise ValueError("Select each pilot person exactly once")
            result = prepare_cluster(
                args.root,
                args.allowed_sid[0],
                stockroom_sid=args.stockroom_sid[0] if args.stockroom_sid else None,
            )
        elif args.allowed_sid or args.stockroom_sid:
            raise ValueError("Person selection belongs only to initial preparation")
        elif args.mode in ("ReadPrincipal", "ChangePrincipal"):
            from book_builder.pilot.principal_setup import execute_request

            result = execute_request(args.root, operation, args.mode)
        elif args.mode == "ExportBackup":
            from book_builder.pilot.backup_setup import export_request

            result = export_request(args.root, operation)
        elif args.mode == "RecoverReport":
            from book_builder.pilot.report_recovery import recover_report

            result = recover_report(args.root)
        elif args.mode == "PrepareBoot":
            from book_builder.pilot.boot_history import prepare_boot

            result = prepare_boot(args.root, args.profile)
        else:
            result = enroll(args.root)
        if result_path is not None:
            _write_new(result_path, json.dumps(result, indent=2).encode("utf-8"))
    except Exception:  # noqa: BLE001 -- fixed CLI boundary must not expose connection diagnostics
        # Never print a DSN, password, server error or traceback.
        print(
            "Backend enrollment failed; retain the claim and inspect protected setup evidence."
        )
        return 1
    print(json.dumps(result, indent=2))
    return 1 if result.get("status") == "cleanup-required" else 0


if __name__ == "__main__":
    raise SystemExit(main())
