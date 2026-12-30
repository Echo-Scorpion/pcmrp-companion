"""Archive admission only; never execute vendor binaries or contact a database."""

import hashlib
import importlib.util
import json
from pathlib import Path
from zipfile import ZipFile

import pytest

SPEC = importlib.util.spec_from_file_location(
    "stage_postgres", Path(__file__).resolve().parents[2] / "scripts/probes/policy-service/stage_postgres.py"
)
staging = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(staging)


def _archive(tmp_path, monkeypatch, extra=None):
    path = tmp_path / "vendor.zip"
    members = {name: b"inert fixture" for name in staging.REQUIRED}
    members["pgsql/pgAdmin 4/excluded.exe"] = b"never copied"
    if extra:
        members[extra] = b"unexpected"
    with ZipFile(path, "x") as archive:
        for name, value in members.items():
            archive.writestr(name, value)
    inventory = [
        {"path": name, "bytes": len(members[name]), "sha256": hashlib.sha256(members[name]).hexdigest().upper()}
        for name in sorted(staging.REQUIRED)
    ]
    monkeypatch.setattr(
        staging,
        "PIN",
        {
            "version": "fixture",
            "archiveBytes": path.stat().st_size,
            "archiveSha256": hashlib.sha256(path.read_bytes()).hexdigest().upper(),
            "runtimeFiles": len(staging.REQUIRED),
            "runtimeBytes": sum(len(members[name]) for name in staging.REQUIRED),
            "runtimeInventorySha256": hashlib.sha256(
                json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
            ).hexdigest().upper(),
        },
    )
    return path


def test_stages_only_runtime_and_licenses_without_overwriting(tmp_path, monkeypatch):
    archive = _archive(tmp_path, monkeypatch)
    output = tmp_path / "stage"
    assert staging.stage(archive, output)["files"] == len(staging.REQUIRED)
    receipt = json.loads((output / "staging.json").read_text())
    assert {entry["path"] for entry in receipt["files"]} == staging.REQUIRED
    for entry in receipt["files"]:
        assert hashlib.sha256((output / entry["path"]).read_bytes()).hexdigest().upper() == entry["sha256"]
    assert not (output / "pgsql/pgAdmin 4").exists()
    with pytest.raises(ValueError, match="new staging"):
        staging.stage(archive, output)


@pytest.mark.parametrize("change", ["hash", "size", "inventory", "inventory_hash"])
def test_changed_archive_fails_before_creating_output(tmp_path, monkeypatch, change):
    archive = _archive(tmp_path, monkeypatch)
    if change == "hash":
        staging.PIN["archiveSha256"] = "0" * 64
    elif change == "size":
        staging.PIN["archiveBytes"] += 1
    elif change == "inventory":
        staging.PIN["runtimeFiles"] += 1
    else:
        staging.PIN["runtimeInventorySha256"] = "0" * 64
    with pytest.raises(ValueError):
        staging.stage(archive, tmp_path / "stage")
    assert not (tmp_path / "stage").exists()


@pytest.mark.parametrize(
    "name",
    ["pgsql/bin/../escaped", "pgsql/bin/NUL.txt", "pgsql/bin/file.", "pgsql/bin/stream:ads", "pgsql/bin/PG_CTL.exe"],
)
def test_invalid_member_or_windows_alias_fails_before_output(tmp_path, monkeypatch, name):
    archive = _archive(tmp_path, monkeypatch, name)
    with pytest.raises(ValueError, match="archive member"):
        staging.stage(archive, tmp_path / "stage")
    assert not (tmp_path / "stage").exists()
