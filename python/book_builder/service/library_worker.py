"""One protected library acquisition attempt, launched by its native Job owner.

This entry point never publishes a candidate or alters credential enrollment.
The host must protect its files and prove the entire Job stopped before adoption.
"""

import argparse
import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path

from book_builder.pilot.enrollment_files import ordinary, read_bytes, write_new

from .library_catalog import LibraryCatalog
from .library_certificate import MachineCertificateSigner
from .library_diagnostics import failure_diagnostic
from .library_generation import prepare_library_generation
from .library_graph import GraphLibraryReader
from .library_inventory import LibraryError
from .library_request import read_library_request
from .library_token import EntraCertificateToken


def _write(path, value):
    write_new(path, json.dumps(value, sort_keys=True, separators=(",", ":")).encode())


def configuration(root: Path, expected_sha256: str):
    """Bind an operator-owned attempt to its exact immutable configuration."""
    ordinary(root)
    if not root.is_dir() or re.fullmatch(r"[a-f0-9]{64}", expected_sha256) is None:
        raise LibraryError("Invalid library worker configuration identity")
    raw = read_bytes(root / "request.json", 8192)
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise LibraryError("Library worker configuration changed")
    value, resource = read_library_request(raw)
    if value["attempt_id"] != root.name:
        raise LibraryError("Library worker attempt differs from its directory")
    signer = MachineCertificateSigner(value["certificate_thumbprint"], value["certificate_sha256"])
    token = EntraCertificateToken(
        value["tenant_id"], value["application_id"], signer, deadline_seconds=value["deadline_seconds"]
    )
    reader = GraphLibraryReader(resource, value["download_host"], token, deadline_seconds=value["deadline_seconds"])
    return value, resource, reader


def run(root: Path, expected_sha256: str) -> int:
    started, stage, identity = False, "configuration", None
    reader = None
    try:
        value, resource, reader = configuration(root, expected_sha256)
        identity = {
            "attempt_id": value["attempt_id"],
            "instance_id": value["instance_id"],
            "configuration_sha256": expected_sha256,
        }
        # A killed/failed worker cannot silently retry this attempt. The native
        # owner independently refuses an existing launch journal as well.
        _write(root / "started.json", {"schema": "companion-library-started-1", **identity})
        started = True
        stage = "inventory"
        capture = reader.capture()
        stage = "content"
        generation = prepare_library_generation(root / "generation", capture, resource, reader.download)
        stage = "catalog"
        LibraryCatalog(generation)
        metadata = generation.metadata()
        stage = "completion"
        _write(
            root / "completed.json",
            {
                "schema": "companion-library-completed-1",
                **identity,
                "resource_id": resource.resource_id,
                "generation_id": generation.generation_id,
                "pdf_count": len(metadata["files"]),
                "pdf_bytes": sum(item["bytes"] for item in metadata["files"]),
                "completed_at": datetime.now(UTC).isoformat(),
                "published": False,
            },
        )
        return 0
    except Exception as error:
        if started:
            try:
                _write(
                    root / "failed.json",
                    {
                        "schema": "companion-library-failed-1",
                        **identity,
                        "stage": stage,
                        "diagnostic": failure_diagnostic(error),
                    },
                )
            except Exception:
                pass  # Native exit/Job receipt still records incomplete work.
        return 1
    finally:
        if reader is not None:
            reader.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--configuration-sha256", required=True)
    args = parser.parse_args()
    return run(args.root, args.configuration_sha256)


if __name__ == "__main__":
    raise SystemExit(main())
