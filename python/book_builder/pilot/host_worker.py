"""Fixed, finite pilot worker entry; setup and Windows process ownership are external."""

import argparse
import asyncio
import json
import re
from pathlib import Path
from uuid import UUID

from .enrollment_files import ordinary, read_text, unique_object
from .report_execution import ReportExecution
from .runtime import RuntimeConfig, serve
from .schema import RuntimeDatabase


def enrolled_database(root: Path) -> RuntimeDatabase:
    """Read the fixed protected runtime database; never bootstrap or migrate."""
    ordinary(root)
    enrollment = root / "backend"
    value = json.loads(read_text(enrollment / "backend.json", 16384), object_pairs_hook=unique_object)
    if (
        not isinstance(value, dict)
        or set(value) != {"schema", "synthetic", "instance_id", "conninfo"}
        or value["schema"] != "policy-host-1"
        or value["synthetic"] is not True
        or not isinstance(value["instance_id"], str)
        or not isinstance(value["conninfo"], str)
        or not 1 <= len(value["conninfo"]) <= 4096
    ):
        raise ValueError("Invalid pilot enrollment")
    instance_id = UUID(value["instance_id"])
    if not instance_id.int or str(instance_id) != value["instance_id"]:
        raise ValueError("Invalid pilot instance")
    return RuntimeDatabase(instance_id, value["conninfo"])


def configuration(root: Path) -> RuntimeConfig:
    """Read protected enrollment; never bootstrap, migrate, discover or repair."""
    database = enrolled_database(root)
    enrollment, runtime = root / "backend", root / "runtime"
    workspace = runtime / "reports"
    for directory in (enrollment, runtime, workspace):
        ordinary(directory)
        if not directory.is_dir():
            raise ValueError("Missing pilot enrollment directory")
    boot = read_text(runtime / "boot.id", 32)
    if not re.fullmatch(r"[0-9a-f]{32}", boot):
        raise ValueError("Invalid pilot boot enrollment")
    for name in ("signer-public.pem", "tls.pem", "tls-key.pem"):
        read_text(enrollment / name, 8192)
    host = root / "report-host/Pcmrp.ReportHost.exe"
    worker = root / "report-worker/PilotReportWorker.exe"
    for executable in (host, worker):
        ordinary(executable)
        if not executable.is_file() or executable.stat().st_nlink != 1:
            raise ValueError("Invalid pilot Report payload")
    return RuntimeConfig(
        database,
        enrollment,
        runtime,
        ReportExecution(host, worker, workspace),
        UUID(hex=boot),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args()
    try:
        asyncio.run(serve(configuration(args.root)))
    except Exception:
        # No connection strings, assertions, paths or Python traces in a service
        # log. The supervisor owns the categorized exit/Job cleanup receipt.
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
