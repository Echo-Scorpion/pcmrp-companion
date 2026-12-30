"""Private worker for the hosted Windows employee acceptance VM. No external DB or pc/MRP files."""

import asyncio
import hashlib
import ipaddress
import json
import os
import secrets
import sys
import traceback
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import uvicorn
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api import InventoryOperations
from book_builder.service.employee_admin import execute_admin
from book_builder.service.enrollment import Baseline, create_service_database
from book_builder.service.http import InventoryBackend
from book_builder.service.source_publication import SourcePublications
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_service_policy import ADMIN, baseline
from pilot_tests.test_service_users import FLAGS
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE


class TestDirectories:
    def __init__(self, directory):
        self.directory = directory

    def mktemp(self, name):
        path = self.directory / name
        path.mkdir()
        return path


def tls(directory):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(hours=3))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
            ),
            critical=False,
        )
        .add_extension(
            x509.KeyUsage(True, False, True, False, False, False, False, None, None),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False
        )
        .sign(key, hashes.SHA256())
    )
    (directory / "backend.pem").write_bytes(
        certificate.public_bytes(serialization.Encoding.PEM)
    )
    (directory / "backend.key").write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return (
        hashlib.sha256(certificate.public_bytes(serialization.Encoding.DER))
        .hexdigest()
        .upper()
    )


async def serve(operations, directory, pin):
    (directory / "worker.phase").write_text("HTTPS startup", encoding="ascii")
    server = uvicorn.Server(
        uvicorn.Config(
            InventoryBackend(operations, "127.0.0.1:18450"),
            host="127.0.0.1",
            port=18450,
            proxy_headers=False,
            access_log=False,
            lifespan="off",
            log_level="warning",
            ssl_certfile=str(directory / "backend.pem"),
            ssl_keyfile=str(directory / "backend.key"),
        )
    )
    task = asyncio.create_task(server.serve())
    while not server.started:
        if task.done():
            await task
            raise RuntimeError("Fixture worker did not bind")
        await asyncio.sleep(0.1)
    (directory / "backend.ready").write_text(pin, encoding="ascii")
    try:
        async with asyncio.timeout(3600):
            while not (directory / "stop").exists():
                if task.done():
                    await task
                    raise RuntimeError("Fixture worker exited during acceptance")
                await asyncio.sleep(0.3)
    finally:
        server.should_exit = True
        await task


def main():
    directory = Path(sys.argv[1]).resolve(strict=True)
    if (
        os.name != "nt"
        or os.getenv("GITHUB_ACTIONS") != "true"
        or directory.parent != Path(os.environ["RUNNER_TEMP"]).resolve()
    ):
        raise SystemExit("Requires isolated hosted Windows runner directory")
    settings_path = directory / "accounts.json"
    phase = directory / "worker.phase"
    phase.write_text("test certificate", encoding="ascii")
    settings = json.loads(settings_path.read_text(encoding="utf-8-sig"))
    settings_path.unlink()
    key = x509.load_der_x509_certificate(
        (directory / "gateway.cer").read_bytes()
    ).public_key()
    pin = tls(directory)
    generations = directory / "generations"
    generations.mkdir()
    source = UUID(INSTANCE)
    phase.write_text("PostgreSQL initialization", encoding="ascii")
    with _owned_postgres(TestDirectories(directory), kind="service") as cluster:
        phase.write_text("service enrollment", encoding="ascii")
        db = create_service_database(
            cluster.conninfo,
            bootstrap_token=cluster.bootstrap_token,
            instance_id=UUID(settings["instance"]),
            source_instance=source,
            administrator_sid=ADMIN.sid,
            runtime_password=secrets.token_urlsafe(48),
            baseline=Baseline(
                source_id="fixture", capture_sha256="a" * 64, values=baseline()
            ),
        )
        with db.pooled() as database:
            phase.write_text("synthetic source publication", encoding="ascii")
            source_store = SourcePublications(
                database, generations=generations, source_instance=source
            )
            source_store.publish(
                generation(generations, stock=8), expected_generation=None
            )
            ops = InventoryOperations(
                key, database, generations=generations, source_instance=source
            )
            try:
                phase.write_text("employee provisioning", encoding="ascii")
                context = ops._context(ADMIN)
                for employee in settings["employees"]:
                    payload = {
                        "expected_context": context.model_dump(),
                        "username": employee["username"],
                        "display_name": employee["username"],
                        "temporary_password": employee["temporaryPassword"],
                        "permissions": FLAGS,
                    }
                    command = ServiceRequest(
                        "POST",
                        "/users/create-managed",
                        json.dumps(payload).encode(),
                        "application/json",
                        CONTRACT,
                        "",
                        str(uuid4()),
                    )
                    if (
                        execute_admin(ops.users.store, ADMIN, context, command)[0]
                        != 200
                    ):
                        raise RuntimeError("Synthetic employee creation failed")
                asyncio.run(serve(ops, directory, pin))
            finally:
                ops.close()


def report_failure(exception_type, _exception, trace):
    frames = traceback.extract_tb(trace)[-5:]
    where = " ".join(f"{Path(frame.filename).name}:{frame.lineno}" for frame in frames)
    print(f"Fixture worker failed [{exception_type.__name__}] {where}", file=sys.stderr)


if __name__ == "__main__":
    sys.excepthook = report_failure
    main()
