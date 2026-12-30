"""Owned loopback HTTPS lifetime shared by the finite proof and pilot service."""

import asyncio
import hashlib
import socket
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path

import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import serialization


@dataclass(frozen=True)
class PrivateListener:
    endpoint: str
    certificate_sha256: str
    _task: asyncio.Task = field(repr=False)

    def check_running(self):
        if self._task.done():
            if not self._task.cancelled():
                self._task.result()
            raise RuntimeError("Private listener stopped before its owner")


class BootPublication:
    """Publish only this boot's two fixed metadata files, then invalidate them."""

    def __init__(self, runtime: Path):
        self._runtime = runtime
        self._published = []
        self._used = False

    def __enter__(self):
        for name in ("ready.json", "audience.txt", "ready.json.next", "audience.txt.next", "stop.request"):
            if (self._runtime / name).exists():
                raise ValueError("Runtime must be prepared before a new boot")
        return self

    def publish(self, *, audience: str, ready: str):
        if self._used or not 1 <= len(audience) <= 128 or not 1 <= len(ready) <= 4096:
            raise ValueError("Invalid boot publication")
        self._used = True
        for name, value in (("audience.txt", audience), ("ready.json", ready)):
            path = self._runtime / name
            temporary = path.with_name(name + ".next")
            with temporary.open("x", encoding="utf-8") as output:
                self._published.append(temporary)
                output.write(value)
            # Windows rename refuses replacement. Readers see a complete file.
            temporary.rename(path)
            self._published.remove(temporary)
            self._published.append(path)

    def invalidate(self):
        failure = None
        for path in tuple(self._published):
            try:
                path.unlink(missing_ok=True)
                self._published.remove(path)
            except OSError as error:
                failure = error
        if failure is not None:
            raise RuntimeError("Private publication cleanup failed") from None

    def __exit__(self, *_):
        self.invalidate()


@asynccontextmanager
async def loopback_https(application_factory, enrollment: Path, port: int, *, companion=False):
    """Own one exclusive socket/task; callers own application and publication.

    The factory receives only the actual loopback authority. No proxy, ambient
    URL, redirect, trust-store or authentication discovery participates here.
    """
    if type(port) is not int or not 0 <= port <= 65535:
        raise ValueError("Invalid private listener port")
    certificate = x509.load_pem_x509_certificate((enrollment / "tls.pem").read_bytes())
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", port))
        port = listener.getsockname()[1]
        server = uvicorn.Server(
            uvicorn.Config(
                application_factory(f"127.0.0.1:{port}"),
                host="127.0.0.1",
                port=port,
                loop="asyncio",
                http="h11",
                ws="none",
                proxy_headers=False,
                forwarded_allow_ips="",
                access_log=False,
                log_level="critical",
                ssl_keyfile=str(enrollment / "tls-key.pem"),
                ssl_certfile=str(enrollment / "tls.pem"),
                timeout_graceful_shutdown=2,
                # Uvicorn counts live sockets (including idle keep-alives) as
                # well as tasks. Leave headroom for Companion's bounded 30
                # short requests, two sign-ins, two streams and two originals.
                limit_concurrency=40 if companion else 12,
            )
        )
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(8):
                while not server.started:
                    if task.done():
                        await task
                        raise RuntimeError("Private listener stopped before readiness")
                    await asyncio.sleep(0.01)
            active = PrivateListener(
                f"https://127.0.0.1:{port}/",
                hashlib.sha256(certificate.public_bytes(serialization.Encoding.DER)).hexdigest().upper(),
                task,
            )
            yield active
            active.check_running()
        finally:
            server.should_exit = True
            try:
                await asyncio.wait_for(task, timeout=4)
            except TimeoutError:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise RuntimeError("Private listener shutdown deadline") from None
