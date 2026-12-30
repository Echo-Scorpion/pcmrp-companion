"""Synthetic onedir packages only. No frozen entry is launched."""

import os
import stat
from pathlib import Path
from types import SimpleNamespace

import pytest

from pilot_tests.frozen_package import check_pilot_assets, copy_frozen_package, copy_library_host

_ENTRY = "CompanionEnrollment.exe"


def _pilot_data(entry):
    source = Path(__file__).resolve().parents[1] / "book_builder/pilot"
    destination = entry.parent / "_internal/book_builder/pilot"
    for relative in ("fixtures/source-v1.json", "migrations/001_policy.sql", "migrations/002_inventory_areas.sql"):
        path = destination / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes((source / relative).read_bytes())
    return destination


def _package(tmp_path, name=_ENTRY, folder=None):
    root = tmp_path / "build" / (folder or Path(name).stem)
    for relative in (
        name,
        "_internal/python313.dll",
        "_internal/base_library.zip",
        "_internal/VCRUNTIME140.dll",
        "_internal/_ssl.pyd",
        "_internal/cryptography/hazmat/bindings/_rust.pyd",
        "_internal/cryptography-50.0.2.dist-info/METADATA",
        "_internal/cryptography-50.0.2.dist-info/licenses/LICENSE.APACHE",
        "_internal/tzdata/zoneinfo/Etc/GMT+1",
        "_internal/setuptools/_vendor/jaraco/text/Lorem ipsum.txt",
    ):
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"inert fixture")
    return root / name


@pytest.mark.parametrize(
    ("name", "role"),
    [
        (_ENTRY, "enrollment"),
        ("PilotBackendEnrollment.exe", "enrollment"),
        ("PilotReportWorker.exe", "report-worker"),
        ("InventoryViewWorker.exe", "view-worker"),
        ("LibraryWorker.exe", "library-worker"),
    ],
)
def test_copy_only_the_selected_onedir_package(tmp_path, name, role):
    entry = _package(tmp_path, name)
    if name == _ENTRY:
        sql = entry.parent / "_internal/book_builder/service/migrations/001_source.sql"
        sql.parent.mkdir(parents=True)
        sql.write_bytes(b"inert SQL")
    if name == "PilotBackendEnrollment.exe":
        _pilot_data(entry)
        for relative in (
            "psycopg_binary-3.3.6.dist-info/DELVEWHEEL",
            "cryptography-50.0.2.dist-info/sboms/cryptography-rust.cyclonedx.json",
            "cryptography-50.0.2.dist-info/sboms/sbom.json",
        ):
            metadata = entry.parent / "_internal" / relative
            metadata.parent.mkdir(parents=True, exist_ok=True)
            metadata.write_bytes(b"inert metadata")
    (entry.parent.parent / "unrelated").write_bytes(b"outside package")
    target = tmp_path / "fixture" / role
    copy_frozen_package(str(entry), target, expected=name)

    def files(root):
        return {path.relative_to(root): path.read_bytes() for path in root.rglob("*") if path.is_file()}

    assert files(target) == files(entry.parent)
    assert not (target.parent / "unrelated").exists()


@pytest.mark.parametrize("fault", ["missing", "same-size-edit", "empty"])
@pytest.mark.parametrize(
    "asset", ["fixtures/source-v1.json", "migrations/001_policy.sql", "migrations/002_inventory_areas.sql"]
)
def test_pilot_checks_packaged_data_before_launch_or_copy(tmp_path, asset, fault):
    for name in ("PilotServiceWorker.exe", "PilotBackendEnrollment.exe"):
        entry = _package(tmp_path, name)
        member = _pilot_data(entry) / asset
        check_pilot_assets(entry)
        if fault == "missing":
            member.rename(tmp_path / name)
        elif fault == "same-size-edit":
            original = member.read_bytes()
            member.write_bytes(bytes([original[0] ^ 1]) + original[1:])
        else:
            member.write_bytes(b"")
        with pytest.raises(ValueError, match=member.name):
            if name == "PilotServiceWorker.exe":
                check_pilot_assets(entry)
            else:
                copy_frozen_package(entry, tmp_path / "enrollment", expected=name)
        assert not (tmp_path / "enrollment").exists()


@pytest.mark.parametrize("fault", ["parent", "entry", "role", "relative", "traversal"])
def test_unexpected_location_fails_before_directory_enumeration(tmp_path, monkeypatch, fault):
    entry = _package(tmp_path, folder="unrelated" if fault == "parent" else None)
    target = tmp_path / ("view-worker" if fault == "role" else "enrollment")
    if fault == "entry":
        entry = entry.rename(entry.with_name("Other.exe"))
    elif fault == "relative":
        entry = entry.relative_to(tmp_path)
    elif fault == "traversal":
        entry = entry.parent / ".." / entry.parent.name / entry.name

    def forbidden(*_args, **_kwargs):
        pytest.fail("Unexpected directory enumeration")

    with monkeypatch.context() as scoped:
        scoped.setattr(os, "scandir", forbidden)
        with pytest.raises(ValueError):
            copy_frozen_package(entry, target, expected=_ENTRY)
    assert not target.exists()


