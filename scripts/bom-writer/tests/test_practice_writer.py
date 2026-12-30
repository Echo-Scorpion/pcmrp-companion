"""Explicit qualification on a disposable 9.70P scratch clone, including actual process death."""

from copy import deepcopy
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from uuid import UUID, uuid4, uuid5

import pytest
from dbfread import DBF

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1",
    reason="Requires the disposable local engineering qualification copy and pinned Microsoft VFPOLEDB",
)
SOURCE = Path(__file__).resolve().parents[1]
PARENT = "616813"
NATIVE_MEMBERS = (
    "BOM.DBF", "BOM.FPT", "BOM.CDX", "BOMPROOT.IDX", "RTMPLATE.DBF", "RTMPLATE.CDX",
    "RTMPLATE.IDX", "PARTMAST.DBF", "PARTMAST.CDX", "PARTMAST.FPT",
)


def qualification_files():
    root = Path(os.environ["LOCALAPPDATA"]) / "PCMRPCompanion/Rehearsals/engineering-bom-970p/direct-writer-qualification"
    assert root.is_dir() and root.resolve() == root
    data = root / "data"
    assert data.is_dir() and data.resolve() == data
    return root, data


def file_sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest().upper()


def detached_company(source):
    """Start with the same native bytes on every run, including deleted index keys."""
    root, fixture = qualification_files()
    assert source in (fixture, root.parent / "UTEM-Practice") and source.resolve(strict=True) == source
    data = root / "runs" / uuid4().hex / "data"
    data.mkdir(parents=True)
    before = {leaf: file_sha(source / leaf) for leaf in NATIVE_MEMBERS}
    for leaf in NATIVE_MEMBERS:
        shutil.copy2(source / leaf, data / leaf)
    assert before == {leaf: file_sha(data / leaf) for leaf in NATIVE_MEMBERS}
    assert before == {leaf: file_sha(source / leaf) for leaf in NATIVE_MEMBERS}
    return data


def build(root, destination, *, fail_at=None):
    source = SOURCE
    if fail_at:
        source = destination / "source"
        source.mkdir()
        for path in SOURCE.iterdir():
            if path.is_file():
                shutil.copy2(path, source / path.name)
        # Only the disposable test executable gets an abrupt process exit. No production hook or switch.
        kill = "System.Diagnostics.Process.GetCurrentProcess().Kill();System.Threading.Thread.Sleep(-1);"
        if fail_at == "partial":
            path, pattern, replacement = source / "NativeSession.cs", r'(?=Change\("rtmplate",)', kill
        elif fail_at == "committed":
            path, pattern, replacement = source / "Program.cs", r"db\.Commit\(\);", "db.Commit();" + kill
        elif fail_at == "receipt_denied":
            path, pattern = source / "Program.cs", r"db\.Commit\(\);"
            replacement = "db.Commit(); throw new UnauthorizedAccessException();"
        elif fail_at == "conversion_partial":
            path, pattern, replacement = source / "Program.cs", r"(?=db\.Write\(parent, before, after\);)", kill
        elif fail_at == "master_partial":
            path, pattern, replacement = source / "PartMaster.cs", r"(?=if \(!Model\.Equal\(after, db\.InspectMaster)", kill
        elif fail_at == "master_committed":
            path, pattern, replacement = source / "PartMaster.cs", r"db\.Commit\(\);", "db.Commit();" + kill
        elif fail_at == "design_partial":
            path, pattern, replacement = source / "NewDesign.cs", r"(?=db\.Write\(parent,before,after\);)", kill
        elif fail_at == "design_committed":
            path, pattern, replacement = source / "NewDesign.cs", r"db\.Commit\(\);", "db.Commit();" + kill
        elif fail_at == "set_child":
            path, pattern, replacement = source / "DesignSet.cs", r"(?<=db\.Write\(branch\.Number, branch\.Before, branch\.After\);)", kill
        elif fail_at == "set_prepared":
            path, pattern, replacement = source / "DesignSet.cs", r"(?=db\.Commit\(\);)", kill
        elif fail_at == "set_committed":
            path, pattern, replacement = source / "DesignSet.cs", r"db\.Commit\(\);", "db.Commit();" + kill
        elif fail_at == "index":
            path, pattern = source / "NativeSession.cs", r"int n = i \+ 1;"
            replacement = 'int n = i + 1; if (tags[i] == Environment.GetEnvironmentVariable("TEST_BOM_TAG")) keys[i]="unexpected";'
        text, count = re.subn(pattern, lambda _match: replacement, path.read_text(encoding="utf-8-sig"))
        assert count == 1
        path.write_text(text, encoding="utf-8")
    binary = destination / "binary"
    proc = subprocess.run(
        ["pwsh.exe", "-NoProfile", "-File", str(source / "Build-PracticeBomWriter.ps1"),
         "-ProviderDll", str(root / "bin/vfpoledb.dll"), "-OutputDirectory", str(binary)],
        capture_output=True, timeout=90,
    )
    assert proc.returncode == 0, (proc.stdout, proc.stderr)
    return binary / "Pcmrp.BomWriter.exe"


