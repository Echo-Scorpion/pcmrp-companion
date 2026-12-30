"""Fresh full fingerprints with bounded, repeated-ancestor inspection."""

import json
import os
import stat
import threading
import time
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import libreoffice_live as live
import pytest


@pytest.fixture
def installation(tmp_path, monkeypatch):
    root = tmp_path / "installed"
    contents = {
        **{name: name.encode() for name in live.BINARIES},
        "program/version.ini": f"buildid={live.BUILD}".encode(),
        "program/bootstrap.ini": b"bootstrap",
        "program/fundamental.ini": b"fundamental",
        "share/registry/main.xcd": b"registry",
    }
    for name, data in contents.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    fingerprints = {name: live.digest(root / name) for name in contents}
    monkeypatch.setattr(live, "BINARIES", {name: fingerprints[name] for name in live.BINARIES})

    def absent_registration(*args):
        raise FileNotFoundError

    monkeypatch.setattr(live.winreg, "OpenKey", absent_registration)
    manifest = tmp_path / "admission.json"
    manifest.write_text(
        json.dumps(
            {
                "root": str(root),
                "build": live.BUILD,
                "installationOptionsVerified": True,
                "files": fingerprints,
            }
        ),
        encoding="utf-8",
    )
    return root, manifest, live.digest(manifest), fingerprints


def test_each_distinct_path_checked_before_and_after_every_file_is_hashed(installation, monkeypatch):
    root, manifest, expected, files = installation
    inspected, hashed = Counter(), Counter()
    original_state, original_digest = live.installation_path_state, live.digest

    def inspect(path):
        inspected[path] += 1
        return original_state(path)

    def digest(path):
        hashed[path] += 1
        return original_digest(path)

    monkeypatch.setattr(live, "installation_path_state", inspect)
    monkeypatch.setattr(live, "digest", digest)
    live.admit_installation(manifest, expected)
    paths = {root, *root.parents}
    for name in files:
        path = root / name
        paths.update((path, *path.parents))
    assert inspected == Counter({path: 2 for path in paths})
    assert hashed == Counter({manifest: 1, **{root / name: 1 for name in files}})


def test_later_admission_rehashes_a_changed_file(installation):
    root, manifest, expected, _ = installation
    live.admit_installation(manifest, expected)
    (root / "program/bootstrap.ini").write_bytes(b"changed")
    with pytest.raises(ValueError, match="fingerprint changed"):
        live.admit_installation(manifest, expected)


def test_file_change_after_hash_is_rejected(installation, monkeypatch):
    root, manifest, expected, _ = installation
    target = root / "program/bootstrap.ini"
    original = live.digest

    def digest(path):
        result = original(path)
        if path == target:
            before = path.stat()
            path.write_bytes(b"different")
            os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 1_000_000_000))
        return result

    monkeypatch.setattr(live, "digest", digest)
    with pytest.raises(ValueError, match="path changed during admission"):
        live.admit_installation(manifest, expected)


@pytest.mark.parametrize("after_hash", [False, True])
def test_reparse_ancestor_at_start_or_final_check_is_rejected(installation, monkeypatch, after_hash):
    root, manifest, expected, _ = installation
    target = root / "program"
    original = Path.lstat
    checks = 0

    def lstat(path, *args, **kwargs):
        nonlocal checks
        value = original(path, *args, **kwargs)
        if path == target:
            checks += 1
            if not after_hash or checks == 2:
                return SimpleNamespace(st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)
        return value

    monkeypatch.setattr(Path, "lstat", lstat)
    with pytest.raises(ValueError, match="reparse points"):
        live.admit_installation(manifest, expected)


def test_replaced_ancestor_identity_is_rejected(installation, monkeypatch):
    root, manifest, expected, _ = installation
    target = root / "program"
    original = live.installation_path_state
    checks = 0

    def inspect(path):
        nonlocal checks
        value = original(path)
        if path == target:
            checks += 1
            if checks == 2:
                return value[0], value[1] + 1, *value[2:]
        return value

    monkeypatch.setattr(live, "installation_path_state", inspect)
    with pytest.raises(ValueError, match="path changed during admission"):
        live.admit_installation(manifest, expected)


def test_unreadable_ancestor_stops_admission(installation, monkeypatch):
    root, manifest, expected, _ = installation
    original = Path.lstat

    def lstat(path, *args, **kwargs):
        if path == root / "program":
            raise PermissionError("Cannot inspect installation ancestor")
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "lstat", lstat)
    with pytest.raises(PermissionError, match="Cannot inspect"):
        live.admit_installation(manifest, expected)


@pytest.mark.parametrize("fail_hash", [False, True])
def test_four_hash_readers_finish_before_admission_returns(installation, monkeypatch, fail_hash):
    root, manifest, expected, files = installation
    original = live.digest
    barrier, lock = threading.Barrier(4), threading.Lock()
    active = peak = entered = finished = 0

    def digest(path):
        nonlocal active, peak, entered, finished
        if path == manifest:
            return original(path)
        with lock:
            active += 1
            entered += 1
            position = entered
            peak = max(peak, active)
        try:
            if position <= 4:
                barrier.wait(timeout=2)
            if fail_hash and path == root / next(iter(files)):
                raise OSError("Synthetic unreadable fingerprint")
            time.sleep(0.02)  # Keep sibling reads active when the failure returns.
            return original(path)
        finally:
            with lock:
                active -= 1
                finished += 1

    monkeypatch.setattr(live, "digest", digest)
    if fail_hash:
        with pytest.raises(OSError, match="Synthetic unreadable"):
            live.admit_installation(manifest, expected)
    else:
        live.admit_installation(manifest, expected)
    assert peak == 4
    assert active == 0 and finished == entered
    assert not any(thread.name.startswith("PCMRP-Admission") for thread in threading.enumerate())
