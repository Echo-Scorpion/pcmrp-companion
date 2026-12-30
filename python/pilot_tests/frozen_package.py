"""Stage dedicated onedir builds and their Library host for disposable Windows fixtures."""

import os
import re
import stat
from pathlib import Path

from pilot_tests.fixture_files import check_destination, copy_files, file_info, ordinary

_ROLES = {
    "PilotBackendEnrollment.exe": "enrollment",
    "CompanionEnrollment.exe": "enrollment",
    "PilotReportWorker.exe": "report-worker",
    "InventoryViewWorker.exe": "view-worker",
    "LibraryWorker.exe": "library-worker",
}
_REQUIRED = ("base_library.zip", "python313.dll", "VCRUNTIME140.dll")

# Package data in the pilot and Companion specs and their locked dependencies.
# No other sibling of the selected executable is a runtime directory.
_PACKAGES = frozenset(
    "book_builder charset_normalizer clr_loader cryptography docx lxml orjson PIL psycopg psycopg_binary "
    "psycopg_binary.libs pydantic_core pythonnet pywin32_system32 reportlab setuptools tzdata "
    "win32 win32com win32comext".split()
)
_METADATA = re.compile(r"[\w.]+-[\d.]+\.dist-info")
# These wheel-specific files are in the locked onedir build. Do not admit
# arbitrary JSON or similarly named files from a different package.
_LOCKED_METADATA = {
    "psycopg_binary-3.3.6.dist-info/DELVEWHEEL",
    "cryptography-50.0.2.dist-info/sboms/cryptography-rust.cyclonedx.json",
    "cryptography-50.0.2.dist-info/sboms/sbom.json",
}
_PILOT_DATA = (
    "book_builder/pilot/fixtures/source-v1.json",
    "book_builder/pilot/migrations/001_policy.sql",
    "book_builder/pilot/migrations/002_inventory_areas.sql",
)
_APPLICATION_DATA = {
    *_PILOT_DATA,
    "book_builder/service/migrations/001_source.sql",
    "book_builder/service/migrations/002_policy.sql",
    "book_builder/service/migrations/003_assertions.sql",
    "book_builder/service/migrations/004_enrollment.sql",
    "book_builder/service/migrations/005_report_preparations.sql",
}


def check_pilot_assets(entry: Path) -> None:
    """Fail before launching a frozen pilot built with absent or stale data files."""
    if entry.name not in {"PilotServiceWorker.exe", "PilotBackendEnrollment.exe"}:
        raise ValueError("Expected a pilot worker or enrollment executable")
    file_info(entry)
    source = Path(__file__).resolve().parents[1]
    for relative in _PILOT_DATA:
        member = entry.parent / "_internal" / relative
        expected = (source / relative).read_bytes()
        try:
            size = file_info(member).st_size
        except FileNotFoundError as exc:
            raise ValueError(f"Missing frozen pilot asset: {relative}") from exc
        if size != len(expected) or member.read_bytes() != expected:
            raise ValueError(f"Rebuild the frozen pilot with the current {relative}")


def _dependency(relative: Path) -> bool:
    if len(relative.parts) == 1:
        return relative.name == "base_library.zip" or relative.suffix.lower() in {".dll", ".pyd"}
    package = relative.parts[0]
    name = relative.as_posix()
    if _METADATA.fullmatch(package):
        if name in _LOCKED_METADATA:
            return True
        if len(relative.parts) == 2 or relative.parts[1] == "licenses":
            if re.fullmatch(r"(?:LICENSE|COPYING)(?:[._-](?:APACHE|BSD|MIT|txt|md|rst))?", relative.name, re.I):
                return True
        return len(relative.parts) == 2 and relative.name in {
            "METADATA",
            "RECORD",
            "WHEEL",
            "INSTALLER",
            "REQUESTED",
            "entry_points.txt",
            "top_level.txt",
        }
    if package == "book_builder":
        return name in _APPLICATION_DATA
    if package == "tzdata":
        return name == "tzdata/zones" or bool(
            re.fullmatch(r"tzdata/zoneinfo/(?:[\w+-]+/)*(?:[\w+-]+|[\w]+\.tab|tzdata\.zi)", name)
        )
    if relative.suffix.lower() in {".dll", ".pyd"}:
        return True
    return name in {
        "setuptools/_vendor/jaraco/text/Lorem ipsum.txt",
        "pythonnet/runtime/Python.Runtime.deps.json",
        "pythonnet/runtime/Python.Runtime.xml",
        "pythonnet/runtime/Python.Runtime.pdb",
    } or bool(
        re.fullmatch(
            r"psycopg_binary\.libs/\.load-order-[\w.-]+|docx/templates/[\w.-]+\.(docx|xml)|"
            r"reportlab/fonts/[\w.-]+\.(ttf|pfb|afm|txt)|lxml/isoschematron/resources/[\w./-]+\.(rng|xsl)",
            name,
        )
    )


def copy_frozen_package(executable: str | Path, target: Path, *, expected: str) -> None:
    """Admit the requested entry and its private runtime before creating any output."""
    entry = Path(executable)
    root = entry.parent
    role = _ROLES.get(expected)
    if not role or entry.name != expected or root.name not in (role, entry.stem) or target.name != role:
        raise ValueError("Expected a dedicated frozen package for this fixture")
    check_destination(root, target)
    inputs = {entry: file_info(entry)}
    internal = root / "_internal"
    ordinary(internal)
    if not internal.is_dir():
        raise ValueError("Missing private frozen runtime")
    with os.scandir(root) as siblings:
        if any(item.name not in {expected, "_internal"} for item in siblings):
            raise ValueError("Unexpected file beside frozen executable")

    pending = [internal]
    count, size = 1, inputs[entry].st_size
    while pending:
        directory = pending.pop()
        ordinary(directory)
        with os.scandir(directory) as children:
            for child in children:
                path = directory / child.name
                relative = path.relative_to(internal)
                count += 1
                if count > 10_000 or len(relative.parts) > 32:
                    raise ValueError("Oversized frozen package inventory")
                ordinary(path)
                if stat.S_ISDIR(path.lstat().st_mode):
                    if path.name.casefold() in {"backup", "backups", "data", "database", "pgdata", "credentials"}:
                        raise ValueError("Unexpected data directory in frozen package")
                    if relative.parts[0] not in _PACKAGES and not _METADATA.fullmatch(relative.parts[0]):
                        raise ValueError("Unexpected frozen dependency directory")
                    pending.append(path)
                else:
                    if not _dependency(relative):
                        raise ValueError("Unexpected frozen dependency")
                    inputs[path] = file_info(path)
                    size += inputs[path].st_size
    if size > 512 * 1024 * 1024 or not inputs[entry].st_size:
        raise ValueError("Invalid frozen package size")
    for name in _REQUIRED:
        member = internal / name
        if member not in inputs or not inputs[member].st_size:
            raise ValueError("Incomplete frozen runtime")
    if expected == "PilotBackendEnrollment.exe":
        check_pilot_assets(entry)
    copy_files(root, target, inputs)


def copy_library_host(executable: str, target: Path) -> None:
    """The adjacent native host is selected separately from the frozen Library worker."""
    host = Path(executable)
    if host.name != "Pcmrp.LibraryWorkerHost.exe" or target.name != "library-host":
        raise ValueError("Expected the fixed Library host")
    check_destination(host.parent, target)
    inputs = {path: file_info(path) for path in (host, host.with_suffix(".exe.config"))}
    if not all(info.st_size for info in inputs.values()):
        raise ValueError("Incomplete Library host")
    copy_files(host.parent, target, inputs)
