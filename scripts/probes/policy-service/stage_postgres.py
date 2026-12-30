"""Stage the exact reviewed PostgreSQL ZIP without installing or starting it."""

import argparse
import hashlib
import json
import re
import shutil
import stat
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

PIN = json.loads(Path(__file__).with_name("postgresql.json").read_text(encoding="utf-8"))
LICENSES = {"pgsql/server_license.txt", "pgsql/commandlinetools_3rd_party_licenses.txt"}
REQUIRED = LICENSES | {f"pgsql/bin/{name}.exe" for name in ("postgres", "pg_ctl", "initdb", "pg_dump", "pg_restore")}


def _ordinary(path):
    for item in (path, *path.parents):
        if item.is_symlink() or item.is_junction():
            raise ValueError("Staging cannot traverse links or junctions")


def _members(archive):
    chosen, seen = [], set()
    for entry in archive.infolist():
        name = entry.filename
        if not name.startswith(("pgsql/bin/", "pgsql/lib/", "pgsql/share/")) and name not in LICENSES:
            continue
        pieces = name.rstrip("/").split("/")
        if (
            any(
                not part
                or part in (".", "..")
                or part.endswith((".", " "))
                or re.search(r'[<>:"\\|?*\x00-\x1f]', part)
                or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", part)
                for part in pieces
            )
            or name.casefold().rstrip("/") in seen
            or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR)
        ):
            raise ValueError("Unexpected PostgreSQL archive member")
        seen.add(name.casefold().rstrip("/"))
        chosen.append(entry)
    files = [entry for entry in chosen if not entry.is_dir()]
    if (
        len(chosen) > 4096
        or not REQUIRED <= {entry.filename for entry in files}
        or len(files) != PIN["runtimeFiles"]
        or sum(entry.file_size for entry in files) != PIN["runtimeBytes"]
        or PIN["runtimeBytes"] > 268435456
    ):
        raise ValueError("PostgreSQL runtime inventory differs from the reviewed package")
    return chosen


def stage(archive_path: Path, output: Path):
    archive_path, output = archive_path.absolute(), output.absolute()
    _ordinary(archive_path)
    _ordinary(output)
    if output.exists() or not output.parent.is_dir():
        raise ValueError("Choose a new staging directory under an existing parent")
    if not archive_path.is_file() or archive_path.stat().st_nlink != 1:
        raise ValueError("PostgreSQL archive must be an ordinary file")
    with archive_path.open("rb") as source:
        if source.seek(0, 2) != PIN["archiveBytes"]:
            raise ValueError("PostgreSQL archive size differs from the reviewed package")
        source.seek(0)
        if hashlib.file_digest(source, "sha256").hexdigest().upper() != PIN["archiveSha256"]:
            raise ValueError("PostgreSQL archive hash differs from the reviewed package")
        source.seek(0)
        with ZipFile(source) as archive:
            members = _members(archive)  # Validate before creating any output.
            files = []
            for entry in members:
                if not entry.is_dir():
                    with archive.open(entry) as value:
                        digest = hashlib.file_digest(value, "sha256").hexdigest().upper()
                    files.append({"path": entry.filename, "bytes": entry.file_size, "sha256": digest})
            files.sort(key=lambda item: item["path"])
            canonical = json.dumps(files, sort_keys=True, separators=(",", ":")).encode("utf-8")
            if hashlib.sha256(canonical).hexdigest().upper() != PIN["runtimeInventorySha256"]:
                raise ValueError("PostgreSQL file inventory differs from the reviewed package")
            expected = {item["path"]: item for item in files}
            output.mkdir()
            for entry in members:
                target = output.joinpath(*PurePosixPath(entry.filename).parts)
                if entry.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as value, target.open("xb") as destination:
                    shutil.copyfileobj(value, destination)
                with target.open("rb") as value:
                    digest = hashlib.file_digest(value, "sha256").hexdigest().upper()
                item = expected[entry.filename]
                if target.stat().st_size != item["bytes"] or digest != item["sha256"]:
                    raise ValueError("PostgreSQL archive changed during staging")
    receipt = {"schema": "postgresql-stage-1", "distribution": PIN, "files": sorted(files, key=lambda f: f["path"])}
    with (output / "staging.json").open("x", encoding="utf-8") as destination:
        json.dump(receipt, destination, indent=2)
        destination.write("\n")
    return {"version": PIN["version"], "archiveSha256": PIN["archiveSha256"], "files": len(files)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(stage(args.archive, args.output), indent=2))
