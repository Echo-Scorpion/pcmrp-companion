"""PostgreSQL setup fixtures must never duplicate the operator's local database."""

import hashlib
import json
import os
from pathlib import Path

import pytest

from pilot_tests import postgres_runtime
from pilot_tests.postgres_runtime import copy_backup_tools, copy_runtime


@pytest.fixture
def files(tmp_path, monkeypatch):
    stage = tmp_path / "source"
    install = stage / "pgsql"
    runtime = (
        "bin/pg_ctl.exe",
        "bin/initdb.exe",
        "bin/postgres.exe",
        "bin/pg_dump.exe",
        "bin/pg_restore.exe",
        "bin/libpq.dll",
        "bin/libintl-9.dll",
        "bin/server_only.dll",
        "lib/plpgsql.dll",
        "share/postgres.bki",
        "share/postgresql.conf.sample",
        "share/extension/plpgsql.control",
        "share/timezone/Etc/UTC",
        "share/timezonesets/Default",
        "share/tsearch_data/english.stop",
        "bin/extra.exe",
        "share/extension/other.control",
    )
    for name in (
        *runtime,
        "data/PG_VERSION",
        "data/base/1/table",
        "backups/nightly.dump",
        "pgAdmin 4/preferences",
        "postgresql.conf",
        "bin/postgresql.conf",
        "bin/credentials.txt",
        "bin/nested/postgres.exe",
        "bin/unexpected.dll",
        "lib/unexpected.dll",
        "lib/db.secret",
        "share/postgresql.conf",
        "share/foreign.sql",
        "share/timezone/Etc/credentials.txt",
        "share/timezone/Etc/Unexpected",
    ):
        path = install / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"TZif" if "/Etc/" in name else b"fixture")
    inventory = []
    for name in sorted(runtime):
        data = (install / name).read_bytes()
        inventory.append(
            {"path": "pgsql/" + name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest().upper()}
        )
    canonical = json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
    pin = {
        "version": "fixture",
        "runtimeFiles": len(inventory),
        "runtimeBytes": sum(item["bytes"] for item in inventory),
        "runtimeInventorySha256": hashlib.sha256(canonical).hexdigest().upper(),
    }
    monkeypatch.setattr(postgres_runtime, "POSTGRES", pin)
    (stage / "staging.json").write_text(
        json.dumps({"schema": "postgresql-stage-1", "distribution": pin, "files": inventory})
    )
    return install, tmp_path / "fresh"


def _inventory(directory):
    return {p.relative_to(directory).as_posix() for p in directory.rglob("*") if p.is_file()}


def test_copy_only_tools_and_runtime_support_files(files, monkeypatch):
    install, target = files
    original = os.scandir

    def checked(path):
        # Never inspect the whole installation or visit an unrelated tree.
        if isinstance(path, (str, Path)):
            assert not Path(path).is_relative_to(install)
        return original(path)

    with monkeypatch.context() as scoped:
        scoped.setattr(os, "scandir", checked)
        copy_runtime(install / "bin/pg_ctl.exe", target)
    assert _inventory(target) == {
        "bin/pg_ctl.exe",
        "bin/initdb.exe",
        "bin/postgres.exe",
        "bin/pg_dump.exe",
        "bin/pg_restore.exe",
        "bin/libpq.dll",
        "bin/libintl-9.dll",
        "bin/server_only.dll",
        "lib/plpgsql.dll",
        "share/postgres.bki",
        "share/postgresql.conf.sample",
        "share/extension/plpgsql.control",
        "share/timezone/Etc/UTC",
        "share/timezonesets/Default",
        "share/tsearch_data/english.stop",
    }
    assert not (target / "data").exists()
    assert all((install / path).read_bytes() == (target / path).read_bytes() for path in _inventory(target))


def test_backup_only_needs_dump_restore_and_shared_libraries(files):
    install, target = files
    copy_backup_tools(install / "bin", target)
    assert _inventory(target) == {"pg_dump.exe", "pg_restore.exe", "libpq.dll", "libintl-9.dll"}


