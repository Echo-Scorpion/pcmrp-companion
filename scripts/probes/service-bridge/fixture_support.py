"""Local synthetic keys and an owned loopback TLS fixture. No trust-store edits."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import json
import socket
import subprocess
import threading
import time
from pathlib import Path

import uvicorn
from admission import Request, Verifier
from backend import ProofBackend
from cryptography.hazmat.primitives import serialization
from tls_identity import write_tls_identity

SID = "S-1-5-21-1-2-3-1001"
SIGNER = Path(__file__).resolve().parent / "bin/Release/net481/Pcmrp.BridgeSignerFixture.exe"


def write_signing_key(key, destination: Path):
    numbers = key.private_numbers()

    def integer(value, width):
        return base64.b64encode(value.to_bytes(width, "big")).decode()

    fields = {
        "Modulus": integer(numbers.public_numbers.n, 256),
        "Exponent": integer(numbers.public_numbers.e, 3),
        "P": integer(numbers.p, 128),
        "Q": integer(numbers.q, 128),
        "DP": integer(numbers.dmp1, 128),
        "DQ": integer(numbers.dmq1, 128),
        "InverseQ": integer(numbers.iqmp, 128),
        "D": integer(numbers.d, 256),
    }
    destination.write_text(
        "<RSAKeyValue>" + "".join(f"<{name}>{value}</{name}>" for name, value in fields.items()) + "</RSAKeyValue>",
        encoding="ascii",
    )


def write_request(destination: Path, request: Request, audience: str, **transport):
    destination.write_text(
        json.dumps(
            {
                "audience": audience,
                "sid": SID,
                "method": request.method,
                "path": request.path,
                "body": base64.b64encode(request.body).decode(),
                "content_type": request.content_type,
                "probe": request.probe,
                **transport,
            }
        ),
        encoding="utf-8",
    )


def native_process(key_file: Path, request_file: Path):
    if not SIGNER.is_file():
        raise RuntimeError("Build the Framework fixture before native checks")
    return subprocess.Popen(
        [str(SIGNER), str(key_file), str(request_file)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )


@contextlib.contextmanager
def tls_backend(root: Path, signing_key, *, hostname="127.0.0.1", expired=False, server_usage=True, app_factory=None):
    certificate = write_tls_identity(root, hostname=hostname, expired=expired, server_usage=server_usage)
    certificate_file, key_file = root / "tls.pem", root / "tls-key.pem"
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    verifier = Verifier(signing_key.public_key())
    app = ProofBackend(verifier, f"127.0.0.1:{port}", SID) if app_factory is None else app_factory(verifier, port)
    observations = []

    async def observed_app(scope, receive, send):
        if scope["type"] != "http":
            return await app(scope, receive, send)
        observation = {"header_names": [name.decode("ascii") for name, _ in scope["headers"]]}
        observations.append(observation)

        async def observed_send(message):
            if message["type"] == "http.response.start":
                observation["status"] = message["status"]
            await send(message)

        return await app(scope, receive, observed_send)

    config = uvicorn.Config(
        observed_app,
        host="127.0.0.1",
        port=port,
        loop="asyncio",
        http="h11",
        ws="none",
        proxy_headers=False,
        forwarded_allow_ips="",
        access_log=False,
        log_level="critical",
        ssl_keyfile=str(key_file),
        ssl_certfile=str(certificate_file),
        timeout_graceful_shutdown=2,
        limit_concurrency=12,
    )
    server = uvicorn.Server(config)
    failures = []

    def serve():
        try:
            server.run(sockets=[listener])
        except BaseException as exc:
            failures.append(type(exc).__name__)

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 5
        while not server.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.01)
        if not server.started:
            raise RuntimeError(f"Synthetic TLS fixture failed to start: {failures}")
        yield {
            "endpoint": f"https://127.0.0.1:{port}/",
            "certificate_sha256": hashlib.sha256(certificate.public_bytes(serialization.Encoding.DER))
            .hexdigest()
            .upper(),
            "audience": verifier.audience,
            "port": port,
            "certificate_file": certificate_file,
            "app": app,
            "observations": observations,
        }
    finally:
        server.should_exit = True
        thread.join(timeout=4)
        listener.close()
        if thread.is_alive() or failures:
            raise RuntimeError(f"Synthetic TLS fixture cleanup failed: {failures}")
