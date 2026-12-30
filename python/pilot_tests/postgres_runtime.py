"""Stage the reviewed PostgreSQL runtime without walking an installation."""

import hashlib
import json
import re
from pathlib import Path, PurePosixPath

from book_builder.pilot.enrollment_files import read_text, unique_object
from pilot_tests.fixture_files import check_destination, copy_files, file_info

# stage_postgres.py binds the sorted inventory to this repository pin. Only
# verified names from that inventory may identify inputs, even in bin and lib.
_PIN = Path(__file__).resolve().parents[2] / "scripts/probes/policy-service/postgresql.json"
POSTGRES = json.loads(_PIN.read_text(encoding="utf-8"))
_BACKUP = {
    "pg_dump.exe",
    "pg_restore.exe",
    "libpq.dll",
    "libcrypto-3-x64.dll",
    "libssl-3-x64.dll",
    "libiconv-2.dll",
    "libintl-9.dll",
    "liblz4.dll",
    "libzstd.dll",
    "zlib1.dll",
}
_SERVER = {"pg_ctl.exe", "initdb.exe", "postgres.exe", "pg_dump.exe", "pg_restore.exe"}
_SHARE = {
    "errcodes.txt",
    "information_schema.sql",
    "pg_hba.conf.sample",
    "pg_ident.conf.sample",
    "postgres.bki",
    "postgresql.conf.sample",
    "snowball_create.sql",
    "sql_features.txt",
    "system_constraints.sql",
    "system_functions.sql",
    "system_views.sql",
}


def _inventory(installation: Path) -> list[dict]:
    receipt = installation.parent / "staging.json"
    file_info(receipt)
    value = json.loads(read_text(receipt, 1_048_576), object_pairs_hook=unique_object)
    if (
        not isinstance(value, dict)
        or set(value) != {"schema", "distribution", "files"}
        or value["schema"] != "postgresql-stage-1"
        or value["distribution"] != POSTGRES
        or not isinstance(value["files"], list)
        or len(value["files"]) != POSTGRES["runtimeFiles"]
    ):
        raise ValueError("PostgreSQL stage differs from the pinned distribution")
    files = value["files"]
    canonical = json.dumps(files, sort_keys=True, separators=(",", ":")).encode("utf-8")
    if hashlib.sha256(canonical).hexdigest().upper() != POSTGRES["runtimeInventorySha256"]:
        raise ValueError("PostgreSQL inventory differs from the reviewed package")
    return files


def _server_member(path: PurePosixPath) -> bool:
    parent = path.parent.as_posix()
    if parent in {"bin", "lib"} and path.suffix.lower() == ".dll":
        return True
    if parent == "bin":
        return path.name in _SERVER
    if parent == "share":
        return path.name in _SHARE
    return path.is_relative_to("share/timezone") or bool(
        re.fullmatch(
            r"share/(?:extension/plpgsql(?:\.control|--[0-9.]+\.sql)|tsearch_data/[a-z]+\.stop|"
            r"timezonesets/(?:Default|Australia|India|[A-Za-z]+\.txt))",
            path.as_posix(),
        )
    )


def _stage(binaries: Path, target: Path, *, backup: bool) -> None:
    installation = binaries.parent
    if binaries.name.lower() != "bin" or installation.name != "pgsql":
        raise ValueError("Use the repository's stage_postgres.py output (pgsql/bin)")
    check_destination(installation, target)
    inputs, hashes = {}, {}
    for item in _inventory(installation):
        relative = PurePosixPath(item["path"]).relative_to("pgsql")
        if backup:
            if relative.parent.as_posix() != "bin" or relative.name.lower() not in _BACKUP:
                continue
        elif not _server_member(relative):
            continue
        path = installation / relative
        info = file_info(path)
        if info.st_size != item["bytes"]:
            raise ValueError("Staged PostgreSQL file size changed")
        with path.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest().upper() != item["sha256"]:
                raise ValueError("Staged PostgreSQL file hash changed")
        inputs[path] = info
        hashes[path] = item["sha256"]
    copy_files(binaries if backup else installation, target, inputs, hashes=hashes)


def copy_runtime(pg_ctl: Path, target: Path) -> None:
    """Copy only reviewed runtime files, never the installation itself."""
    if pg_ctl.name.lower() != "pg_ctl.exe":
        raise ValueError("Use the selected Windows PostgreSQL tools")
    _stage(pg_ctl.parent, target, backup=False)


def copy_backup_tools(binaries: Path, target: Path) -> None:
    """Use only the pinned dump/restore tools and their adjacent dependencies."""
    _stage(binaries, target, backup=True)
