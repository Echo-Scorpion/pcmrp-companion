"""Single-process private proof runtime shared by fixture and service entry points."""

from __future__ import annotations

import asyncio
import json
import os
from dataclasses import dataclass
from pathlib import Path

import jwt
from admission import Verifier
from backend import ProofBackend
from cryptography.hazmat.primitives import serialization

from book_builder.bridge_runtime import BootPublication, loopback_https


@dataclass(frozen=True)
class RuntimeConfig:
    enrollment: Path
    runtime: Path
    allowed_sid: str
    port: int
    lease_seconds: int


async def serve(config: RuntimeConfig):
    """Only loopback TLS and fixed enrolled files; no application operations."""
    if config.port not in (0, 18444) or config.lease_seconds not in (60, 1800):
        raise ValueError("invalid synthetic runtime limits")
    # Enter before starting any worker; exit invalidates readiness even on error.
    with BootPublication(config.runtime) as publication:
        public_key = serialization.load_pem_public_key((config.enrollment / "signer-public.pem").read_bytes())
        verifier = Verifier(public_key)
        async with loopback_https(
            lambda authority: ProofBackend(verifier, authority, config.allowed_sid), config.enrollment, config.port
        ) as listener:
            try:
                publication.publish(
                    audience=verifier.audience,
                    ready=json.dumps(
                        {
                            "synthetic": True,
                            "process_id": os.getpid(),
                            "endpoint": listener.endpoint,
                            "certificate_sha256": listener.certificate_sha256,
                            "audience": verifier.audience,
                            "jwt_version": jwt.__version__,
                        }
                    ),
                )
                # Lease expires without renewal; an administrator must explicitly
                # prepare/start another boot. No HTTP route controls lifetime.
                until = asyncio.get_running_loop().time() + config.lease_seconds
                while not (config.runtime / "stop.request").exists() and asyncio.get_running_loop().time() < until:
                    listener.check_running()
                    await asyncio.sleep(0.05)
            finally:
                # Invalidate this boot's audience before listener shutdown.
                publication.invalidate()
