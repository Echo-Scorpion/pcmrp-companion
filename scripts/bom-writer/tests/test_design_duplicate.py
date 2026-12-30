"""Prove creating a new design on a separate copy of the 9.70P FoxPro files."""

import os
import shutil
from copy import deepcopy
from uuid import uuid4

import pytest
from dbfread import DBF
from test_practice_writer import build, qualification_files, run

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1",
    reason="Requires the disposable 9.70P fixture and Microsoft VFPOLEDB",
)


def test_create_design_transaction_replay_and_native_indexes():
    root, original = qualification_files()
    with_case = root / "runs" / uuid4().hex
    data, journal = with_case / "data", with_case / "journal"
    data.mkdir(parents=True)
    journal.mkdir()
    names = [
        "BOM.DBF",
        "BOM.FPT",
        "BOM.CDX",
        "BOMPROOT.IDX",
        "RTMPLATE.DBF",
        "RTMPLATE.CDX",
        "RTMPLATE.IDX",
        "PARTMAST.DBF",
        "PARTMAST.CDX",
        "PARTMAST.FPT",
    ]
    for name in names:
        shutil.copy2(original / name, data / name)
    exe = build(root, with_case)
    source = "600676-01"
    new = "REHEARSAL-DESIGN"
    request = str(uuid4())
    snapshot = run(exe, data, journal, "inspect", str(uuid4()), parent=source)[
        "observed"
    ]
    master_before = DBF(str(data / "PARTMAST.DBF"))
    count = len(master_before)
    source_master = next(x for x in master_before if x["PARTNO"].strip() == source)
    # New rows use the current Part Master flag. Some retained 9.70P
    # occurrences in this large source have an older flag for the same component.
    master_kinds = {r["PARTNO"].strip(): r["PART_ASSY"].strip() for r in master_before}
    assert len(snapshot["rows"]) >= 70
    assert any(
        row["PART_ASSY"] != master_kinds[row["PARTNO"]] for row in snapshot["rows"]
    )
    occurrences = [
        dict(
            row,
            BOMNO=new,
            BOMDESCRI="Prueba de diseno",
            KEYID="",
            PART_ASSY=master_kinds[row["PARTNO"]],
        )
        for row in snapshot["rows"]
    ]
    assert occurrences
    occurrences.append(
        dict(occurrences[-1])
    )  # repeated components and item numbers remain distinct
    fields = {
        "expected": {"kind": "A", "revision": "", "rows": [], "header": None},
        "desired": {"rows": occurrences, "header": snapshot["header"]},
        "new_master": {"description": "Prueba de diseno", "unit": "EA"},
    }
    first = run(exe, data, journal, "recover_design", request, parent=new, **fields)
    assert (first["status"], first["code"]) == ("observed", "not_started"), first
    for name in ("design_partial", "design_committed"):
        fault = with_case / name
        fault.mkdir()
        interrupted = build(root, fault, fail_at=name)
        run(
            interrupted,
            data,
            journal,
            "create_design",
            request,
            parent=new,
            killed=True,
            **fields,
        )
        recovery = run(
            exe, data, journal, "recover_design", request, parent=new, **fields
        )
        if name == "design_partial":
            assert (
                recovery["status"] == "observed" and recovery["code"] == "rolled_back"
            ), recovery
            assert recovery["observed"] == {"missing": True}
        else:
            assert recovery["status"] == "already_applied", recovery
    assert (
        run(exe, data, journal, "recover_design", request, parent=new, **fields)[
            "status"
        ]
        == "already_applied"
    )
    assert (
        run(exe, data, journal, "create_design", str(uuid4()), parent=new, **fields)[
            "status"
        ]
        == "conflict"
    )
    changed = deepcopy(fields)
    changed["new_master"]["description"] += " B"
    assert (
        run(exe, data, journal, "create_design", request, parent=new, **changed)[
            "status"
        ]
        == "conflict"
    )
    actual = run(exe, data, journal, "inspect_design", request, parent=new)["observed"]
    assert actual["new_master"] == fields["new_master"]
    keys = {v["KEYID"] for v in actual["rows"]}
    assert len(keys) == len(occurrences) and keys.isdisjoint(
        {r["KEYID"] for r in snapshot["rows"]}
    )
    assert [dict(row, KEYID="") for row in actual["rows"]] == occurrences
    assert (
        run(exe, data, journal, "inspect", str(uuid4()), parent=source)["observed"]
        == snapshot
    )
    table = DBF(str(data / "PARTMAST.DBF"))
    assert len(table) == count + 1
    master = next(x for x in table if x["PARTNO"].strip() == new)
    assert master["DESCRIPT"] == "Prueba de diseno" and master["PART_ASSY"] == "A"
    assert all(
        not v
        for k, v in master.items()
        if k not in {"PARTNO", "DESCRIPT", "UNIT", "PART_ASSY"}
    )
    assert next(x for x in table if x["PARTNO"].strip() == source) == source_master
