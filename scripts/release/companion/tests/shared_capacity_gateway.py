"""Hand off exclusively ephemeral certificates to an isolated loopback IIS site."""

import hashlib
import http.client
import json
import secrets
import socket
import ssl
import subprocess
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import monotonic, sleep

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

IIS_PROFILES = ("16-10", "48-10", "48-32")
DEFAULT_IIS_PROFILE = IIS_PROFILES[0]
IIS_LAUNCHER = Path(__file__).with_name("Start-DetachedCapacityGateway.ps1")
HOST_DEFERRALS = {
    "native-windows-administrator-required": "A native Windows administrator session is required to inspect this host.",
    "companion-installation": "A Companion service installation is present.",
    "companion-service": "A Companion Windows service is present.",
    "companion-source-task": "A Companion source refresh task is registered.",
    "companion-iis": "Companion already has a registered IIS site or application pool.",
    "host-inspection-unavailable": "The host could not be fully inspected.",
}


class IisRehearsalDeferred(RuntimeError):
    """The host was not positively identified as a detached IIS test machine."""


def _host_deferral(detail):
    return IisRehearsalDeferred(
        f"Full IIS rehearsal deferred. {detail} Run the detached backend on this host without "
        "--iis, --gateway-bin or --iis-profile, or run the full IIS test on a separate Windows host or guest."
    )


def require_standalone_iis():
    """Ask the installed launcher before creating any fixture files or processes."""
    detail = HOST_DEFERRALS["host-inspection-unavailable"]
    try:
        completed = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "RemoteSigned",
                "-File",
                str(IIS_LAUNCHER),
                "-Preflight",
            ],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=60,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        receipt = json.loads(completed.stdout)
        if completed.returncode == 0 and receipt == {"status": "standalone", "reason": "standalone-host"}:
            return
        if completed.returncode == 75 and isinstance(receipt, dict) and receipt.get("status") == "deferred":
            reason = receipt.get("reason")
            if isinstance(reason, str):
                detail = HOST_DEFERRALS.get(reason, detail)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        pass
    raise _host_deferral(detail)


def verified_iis_limits(directory, instance_id, port, profile):
    """Return only the numeric settings read back for this specific IIS site."""
    if profile not in IIS_PROFILES:
        raise ValueError("Unsupported detached IIS profile")
    connections, queue = map(int, profile.split("-"))
    expected = {
        "max_connections": connections,
        "queue_length": queue,
        "max_processes": 1,
        "connection_timeout_seconds": 40,
    }
    actual = json.loads((directory / "effective-limits.json").read_bytes())
    if (
        not isinstance(actual, dict)
        or actual.get("instance") != instance_id.hex
        or type(actual.get("port")) is not int
        or actual["port"] != port
    ):
        raise ValueError("IIS limits receipt belongs to another fixture")
    for key, value in expected.items():
        if type(actual.get(key)) is not int or actual[key] != value:
            raise ValueError(f"Detached IIS readback differs for {key}")
    return {key: actual[key] for key in expected}


def wait_for_test_certificate(port, certificate_file, expected_digest, timeout=15):
    """Require this run's leaf before sending an employee activation to HTTP.sys."""
    context = ssl.create_default_context(cafile=str(certificate_file))
    deadline = monotonic() + timeout
    while True:
        try:
            connection = http.client.HTTPSConnection("127.0.0.1", port, timeout=3, context=context)
            try:
                connection.connect()
                actual = hashlib.sha256(connection.sock.getpeercert(binary_form=True)).digest()
                if actual != expected_digest:
                    raise ValueError("Detached IIS presented an unexpected certificate")
                # A healthy employee handler rejects this credential-free request.
                connection.request("GET", "/employee/users/access")
                response = connection.getresponse()
                if response.status == 401:
                    return
                if response.status != 503:
                    raise ValueError(f"Detached employee gateway readiness returned HTTP {response.status}")
                raise OSError("Detached application pool is warming up")
            finally:
                connection.close()
        except ssl.SSLCertVerificationError:
            raise
        except OSError as exc:
            if monotonic() >= deadline:
                raise TimeoutError(f"Detached IIS TLS setup failed: {type(exc).__name__}") from exc
            sleep(0.25)


@contextmanager
def iis_gateway(directory, bin_dir, instance_id, signer, backend_port, profile=DEFAULT_IIS_PROFILE):
    if profile not in IIS_PROFILES:
        raise ValueError("Unsupported detached IIS profile")
    if not IIS_LAUNCHER.is_file() or not bin_dir.is_dir():
        raise ValueError("Detached IIS gateway launcher and compiled gateway binaries required")
    now = datetime.now(UTC)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Companion detached benchmark")])
    signing = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(signer.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=2))
        .not_valid_after(now + timedelta(hours=3))
        .sign(signer, hashes.SHA256())
    )
    leaf = x509.load_pem_x509_certificate((directory / "tls.pem").read_bytes())
    leaf_key = serialization.load_pem_private_key((directory / "tls-key.pem").read_bytes(), password=None)
    password = secrets.token_urlsafe(32)
    (directory / "gateway.password").write_text(password, encoding="ascii")
    owner = f"Companion-Capacity-{instance_id.hex}".encode("ascii")
    for label, cert, key in (("sign", signing, signer), ("tls", leaf, leaf_key)):
        (directory / f"gateway-{label}.pfx").write_bytes(
            pkcs12.serialize_key_and_certificates(
                owner, key, cert, None, serialization.BestAvailableEncryption(password.encode())
            )
        )
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        public_port = probe.getsockname()[1]
    (directory / "gateway.json").write_text(
        json.dumps(
            {
                "instance": str(instance_id),
                "backendPort": backend_port,
                "backendCertificateSha256": leaf.fingerprint(hashes.SHA256()).hex().upper(),
                "signerThumbprint": signing.fingerprint(hashes.SHA1()).hex().upper(),
                "publicThumbprint": leaf.fingerprint(hashes.SHA1()).hex().upper(),
                "publicPort": public_port,
            }
        ),
        encoding="utf-8",
    )

    def invoke(*args):
        phase = "cleanup" if args else "setup"
        # Detached consoles can discard inherited stderr. Keep the original error
        # in the private fixture even when cleanup reports a second failure.
        with (directory / f"iis-{phase}.log").open("ab") as audit:
            subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "RemoteSigned",
                    "-NonInteractive",
                    "-File",
                    str(IIS_LAUNCHER),
                    "-Directory",
                    str(directory),
                    "-GatewayBin",
                    str(bin_dir),
                    "-IisProfile",
                    profile,
                    *args,
                ],
                stdin=subprocess.DEVNULL,
                stdout=audit,
                stderr=subprocess.STDOUT,
                timeout=120,
                check=True,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )

    try:
        try:
            invoke()
        except subprocess.CalledProcessError as exc:
            if exc.returncode == 75:
                raise _host_deferral("Host admission changed before IIS setup.") from None
            raise
        wait_for_test_certificate(public_port, directory / "tls.pem", leaf.fingerprint(hashes.SHA256()))
        yield public_port
    finally:
        if (directory / "owned-iis.json").exists():
            invoke("-Stop")
