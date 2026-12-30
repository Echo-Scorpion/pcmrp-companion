"""Fixed protected service enrollment; no bootstrap, migration or source discovery."""

import argparse
import asyncio
import re
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes

from .host_configuration import read_database_configuration, read_library_configuration
from .host_library import read_library_worker_configuration
from .identity_config import read_identity
from .kanban_reorder_transport import read_supplier_mail
from .private_mail_transport import read_private_mail
from .runtime import RuntimeConfig, serve
from .runtime_documents import read_report_configuration


def configuration(root: Path) -> RuntimeConfig:
    ordinary(root)
    enrollment, runtime = root / "backend", root / "runtime"
    database, port = read_database_configuration(enrollment)
    boot = read_bytes(runtime / "boot.id", 32).decode("ascii")
    if not re.fullmatch(r"[0-9a-f]{32}", boot) or not UUID(hex=boot).int:
        raise ValueError("Invalid service boot")
    for name in ("signer-public.pem", "tls.pem", "tls-key.pem"):
        read_bytes(enrollment / name, 8192)
    library = read_library_configuration(root, database.instance_id)
    return RuntimeConfig(
        database,
        enrollment,
        runtime,
        root / "generations",
        root / "view-host/Pcmrp.InventoryViewHost.exe",
        root / "view-worker/InventoryViewWorker.exe",
        runtime / "views",
        UUID(hex=boot),
        port,
        library,
        read_library_worker_configuration(root, library),
        read_report_configuration(root, database.instance_id),
        company_mail=read_private_mail(enrollment, database.instance_id),
        supplier_relay=read_supplier_mail(enrollment, database.instance_id),
        company_identity=read_identity(enrollment, database.instance_id),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args()
    try:
        asyncio.run(serve(configuration(args.root)))
    except Exception:
        # Supervisor owns categorized process/Job evidence. Never log keys,
        # connection strings, retained paths or arbitrary exception messages.
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
