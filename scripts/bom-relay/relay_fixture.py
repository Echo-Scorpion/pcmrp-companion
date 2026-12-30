"""Start the real split-host relay on loopback for one enrolled detached company."""

import hashlib
import json
import os
import shutil
import socket
import subprocess
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


def leaf(usage):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Detached Companion BOM relay")])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .issuer_name(subject)
        .subject_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([usage]), critical=False)
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip_address("127.0.0.1"))]), critical=False)
        .sign(key, hashes.SHA256())
    )
    return key, cert


@contextmanager
def detached_relay(backend, client, relay_binary=None, *, routine=False):
    backend, client = Path(backend), Path(client)
    runs = (
        Path(os.environ["LOCALAPPDATA"])
        / "PCMRPCompanion/Rehearsals/engineering-bom-970p/direct-writer-qualification/runs"
    )
    assert backend.resolve(strict=True) == backend and backend.parent.parent == runs and backend.name == "backend"
    assert client.is_absolute() and client.resolve() == client and backend != client
    exe = backend / "bom-writer/Pcmrp.BomRelay.exe"
    if relay_binary:
        shutil.copyfile(relay_binary, exe)
    if not exe.is_file():
        subprocess.run(
            [
                "pwsh.exe",
                "-NoProfile",
                "-File",
                str(Path(__file__).with_name("Build-BomRelay.ps1")),
                "-OutputDirectory",
                str(exe.parent),
            ],
            check=True,
            capture_output=True,
        )
    client.mkdir(parents=True, exist_ok=True)
    peer = client / "bom-peer"
    peer.mkdir(exist_ok=False)
    server_key, server = leaf(ExtendedKeyUsageOID.SERVER_AUTH)
    client_key, cert = leaf(ExtendedKeyUsageOID.CLIENT_AUTH)
    server_pin = server.fingerprint(hashes.SHA256()).hex().upper()
    client_pin = cert.fingerprint(hashes.SHA256()).hex().upper()
    (backend / "detached-relay.pfx").write_bytes(
        pkcs12.serialize_key_and_certificates(b"detached", server_key, server, None, serialization.NoEncryption())
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    raw = (backend / "bom-release-production.json").read_bytes()
    (peer / ("routine.json" if routine else "window.json")).write_bytes(raw)
    (peer / "server.pem").write_bytes(server.public_bytes(serialization.Encoding.PEM))
    (peer / "client.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (peer / "client-key.pem").write_bytes(
        client_key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
    )
    (backend / "bom-relay.json").write_text(
        json.dumps(
            dict(
                schema="companion-bom-relay-1",
                bind_address="127.0.0.1",
                port=port,
                server_certificate_sha256=server_pin,
                client_certificate_sha256=client_pin,
            )
        )
    )
    (client / "bom-release-remote.json").write_text(
        json.dumps(
            dict(
                schema="companion-bom-routine-remote-1" if routine else "companion-bom-remote-1",
                host="127.0.0.1",
                port=port,
                server_certificate_sha256=server_pin,
                **{"policy_sha256" if routine else "window_sha256": hashlib.sha256(raw).hexdigest().upper()},
            )
        )
    )
    with subprocess.Popen(
        [str(exe), "--detached"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ) as process:
        try:
            with ThreadPoolExecutor(1) as pool:
                line = pool.submit(process.stdout.readline)
                try:
                    if line.result(timeout=90).strip() != b"ready":
                        raise RuntimeError(process.stderr.read(2048).decode(errors="replace"))
                except TimeoutError:
                    process.kill()
                    raise
            yield process
        finally:
            try:
                if process.poll() is None:
                    process.communicate(input=b"\n", timeout=120)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
                raise
            finally:
                (backend / "detached-relay.pfx").unlink(missing_ok=True)
                (peer / "client-key.pem").unlink(missing_ok=True)
            if process.returncode:
                raise RuntimeError("Detached relay failed during shutdown")
