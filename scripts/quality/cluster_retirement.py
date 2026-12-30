"""Opt-in retirement of the one ordinary pilot cluster proven by this fresh run.

Only serial_check calls this after pytest exits successfully while holding the
validation slot. There is no command that accepts an existing results folder.
"""

from __future__ import annotations

import json
import os
import re
import stat
import time
from pathlib import Path
from xml.etree import ElementTree as ET

# Relative to an ordinary PostgreSQL 17 data directory. A known filename
# in the wrong folder is unexpected. Keep unfamiliar layouts for inspection.
_DIRS = {
    "": re.compile(
        r"base|global|pg_(?:commit_ts|dynshmem|logical|multixact|notify|replslot|serial|"
        r"snapshots|stat|stat_tmp|subtrans|tblspc|twophase|wal|xact)"
    ),
    "base": re.compile(r"[0-9]+|pgsql_tmp"),
    "pg_wal": re.compile(r"archive_status|summaries"),
    "pg_multixact": re.compile(r"members|offsets"),
    "pg_logical": re.compile(r"mappings|snapshots"),
}
_RELATION = r"pg_filenode\.map|pg_internal\.init|[0-9]+(?:_fsm|_vm|_init)?(?:\.[0-9]+)?"
_SEGMENT = re.compile(r"[0-9A-F]{4,8}")
_FILES = {
    "": re.compile(r"PG_VERSION|postgresql(?:\.auto)?\.conf|postmaster\.opts|pg_hba\.conf|pg_ident\.conf"),
    "global": re.compile(_RELATION + r"|pg_control|config_exec_params"),
    "base/db": re.compile(_RELATION + r"|PG_VERSION"),
    "pg_stat": re.compile(r"pgstat\.stat"),
    "pg_logical": re.compile("replorigin_checkpoint"),
    "pg_wal": re.compile(r"[0-9A-F]{24}"),
    "pg_wal/archive_status": re.compile(r"[0-9A-F]{24}\.(?:done|ready)"),
    "pg_multixact/members": _SEGMENT,
    "pg_multixact/offsets": _SEGMENT,
    "pg_subtrans": _SEGMENT,
    "pg_xact": _SEGMENT,
    "pg_commit_ts": _SEGMENT,
}


def ordinary(info, directory: bool) -> bool:
    if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return False
    return stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)


def read_identity(path: Path, *, directory=True):
    info = path.lstat()
    if (
        not ordinary(info, directory)
        or info.st_ino <= 0
        or (not directory and info.st_nlink != 1)
        or path.resolve(strict=True) != path
    ):
        raise ValueError("Expected an ordinary test path")
    return [info.st_dev, info.st_ino]


def passed_cases(path: Path) -> int:
    read_identity(path, directory=False)
    if path.stat().st_size > 32 * 1024 * 1024:
        raise ValueError("Oversized pilot results")
    text = path.read_text(encoding="utf-8-sig")
    if "<!" in text:
        raise ValueError("Unexpected XML declaration")
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise ValueError("Incomplete pilot results") from exc
    if root.tag != "testsuites" or len(root) != 1 or root[0].tag != "testsuite":
        raise ValueError("Unrecognized pytest results")
    suite = root[0]
    cases = suite.findall("testcase")
    identities = {(item.get("classname"), item.get("name")) for item in cases}
    if (
        not cases
        or suite.get("tests") != str(len(cases))
        or any(suite.get(key) != "0" for key in ("failures", "errors", "skipped"))
        or len(cases) != len(identities)
        or any(not owner or not name for owner, name in identities)
        or any(child.tag in {"failure", "error", "skipped"} for child in root.iter())
        or len(cases) != sum(1 for _ in root.iter("testcase"))
    ):
        raise ValueError("Expected a complete, passing test report")
    return len(cases)


def file_stamp(path):
    info = path.lstat()
    if not ordinary(info, False) or info.st_nlink != 1 or not info.st_ino:
        raise ValueError("Unexpected file in pilot cluster")
    return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_size


