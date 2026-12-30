"""Qualify the narrowly enrolled engineering actions on a disposable 9.70P company."""

import json
import os
from copy import deepcopy
from uuid import uuid4

import pytest
from dbfread import DBF
from test_practice_writer import (
    NATIVE_MEMBERS,
    PARENT,
    build,
    detached_company,
    file_sha,
    qualification_files,
)
from test_practice_writer import run as practice_run
from test_production_existing import enroll, run

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1",
    reason="Requires the detached 9.70P company and pinned Microsoft VFPOLEDB",
)


def test_master_create_edit_replay_and_first_bom():
    data, exe, manifest, original = enroll()
    new = "ECN-NEW-TEST"

    def window(number, scope=None):
        config = original | {"allowed_parent": number}
        if scope:
            config.update(
                schema="companion-ecn-release-production-1", release_scope=scope
            )
        manifest.write_text(json.dumps(config), encoding="utf-8")

    def call(operation, *, number=new, **fields):
        return run(exe, manifest, operation, parent=number, **fields)

    def master(number):
        return next(
            row
            for row in DBF(str(data / "PARTMAST.DBF"))
            if row["PARTNO"].strip() == number
        )

    def watched(leaves):
        return {leaf: file_sha(data / leaf) for leaf in leaves}

    window(PARENT)
    source = call("inspect", number=PARENT)["observed"]
    original_master = master(PARENT)
    bom_files = [leaf for leaf in NATIVE_MEMBERS if not leaf.startswith("PARTMAST")]
    bom_before = watched(bom_files)
    desired = {
        "description": "ECN blank assembly",
        "location": "BIN2",
        "kind": "A",
        "unit": "EA",
    }
    create = {"expected": None, "desired": desired}
    window(new)
    assert call("apply_master", **create)["code"] == "existing_bom_only"
    window(new, "create_part")
    assert call("apply", expected={}, desired={})["code"] == "outside_release_scope"
    assert call("inspect_master")["observed"] == {"missing": True}
    op = str(uuid4())
    assert call("recover_master", identity=op, **create)["code"] == "not_started"
    applied = call("apply_master", identity=op, **create)
    assert applied["status"] == "applied", applied
    assert call("recover_master", identity=op, **create)["status"] == "already_applied"
    assert call("apply_master", **create)["status"] == "conflict"
    assert call("inspect_master")["observed"] == desired
    created = master(new)
    assert {k: v for k, v in created.items() if v} == {
        "PARTNO": new,
        "DESCRIPT": desired["description"],
        "LOCATE": "BIN2",
        "PART_ASSY": "A",
        "UNIT": "EA",
    }
    assert master(PARENT) == original_master
    assert watched(bom_files) == bom_before

    window(PARENT, "edit_part")
    baseline = call("inspect_master", number=PARENT)["observed"]
    edit = dict(baseline, description="Reviewed engineering part", location="A-1")
    assert (
        call("apply_master", number=PARENT, **create)["code"] == "outside_release_scope"
    )
    for protected in (
        {"kind": "P" if baseline["kind"] == "A" else "A"},
        {"unit": "OTHER"},
    ):
        rejected = call(
            "apply_master", number=PARENT, expected=baseline, desired=edit | protected
        )
        assert rejected["code"] == "outside_release_scope", rejected
    op = str(uuid4())
    fields = {"expected": baseline, "desired": edit}
    assert (
        call("apply_master", number=PARENT, identity=op, **fields)["status"]
        == "applied"
    )
    assert (
        call("recover_master", number=PARENT, identity=op, **fields)["observed"] == edit
    )
    assert (
        call("apply_master", number=PARENT, expected=baseline, desired=edit)["status"]
        == "conflict"
    )
    assert (
        call(
            "apply_master",
            number=PARENT,
            identity=op,
            expected=baseline,
            desired=edit | {"location": "A-2"},
        )["code"]
        == "changed_operation"
    )
    assert master(PARENT) == original_master | {
        "DESCRIPT": edit["description"],
        "LOCATE": "A-1",
    }
    assert watched(bom_files) == bom_before

    # The reviewed identity window may relabel stock and flip P/A. The BOM and
    # every other master value (including historical quantities and costs) survive.
    window(PARENT, "edit_part_identity")
    identity = edit | {"kind": "P" if edit["kind"] == "A" else "A", "unit": "BOX"}
    fields = {"expected": edit, "desired": identity}
    op = str(uuid4())
    assert (
        call("apply_master", number=PARENT, identity=op, **fields)["status"]
        == "applied"
    )
    assert (
        call("recover_master", number=PARENT, identity=op, **fields)["status"]
        == "already_applied"
    )
    assert master(PARENT) == original_master | {
        "DESCRIPT": edit["description"],
        "LOCATE": "A-1",
        "UNIT": "BOX",
        "PART_ASSY": identity["kind"],
    }
    assert watched(bom_files) == bom_before

    window(new, "first_bom")
    before = call("inspect")["observed"]
    line = deepcopy(source["rows"][0])
    line.update(BOMNO=new, BOMDESCRI=desired["description"], KEYID="", ITEMNO=1)
    after = {"rows": [line], "header": None}
    op = str(uuid4())
    first_bom = call("apply", identity=op, expected=before, desired=after)
    assert first_bom["status"] == "applied", first_bom
    assert (
        call("recover", identity=op, expected=before, desired=after)["status"]
        == "already_applied"
    )
    assert call("inspect")["observed"]["rows"][0]["PARTNO"] == line["PARTNO"]
    assert (
        call("apply", expected=first_bom["observed"], desired=after)["code"]
        == "outside_release_scope"
    )
    assert len([row for row in DBF(str(data / "BOM.DBF")) if row["BOMNO"] == new]) == 1

    other = "ECN-NEW-BOM"
    window(other, "new_bom")
    assert (
        call("apply_master", number=other, **create)["code"] == "outside_release_scope"
    )
    new_line = dict(line, BOMNO=other)
    fields = {
        "expected": before,
        "desired": {"rows": [new_line], "header": None},
        "new_master": {"description": "New assembly plus BOM", "unit": "EA"},
    }
    op = str(uuid4())
    assert (
        call("recover_design", number=other, identity=op, **fields)["code"]
        == "not_started"
    )
    result = call("create_design", number=other, identity=op, **fields)
    assert result["status"] == "applied", result
    assert (
        call("recover_design", number=other, identity=op, **fields)["status"]
        == "already_applied"
    )
    assert (
        call("inspect_design", number=other)["observed"]["new_master"]
        == fields["new_master"]
    )
    assert master(other)["PART_ASSY"] == "A"


