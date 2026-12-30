"""Fixed synthetic service worker; the separate ServiceBase host owns its process."""

from __future__ import annotations

import argparse
import asyncio
import json
import re
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from runtime import RuntimeConfig, serve
from tls_identity import write_tls_identity


def initialize(root: Path, allowed_sid: str):
    """Called only by reviewed setup in its new, protected enrollment directory."""
    enrollment = root / "backend"
    if not enrollment.is_dir() or list(enrollment.iterdir()):
        raise ValueError("backend enrollment must be new and empty")
    if not re.fullmatch(r"S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}", allowed_sid or ""):
        raise ValueError("invalid host person enrollment")
    certificate = x509.load_der_x509_certificate((root / "signing-public.cer").read_bytes())
    (enrollment / "signer-public.pem").write_bytes(
        certificate.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
    )
    write_tls_identity(enrollment)
    (enrollment / "backend.json").write_text(
        json.dumps({"schema": "bridge-host-1", "synthetic": True, "allowed_sid": allowed_sid}), encoding="utf-8"
    )
    configuration(root)


def configuration(root: Path) -> RuntimeConfig:
    enrollment = root / "backend"
    runtime = root / "runtime"
    path = enrollment / "backend.json"
    if not runtime.is_dir() or path.stat().st_size > 1024:
        raise ValueError("invalid host enrollment")
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if (
        set(value) != {"schema", "synthetic", "allowed_sid"}
        or value["schema"] != "bridge-host-1"
        or value["synthetic"] is not True
    ):
        raise ValueError("invalid host enrollment")
    sid = value["allowed_sid"]
    if not isinstance(sid, str) or not re.fullmatch(r"S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}", sid):
        raise ValueError("invalid host person enrollment")
    return RuntimeConfig(enrollment, runtime, sid, 18444, 1800)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--initialize", action="store_true")
    parser.add_argument("--allowed-sid")
    args = parser.parse_args()
    try:
        root = args.root.resolve(strict=True)
        if args.initialize:
            initialize(root, args.allowed_sid)
        elif args.allowed_sid is not None:
            raise ValueError("person enrollment is not a runtime argument")
        else:
            asyncio.run(serve(configuration(root)))
    except Exception:
        # Service mode has no console/log sink; the supervisor records a bounded
        # exit category and never copies a Python traceback or assertion to logs.
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