def run(exe, data, journal, operation, identity, *, parent=PARENT, killed=False, tag=None, **values):
    answer = subprocess.run(
        [str(exe), "--data", str(data), "--journal", str(journal)],
        input=json.dumps(dict(operation=operation, operation_id=identity, parent=parent, **values)).encode(),
        capture_output=True, timeout=100, env=os.environ | ({"TEST_BOM_TAG": tag} if tag else {}),
    )
    if killed:
        assert answer.returncode in (-1, 4294967295), (answer.returncode, answer.stderr)
        return None
    assert answer.returncode == 0, (answer.returncode, answer.stderr)
    response = json.loads(answer.stdout)
    assert response["operation_id"] == identity
    return response


def digest_unrelated(data):
    """Read physical native rows and memos independently, preserving date, order and duplicate cardinality."""
    result = {}
    for table in ("BOM", "RTMPLATE"):
        digest = hashlib.sha256()
        count = 0
        for row in DBF(str(data / (table + ".DBF"))):
            if row["BOMNO"].strip().upper() == PARENT:
                continue
            block = json.dumps(row, ensure_ascii=True, separators=(",", ":"), default=str).encode()
            digest.update(len(block).to_bytes(4, "little") + block)
            count += 1
        result[table] = count, digest.hexdigest()
    for name in ("PARTMAST.DBF", "PARTMAST.FPT", "PARTMAST.CDX", "BOMPROOT.IDX", "RTMPLATE.IDX"):
        with (data / name).open("rb") as f:
            result[name] = hashlib.file_digest(f, "sha256").hexdigest()
    return result


def proposal(before):
    desired = {field: deepcopy(before[field]) for field in ("rows", "header")}
    assert [(r["ITEMNO"], r["PARTNO"]) for r in before["rows"]] == [(1, "442723"), (2, "093229")]
    row = desired["rows"][0]
    row.update(QTY="-3.1250", SDATE="2026-12-07", EDATE="2027-01-06",
               REFDESMEMO='qualification, "bracket"\r\nsecond line', REFDES3="C-7", ALTPART5="qualification")
    new = deepcopy(desired["rows"][1])
    new.update(KEYID="", PARTNO="500165", ITEMNO=30, REFDESMEMO="new row", QTY="1.5000")
    desired["rows"].append(new)
    desired["header"] = ["" for _ in range(20)]
    desired["header"][3] = "KEEP TOGETHER"
    desired["header"][-1] = "final — note"
    return desired