def test_regular_installation_is_refused_before_looking_inside(tmp_path, monkeypatch):
    installation = tmp_path / "unreviewed"
    target = tmp_path / "fresh"
    original = Path.lstat

    def checked(path):
        assert not path.is_relative_to(installation)
        return original(path)

    with monkeypatch.context() as scoped:
        scoped.setattr(Path, "lstat", checked)
        with pytest.raises(ValueError, match="stage_postgres"):
            copy_runtime(installation / "bin/pg_ctl.exe", target)
        with pytest.raises(ValueError, match="stage_postgres"):
            copy_backup_tools(installation / "bin", target)
    assert not target.exists()


@pytest.mark.parametrize("directory", ["data", "backups", "lib", "bin", ""])
def test_backup_rejects_destination_anywhere_in_installation(files, directory):
    install, _ = files
    target = install / directory / "fresh"
    with pytest.raises(ValueError, match="overlap"):
        copy_backup_tools(install / "bin", target)
    assert not target.exists()


def test_reject_linked_input_before_copying(files):
    install, target = files
    (install / "other-link").hardlink_to(install / "bin/libpq.dll")
    with pytest.raises(ValueError, match="linked"):
        copy_runtime(install / "bin/pg_ctl.exe", target)
    assert not target.exists()


@pytest.mark.parametrize("fault", ["missing", "schema", "version", "path", "digest", "duplicate", "link", "oversize"])
def test_require_reviewed_inventory_before_reading_any_payload(files, fault, monkeypatch):
    install, target = files
    path = install.parent / "staging.json"
    receipt = json.loads(path.read_text())
    if fault == "missing":
        path.rename(path.with_suffix(".missing"))
    elif fault == "link":
        (install.parent / "linked").hardlink_to(path)
    elif fault == "oversize":
        path.write_text(" " * 1048577)
    elif fault == "duplicate":
        path.write_text('{"schema":"unknown",' + json.dumps(receipt)[1:])
    else:
        if fault == "schema":
            receipt["schema"] = "unknown"
        elif fault == "version":
            receipt["distribution"]["version"] = "unreviewed"
        elif fault == "path":
            receipt["files"][0]["path"] = "pgsql/bin/../../other.dll"
        else:
            receipt["files"][0]["sha256"] = "A" * 64
        path.write_text(json.dumps(receipt))
    original = Path.open

    def checked(member, *args, **kwargs):
        assert not member.is_relative_to(install)
        return original(member, *args, **kwargs)

    with monkeypatch.context() as scoped:
        scoped.setattr(Path, "open", checked)
        with pytest.raises((ValueError, FileNotFoundError)):
            copy_runtime(install / "bin/pg_ctl.exe", target)
    assert not target.exists()


@pytest.mark.parametrize("path", ["bin/libpq.dll", "bin/pg_restore.exe", "share/postgres.bki", "lib/plpgsql.dll"])
def test_changed_pinned_bytes_never_enter_a_fixture(files, path):
    install, target = files
    (install / path).write_bytes(b"changed")
    if path.startswith("bin/"):
        with pytest.raises(ValueError):
            copy_backup_tools(install / "bin", target)
        assert not target.exists()
    with pytest.raises(ValueError):
        copy_runtime(install / "bin/pg_ctl.exe", target)
    assert not target.exists()


def test_same_size_change_after_verification_is_not_copied(files, monkeypatch):
    install, target = files
    selected = install / "bin/libpq.dll"
    original = Path.open

    def opened(path, mode="r", *args, **kwargs):
        if path == selected and mode == "rb" and target.exists():
            before = path.stat()
            with original(path, "wb") as output:
                output.write(b"changed")
            os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        return original(path, mode, *args, **kwargs)

    with monkeypatch.context() as scoped:
        scoped.setattr(Path, "open", opened)
        with pytest.raises(ValueError, match="changed"):
            copy_backup_tools(install / "bin", target)
    assert not (target / "libpq.dll").exists()


def test_missing_runtime_or_existing_destination_is_never_reused(files):
    install, target = files
    with pytest.raises(ValueError):
        copy_runtime(install / "bin/extra.exe", target)
    target.mkdir()
    (target / "untouched").write_text("unchanged")
    with pytest.raises(FileExistsError):
        copy_runtime(install / "bin/pg_ctl.exe", target)
    assert _inventory(target) == {"untouched"}