def test_part_master_process_interruption_rolls_back_or_recovers_exactly_once():
    root, original = qualification_files()
    data = detached_company(original)
    case = data.parent
    journal = case / "journal"
    journal.mkdir()
    exe = build(root, case)
    part = "ECN-CRASH-TEST"
    op = str(uuid4())
    desired = {
        "description": "Engineering interruption test",
        "unit": "EA",
        "kind": "P",
        "location": "",
    }
    create = {"parent": part, "expected": None, "desired": desired}
    for phase in ("master_partial", "master_committed"):
        fault_dir = case / phase
        fault_dir.mkdir()
        fault = build(root, fault_dir, fail_at=phase)
        practice_run(fault, data, journal, "apply_master", op, killed=True, **create)
        read = practice_run(exe, data, journal, "recover_master", op, **create)
        if phase == "master_partial":
            assert (read["status"], read["code"], read["observed"]) == (
                "observed",
                "rolled_back",
                {"missing": True},
            )
        else:
            assert (read["status"], read["observed"]) == ("already_applied", desired)
    assert (
        practice_run(exe, data, journal, "apply_master", op, **create)["status"]
        == "already_applied"
    )
    assert [
        row["PARTNO"]
        for row in DBF(str(data / "PARTMAST.DBF"))
        if row["PARTNO"] == part
    ] == [part]


def test_first_bom_conversion_survives_process_interruption_and_checks_identity():
    root, original = qualification_files()
    data = detached_company(original)
    case = data.parent
    journal = case / "journal"
    journal.mkdir()
    selected = "016410"
    exe = build(root, case)
    op = str(uuid4())

    def read_master():
        return next(
            r for r in DBF(str(data / "PARTMAST.DBF")) if r["PARTNO"] == selected
        )

    master = read_master()
    baseline = practice_run(exe, data, journal, "inspect_master", op, parent=selected)[
        "observed"
    ]
    before = practice_run(exe, data, journal, "inspect", op, parent=selected)[
        "observed"
    ]
    assert baseline["kind"] == "P" and before["rows"] == []
    prototype = practice_run(exe, data, journal, "inspect", op, parent=PARENT)[
        "observed"
    ]["rows"][0]
    line = dict(prototype, BOMNO=selected, ITEMNO=10, KEYID="", QTY="0.5000")
    fields = {
        "expected": before,
        "desired": {"rows": [line], "header": before["header"]},
        "convert_master": baseline,
        "parent": selected,
    }
    mismatched = fields | {"convert_master": baseline | {"location": "BAD"}}
    assert (
        practice_run(exe, data, journal, "apply", op, **mismatched)["status"]
        == "conflict"
    )
    assert not (journal / (op + ".intent")).exists()
    for phase in ("conversion_partial", "committed"):
        fault_dir = case / phase
        fault_dir.mkdir()
        interrupted = build(root, fault_dir, fail_at=phase)
        practice_run(interrupted, data, journal, "apply", op, killed=True, **fields)
        proof = practice_run(exe, data, journal, "recover", op, **fields)
        if phase == "conversion_partial":
            assert proof["status"] == "observed" and proof["code"] == "rolled_back", (
                proof
            )
            assert proof["observed"] == before and read_master() == master
        else:
            assert proof["status"] == "already_applied", proof
            assert (
                proof["observed"]["kind"] == "A" and len(proof["observed"]["rows"]) == 1
            )
    assert read_master() == master | {"PART_ASSY": "A"}
    assert (
        practice_run(exe, data, journal, "apply", op, **fields)["status"]
        == "already_applied"
    )
    written = [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"] == selected]
    assert [(r["ITEMNO"], r["PARTNO"], r["QTY"]) for r in written] == [
        (10, line["PARTNO"], 0.5)
    ]