def inspect_contents(data: Path):
    read_identity(data / "PG_VERSION", directory=False)
    if (data / "PG_VERSION").read_bytes().strip() != b"17":
        raise ValueError("Unsupported test layout")
    for name in ("base", "global", "pg_tblspc", "pg_wal"):
        read_identity(data / name)
    read_identity(data / "global/pg_control", directory=False)
    plan = []
    pending = [(data, "")]
    while pending:
        parent, group = pending.pop()
        folder = read_identity(parent)
        files = []
        subdirs = _DIRS.get(group)
        names = _FILES.get(group)
        with os.scandir(parent) as entries:
            for entry in entries:
                path = parent / entry.name
                if entry.is_dir(follow_symlinks=False) and subdirs and subdirs.fullmatch(entry.name):
                    read_identity(path)
                    key = "base/db" if group == "base" and entry.name.isdigit() else path.relative_to(data).as_posix()
                    pending.append((path, key))
                elif names and names.fullmatch(entry.name):
                    files.append((path, file_stamp(path)))
                else:
                    raise ValueError("Unexpected entry in the stopped cluster")
        plan.append((parent, folder, files))
    return plan


def remove_reviewed(plan):
    # Never enumerate new targets on removal. If something arrives after
    # inspection, rmdir leaves it untouched and reports an incomplete cleanup.
    total = 0
    for directory, identity, files in reversed(plan):
        if read_identity(directory) != identity:
            raise ValueError("Pilot directory changed")
        for path, stamp in files:
            if file_stamp(path) != stamp:
                raise ValueError("Pilot file changed")
            path.unlink()
            total += stamp[-1]
        directory.rmdir()
    return total


def unique_fields(entries):
    fields = dict(entries)
    if len(fields) != len(entries):
        raise ValueError("Duplicate proof field")
    return fields


class PilotRun:
    def __init__(self, area, identity):
        self.area = area
        self.identity = identity

    @classmethod
    def capture(cls, root: Path, area: Path):
        if (
            not root.is_absolute()
            or area.parent != root / "tmp/checks"
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,60}", area.name)
            or any(area.iterdir())
        ):
            raise ValueError("Only a newly reserved pilot check is eligible")
        for directory in (root, root / "tmp", area.parent):
            read_identity(directory)
        return cls(area, read_identity(area))

    def _confirmed_data(self):
        if read_identity(self.area) != self.identity:
            raise ValueError("Results area changed")
        path = self.area / "cluster-proof.json"
        read_identity(path, directory=False)
        if path.stat().st_size > 4096:
            raise ValueError("Oversized cluster proof")
        proof = json.loads(path.read_text(encoding="ascii"), object_pairs_hook=unique_fields)
        name = proof.get("cluster") if isinstance(proof, dict) else None
        if not isinstance(name, str) or not re.fullmatch(r"owned-pilot-postgres[0-9]+", name):
            raise ValueError("Not an ordinary local pilot test cluster")
        work = self.area / "work"
        cluster = work / name
        data = cluster / "data"
        ids = {
            "work": read_identity(work),
            "cluster": read_identity(cluster),
            "data": read_identity(data),
        }
        marker = cluster / "stopped"
        stopped = read_identity(marker, directory=False)
        if marker.stat().st_size != 0 or os.path.lexists(data / "postmaster.pid"):
            raise ValueError("Unconfirmed cluster shutdown")
        count = passed_cases(self.area / "results.xml")
        expected = {
            "schema": "pilot-cluster-proof-1",
            "run": self.area.name,
            "basetemp": work.name,
            "fixture": "local_postgres",
            "cluster": name,
            "before": ids,
            "after": ids,
            "stopped": stopped,
            "owner_exitcode": 0,
            "collected": count,
            "passed": count,
            "failed": 0,
            "skipped": 0,
            "busy": 0,
            "exitstatus": 0,
        }
        # JSON comparison distinguishes booleans and floats from exact integer evidence.
        if json.dumps(expected, sort_keys=True) != json.dumps(proof, sort_keys=True):
            raise ValueError("Final report and cluster ownership did not agree")
        return data

    def retire(self):
        data = self._confirmed_data()
        plan = inspect_contents(data)
        if self._confirmed_data() != data:
            raise ValueError("Test cluster changed during inspection")
        return remove_reviewed(plan)

    def finish(self):
        try:
            if not os.path.lexists(self.area / "cluster-proof.json"):
                print("No verified idle pilot cluster. Retaining test files.", flush=True)
                return 0
            started = time.monotonic()
            count = self.retire()
        except (OSError, ValueError) as exc:
            print(
                f"Test cluster cleanup failed ({type(exc).__name__}). Files may be incomplete. Do not reuse this cluster. Inspect the report.",
                flush=True,
            )
            return 1
        print(
            f"Retired {count} bytes of stopped pilot data in {time.monotonic() - started:.2f}s. Logs and reports retained.",
            flush=True,
        )
        return 0