def test_native_crash_conflicts_and_replay():
    root, data = qualification_files()
    run_dir = root / ("proof-" + uuid4().hex)
    run_dir.mkdir()
    # The final receipt fits on this legacy Windows runtime. Appending a second
    # UUID to its filename for the atomic rename would exceed MAX_PATH.
    journal = run_dir / "journal".ljust(max(7, 185 - len(str(run_dir)) - 1), "j")
    journal.mkdir()
    binaries = {}
    for phase in (None, "partial", "committed", "index"):
        target = run_dir / (phase or "normal")
        target.mkdir()
        binaries[phase] = build(root, target, fail_at=phase)
    exe = binaries[None]
    op = str(uuid4())
    before = run(exe, data, journal, "inspect", op)["observed"]
    desired = proposal(before)
    independent = digest_unrelated(data)
    payload = {"expected": before, "desired": desired}
    tag_sets = (
        ("bom", ["BOMNDX", "BOMBYPN", "BOMBYDES", "BOMBYITM", "BOMKEY", "BOMNOUNI", "BOMDESUNI", "FULLBOM"]),
        ("rtmplate", ["RTMPLATE"]),
    )
    for table, tags in tag_sets:
        for number, tag in enumerate(tags, 1):
            bad = run(binaries["index"], data, journal, "inspect", str(uuid4()), tag=tag)
            assert (bad["status"], bad["code"]) == ("recovery_required", f"native_index_{table}_tag{number}")

    for field, value, error in (("ITEMNO", 2, "duplicate_item"), ("PARTNO", "442723", "duplicate_part")):
        invalid = deepcopy(desired)
        invalid["rows"][-1][field] = value
        rejected = run(exe, data, journal, "apply", str(uuid4()), expected=before, desired=invalid)
        assert (rejected["status"], rejected["code"]) == ("rejected", error)
    # Historical duplicates can keep their original identities. The stale fixture makes the
    # resulting request stop at the native comparison before it can perform an edit.
    historical = deepcopy(before)
    historical["rows"][1].update(ITEMNO=1, PARTNO="442723")
    kept = {k: deepcopy(historical[k]) for k in ("rows", "header")}
    kept["rows"][1]["QTY"] = "4.0000"
    preserved = run(exe, data, journal, "apply", str(uuid4()), expected=historical, desired=kept)
    assert preserved["code"] == "native_state_changed"
    kept["rows"][1]["KEYID"] = ""
    replaced = run(exe, data, journal, "apply", str(uuid4()), expected=historical, desired=kept)
    assert replaced["code"] == "duplicate_part"
    collision_key = str(uuid4())
    historical = deepcopy(before)
    historical["rows"][0]["KEYID"] = uuid5(UUID(collision_key), "0").hex.upper()
    fresh = {k: deepcopy(historical[k]) for k in ("rows", "header")}
    fresh["rows"][0]["KEYID"] = ""
    collision = run(exe, data, journal, "apply", collision_key, expected=historical, desired=fresh)
    assert (collision["status"], collision["code"]) == ("conflict", "key_collision")
    stale = deepcopy(before)
    stale["rows"][0]["REFDESMEMO"] += "unseen change"
    assert run(exe, data, journal, "apply", str(uuid4()), expected=stale, desired=desired)["status"] == "conflict"
    assert run(exe, data, journal, "recover", op, **payload)["code"] == "not_started"
    run(binaries["partial"], data, journal, "apply", op, killed=True, **payload)
    recovery = run(exe, data, journal, "recover", op, **payload)
    assert (recovery["status"], recovery["code"], recovery["observed"]) == ("observed", "rolled_back", before)
    run(binaries["committed"], data, journal, "apply", op, killed=True, **payload)
    assert run(exe, data, journal, "recover", op, **payload)["status"] == "already_applied"
    actual = run(exe, data, journal, "inspect", op)["observed"]
    assert actual["kind"] == before["kind"] and actual["revision"] == before["revision"]
    assert actual["header"] == desired["header"] and len(actual["rows"]) == len(desired["rows"])
    for row, approved in zip(actual["rows"], desired["rows"], strict=True):
        assert row == {**approved, "KEYID": approved["KEYID"] or row["KEYID"]}
    assert len({r["KEYID"] for r in actual["rows"]}) == 3 and len(actual["rows"][-1]["KEYID"]) == 32
    native = [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"] == PARENT]
    assert len(native) == 3
    kept = next(r for r in native if r["ITEMNO"] == 1)
    assert kept["KEYID"] == before["rows"][0]["KEYID"]
    assert kept["REFDESMEMO"] == desired["rows"][0]["REFDESMEMO"] and kept["SDATE"] == date(2026, 12, 7)
    assert kept["QTY"] == -3.125
    native_headers = [r for r in DBF(str(data / "RTMPLATE.DBF")) if r["BOMNO"] == PARENT]
    assert [[r[f"COMMENT{n}"] for n in range(1, 21)] for r in native_headers] == [desired["header"]]
    assert digest_unrelated(data) == independent
    # Reversal is a separately authorized operation and cannot cause an old completed key to release twice.
    restored = {"rows": before["rows"], "header": before["header"]}
    assert run(exe, data, journal, "apply", str(uuid4()), expected=actual, desired=restored)["status"] == "applied"
    assert run(exe, data, journal, "recover", op, **payload)["status"] == "recovery_required"
    assert run(exe, data, journal, "inspect", str(uuid4()))["observed"] == before
    assert digest_unrelated(data) == independent


def test_component_only_edit_preserves_absent_routing_header():
    root, data = qualification_files()
    work = root / ("row-edit-" + uuid4().hex)
    work.mkdir()
    journal = work / "journal"
    journal.mkdir()
    exe = build(root, work)
    before = run(exe, data, journal, "inspect", str(uuid4()))["observed"]
    assert before["header"] is None
    original = {k: deepcopy(before[k]) for k in ("rows", "header")}
    desired = deepcopy(original)
    desired["rows"][0]["REFDESMEMO"] += " (row edit check)"
    result = run(exe, data, journal, "apply", str(uuid4()), expected=before, desired=desired)
    assert result["status"] == "applied", result.get("code")
    try:
        reopened = run(exe, data, journal, "inspect", str(uuid4()))["observed"]
        assert reopened["rows"] == desired["rows"] and reopened["header"] is None
        assert not any(row["BOMNO"] == PARENT for row in DBF(str(data / "RTMPLATE.DBF")))
    finally:
        restored = run(exe, data, journal, "apply", str(uuid4()), expected=result["observed"], desired=original)
        assert restored["status"] == "applied"
    assert run(exe, data, journal, "inspect", str(uuid4()))["observed"] == before


def test_path_and_native_file_identity_guards():
    root, data = qualification_files()
    work = root / ("path-proof-" + uuid4().hex)
    work.mkdir()
    journal = work / "journal"
    journal.mkdir()
    exe = build(root, work)
    payload = json.dumps(dict(operation="inspect", operation_id=str(uuid4()), parent=PARENT)).encode()

    def blocked(target, journal_path):
        output = subprocess.run(
            [str(exe), "--data", str(target), "--journal", str(journal_path)],
            input=payload, capture_output=True, check=True, timeout=45,
        )
        response = json.loads(output.stdout)
        assert response["status"] == "rejected"
        return response["code"]

    assert blocked(work, journal) == "untrusted_target"
    assert blocked(data, data) == "untrusted_journal"
    assert blocked(data, root.parents[1]) == "untrusted_journal"
    # A real hard link gives the disposable index a second native file name. No DBF is opened.
    alias = work / "temporary-index-link.idx"
    os.link(data / "RTMPLATE.IDX", alias)
    try:
        assert blocked(data, journal) == "untrusted_path"
    finally:
        alias.unlink()