@pytest.mark.parametrize(
    "extra",
    [
        "data/base/1/table",
        "credentials.txt",
        "second.exe",
        "_internal/other.exe",
        "_internal/credentials.txt",
        "_internal/data/PG_VERSION",
        "_internal/book_builder/service/migrations/secrets.txt",
        "_internal/book_builder/service/migrations/backup.dump",
        "_internal/book_builder/service/migrations/20261217_backup.sql",
        "_internal/tzdata/zoneinfo/Etc/credentials.txt",
        "_internal/tzdata/zoneinfo/data/PG_VERSION",
        "_internal/backups/private.dll",
        "_internal/psycopg_binary/backups/private.dll",
        "_internal/cryptography-50.0.2.dist-info/archive/RECORD",
        "_internal/cryptography-50.0.2.dist-info/licenses/LICENSE-private.dump",
        "_internal/cryptography-50.0.2.dist-info/DELVEWHEEL",
        "_internal/psycopg_binary-3.3.6.dist-info/sboms/sbom.json",
        "_internal/cryptography-50.0.2.dist-info/sbom.json",
        "_internal/cryptography-50.0.2.dist-info/sboms/other.json",
    ],
)
def test_unexpected_files_are_rejected_before_opening_or_copying(tmp_path, monkeypatch, extra):
    entry = _package(tmp_path)
    target = tmp_path / "enrollment"
    unexpected = entry.parent / extra
    unexpected.parent.mkdir(parents=True, exist_ok=True)
    unexpected.write_bytes(b"unrelated")

    def forbidden(*_args, **_kwargs):
        pytest.fail("Read package contents before validating its layout")

    with monkeypatch.context() as scoped:
        scoped.setattr(Path, "open", forbidden)
        with pytest.raises(ValueError):
            copy_frozen_package(entry, target, expected=_ENTRY)
    assert not target.exists()


@pytest.mark.parametrize(
    "member", [_ENTRY, "_internal/base_library.zip", "_internal/python313.dll", "_internal/VCRUNTIME140.dll"]
)
@pytest.mark.parametrize("fault", ["empty", "hardlink", "missing"])
def test_runtime_members_are_required_nonempty_and_unlinked(tmp_path, member, fault):
    entry = _package(tmp_path)
    path = entry.parent / member
    if fault == "empty":
        path.write_bytes(b"")
    elif fault == "hardlink":
        (tmp_path / "unrelated").hardlink_to(path)
    else:
        path.rename(tmp_path / "omitted")
    target = tmp_path / "enrollment"
    with pytest.raises((ValueError, FileNotFoundError)):
        copy_frozen_package(entry, target, expected=_ENTRY)
    assert not target.exists()


@pytest.mark.parametrize("link", ["package", "internal", "nested", "file", "destination"])
def test_reparse_points_are_rejected_without_following_them(tmp_path, monkeypatch, link):
    entry = _package(tmp_path)
    target = tmp_path / "fixture/enrollment"
    target.parent.mkdir()
    redirected = {
        "package": entry.parent,
        "internal": entry.parent / "_internal",
        "nested": entry.parent / "_internal/cryptography/hazmat",
        "file": entry.parent / "_internal/_ssl.pyd",
        "destination": target.parent,
    }[link]
    original = Path.lstat

    def synthetic_reparse(path):
        assert redirected not in path.parents
        info = original(path)
        if path == redirected:
            return SimpleNamespace(st_mode=info.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)
        return info

    with monkeypatch.context() as scoped:
        scoped.setattr(Path, "lstat", synthetic_reparse)
        with pytest.raises(ValueError, match="linked"):
            copy_frozen_package(entry, target, expected=_ENTRY)
    assert not target.exists()


def test_never_merge_a_package_or_stage_into_its_source(tmp_path):
    entry = _package(tmp_path, folder="enrollment")
    target = tmp_path / "enrollment"
    target.mkdir()
    marker = target / _ENTRY
    marker.write_bytes(b"existing")
    with pytest.raises(FileExistsError):
        copy_frozen_package(entry, target, expected=_ENTRY)
    assert marker.read_bytes() == b"existing"
    assert list(target.iterdir()) == [marker]
    with pytest.raises(ValueError, match="overlap"):
        copy_frozen_package(entry, entry.parent / "enrollment", expected=_ENTRY)
    assert not (entry.parent / "enrollment").exists()


@pytest.mark.parametrize("fault", ["none", "name", "linked_host", "linked_config"])
def test_library_host_copies_only_the_fixed_host_and_its_ordinary_config(tmp_path, fault):
    build = tmp_path / "build"
    build.mkdir()
    host = build / ("Other.exe" if fault == "name" else "Pcmrp.LibraryWorkerHost.exe")
    config = host.with_suffix(".exe.config")
    host.write_bytes(b"inert host")
    config.write_bytes(b"inert config")
    (build / "unrelated").write_bytes(b"private")
    target = tmp_path / "library-host"
    if fault == "none":
        copy_library_host(str(host), target)
        assert {item.name for item in target.iterdir()} == {host.name, config.name}
        return
    if fault.startswith("linked"):
        (tmp_path / "linked").hardlink_to(host if fault == "linked_host" else config)
    with pytest.raises(ValueError):
        copy_library_host(str(host), target)
    assert not target.exists()
