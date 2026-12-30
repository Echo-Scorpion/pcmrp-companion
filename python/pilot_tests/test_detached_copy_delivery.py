"""Qualify the full signed copy workflow only against an explicitly marked disposable company."""

# ruff: noqa: F811

import json
import shutil
import subprocess
from copy import deepcopy
from pathlib import Path
from uuid import UUID, uuid4, uuid5

import pytest
from dbfread import DBF

from book_builder.service.assembly_copy_native import native_plan
from book_builder.service.assembly_copy_release import _sealed_payload
from book_builder.service.assembly_copy_workspace import load_copy
from book_builder.service.bom_direct_transport import PracticeWriter
from book_builder.service.bom_source import EngineeringSource
from pilot_tests.test_assembly_copy import ok, synthetic_accounts  # noqa: F401
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_detached_assembly_copy import (
    DIRECT,
    EN,
    ES,
    OTHER,
    SERIAL,
    SUB,
    isolated_run,
    native_requests,
    publish_copy,
    pytestmark,
    reviewed,
    seed,
)
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

__all__ = ["pytestmark"]


def enroll(work, exe, writer, target):
    from test_practice_writer import file_sha

    writer.journal.mkdir(exist_ok=True)
    writer.exe.parent.mkdir(exist_ok=True)
    writer.data = work / "data"
    shutil.copyfile(exe, writer.exe)
    shutil.copyfile(exe.with_name("vfpoledb.dll"), writer.provider)
    writer.file.write_text(
        json.dumps(
            dict(
                schema="companion-bom-release-practice-1",
                instance_id=writer.service_id,
                source_instance_id=writer.source_id,
                target_id=target,
                writer_sha256=file_sha(writer.exe),
            )
        ),
        encoding="utf-8",
    )
    assert writer.admitted() and writer.copy_target() == target


def watch_provider(monkeypatch, writer):
    calls = []
    original = subprocess.run

    def observe(args, *rest, **kw):
        child = original(args, *rest, **kw)
        if args[0] == str(writer.exe):
            request = json.loads(kw["input"])
            if request["operation"] != "probe_design_set":
                calls.append(
                    (
                        request["operation"],
                        child.returncode,
                        json.loads(child.stdout)["status"] if child.stdout else "",
                    )
                )
        return child

    monkeypatch.setattr(subprocess, "run", observe)
    return calls


def bind(q, target):
    return dict(
        proposal_id=q["proposal_id"],
        expected_revision=q["revision"],
        submission_id=q["submission_id"],
        content_hash=q["content_hash"],
        target_id=target,
        expected_attempt=0,
    )


def exercise_failures(work, workspace, writer, regular, faults, calls, proposal, fields):
    from test_practice_writer import run

    operation = None
    for attempt, phase in enumerate(("set_child", "set_prepared", "set_committed"), 1):
        enroll(work, faults[phase], writer, fields["target_id"])
        key = str(uuid4())
        pending = ok(workspace("release_copy", write=True, key=key, **fields))
        assert pending["status"] == "not_confirmed", (phase, pending, calls[-1])
        verb, code, _ = calls[-1]
        assert verb == "create_design_set" and code in (-1, 4294967295)
        if operation:
            assert pending["operation_id"] == operation
        operation = pending["operation_id"]
        enroll(work, regular, writer, fields["target_id"])
        count = len(calls)
        assert ok(workspace("release_copy", write=True, key=key, **fields)) == pending
        fields["expected_attempt"] = attempt
        assert workspace("release_copy", write=True, **fields)[0] == 409
        assert len(calls) == count
        if phase != "set_committed":
            for branch in proposal["branches"]:
                state = run(
                    writer.exe,
                    work / "data",
                    writer.journal,
                    "inspect_design",
                    str(uuid4()),
                    parent=branch["new_part_number"],
                )
                assert state["observed"] == {"missing": True}
        checked = ok(workspace("verify_copy", write=True, **fields))
        assert checked["status"] == ("verified" if phase == "set_committed" else "rolled_back")
        assert calls[-1][0] == "recover_design_set"
        assert checked["operation_id"] == operation
        current = ok(workspace("copy_detail", proposal_id=fields["proposal_id"]))["proposal"]
        assert current["delivery"]["attempt"] == attempt
        assert current["serial_link"] == proposal["serial_link"]
    # Include the independent child/root inspections after both rollbacks.
    absence = ["create_design_set", "inspect_design", "inspect_design", "recover_design_set"]
    assert [v for v, _, _ in calls] == absence * 2 + ["create_design_set", "recover_design_set"]
    return UUID(operation)


def reject_changed_designs(editor, writer, reader, proposal, target):
    """No native intent may be created for a stale or damaged approval."""
    with editor.store.transaction() as db:
        record = load_copy(db, proposal["proposal_id"])
    root = record["summary"]["root_part_number"]
    op = uuid5(UUID(str(writer.service_id)), f"copy:{target}:{proposal['proposal_id']}:{proposal['submission_id']}")
    plan = native_plan(reader, record, op, target)
    existing = set(writer.journal.glob("*.intent"))

    def refused(candidate, status, code):
        reply = writer.run_copy("create_design_set", op, root, candidate)
        assert (reply["status"], reply.get("code")) == (status, code)
        assert set(writer.journal.glob("*.intent")) == existing

    changed = deepcopy(plan)
    changed["masters"][0]["location"] = "NEW"
    refused(changed, "conflict", "source_master_changed")
    changed = deepcopy(plan)
    changed["sources"][0]["rows"][0]["QTY"] = "9.0000"
    refused(changed, "conflict", "source_changed")
    changed = deepcopy(plan)
    changed["branches"][0]["desired"]["rows"][0]["STAGEBIN"] = "QB"
    refused(changed, "rejected", "protected_copy_row")
    for index in (0, 1):
        changed = deepcopy(plan)
        changed["branches"][0]["desired"]["rows"][index]["PART_ASSY"] = "A"
        refused(changed, "rejected", "invalid_copy_component")
    changed = deepcopy(plan)
    changed["branches"][0]["new_master"]["unit"] = ""
    refused(changed, "rejected", "protected_copy_header")
    changed = deepcopy(plan)
    # Changing both captured and proposed comments must still conflict
    # with the locked source. The wire contains two independent arrays.
    proposed = changed["branches"][0]
    original = next(row for row in changed["sources"] if row["number"] == proposed["source"])
    proposed["desired"]["header"][-1] = original["header"][-1] = "Other"
    refused(changed, "conflict", "source_changed")
    changed = json.loads(json.dumps(plan))
    changed["branches"][0]["desired"]["header"][-1] = "Other"
    refused(changed, "rejected", "protected_copy_header")
    changed = deepcopy(plan)
    changed["branches"].reverse()
    refused(changed, "rejected", "invalid_copy_root")
    # OTHER has the exact submitted master but a live BOM. An approval
    # describing that replacement as a leaf must no longer be accepted.
    changed = deepcopy(plan)
    leaf = next(item for item in changed["masters"] if item["number"] == ES)
    leaf.update(number=OTHER, description=OTHER, kind="A")
    matched = 0
    for branch in changed["branches"]:
        for row in branch["desired"]["rows"]:
            if row["PARTNO"] == ES:
                row.update(PARTNO=OTHER, PARTDESC=OTHER, PART_ASSY="A")
                matched += 1
    assert matched
    refused(changed, "conflict", "source_changed")
    check = writer.run_copy("recover_design_set", op, root, plan)
    assert check["status"] == "observed" and check["code"] == "not_started"


def validate_detached(work, originals, identities, expected):
    from test_serial_scope import read_native

    data = work / "data"
    actual, names = read_native(data, originals.keys() | expected.keys())
    assert names == identities
    assert actual == originals | expected
    for root in ("QA-SERIAL", "QA-DESIGN"):
        assert [r["PARTNO"] for r in actual[root]["rows"]] == [SUB, root + "-SUB"]
        assert [r["PARTNO"] for r in actual[root + "-SUB"]["rows"]] == [ES, EN]
        assert actual[root + "-SUB"]["rows"][0]["QTY"] == "-2.2500"
        assert actual[root + "-SUB"]["header"] == originals[SUB]["header"]
    second = actual["QA-DIRECT"]["rows"][1]
    assert (second["PARTNO"], second["QTY"], second["REFDESMEMO"]) == (ES, "3.1250", "New instruction")
    assert second["SDATE"] == "2099-01-01"
    rows = [row for row in DBF(str(data / "PARTMAST.DBF")) if row["PARTNO"] in expected]
    assert len(rows) == 5
    assert all(r["PART_ASSY"] == "A" and not r["ONHAND"] and not r["LOCATE"] for r in rows)
    assert {r["PARTNO"]: r["UNIT"] for r in rows} == {
        "QA-SERIAL": "EA",
        "QA-DESIGN": "EA",
        "QA-SERIAL-SUB": "Ea",
        "QA-DESIGN-SUB": "Ea",
        "QA-DIRECT": "Ea",
    }


@pytest.mark.timeout(1800, func_only=True)
def test_detached_practice_copy_transaction(operations, policies, workspace, monkeypatch, synthetic_accounts):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts/bom-writer/tests"))
    from test_practice_writer import NATIVE_MEMBERS, build, file_sha, run
    from test_serial_scope import read_native

    work = isolated_run()
    data = work / "data"
    exe = build(work, work)
    editor = operations.bom_editor
    writer = PracticeWriter(work, operations.admission.instance_id, editor.store.source_instance)
    target = str(uuid4())
    enroll(work, exe, writer, target)
    editor.release_writer = writer
    faults = {}
    for phase in ("set_child", "set_prepared", "set_committed"):
        (work / phase).mkdir()
        faults[phase] = build(work, work / phase, fail_at=phase)
    calls = watch_provider(monkeypatch, writer)

    def send(operation, parent, **payload):
        return run(exe, data, work / "journal", operation, str(uuid4()), parent=parent, **payload)

    seed(data, send)
    generation = publish_copy(policies, data)
    originals, identities = read_native(data, {SERIAL, OTHER, SUB, DIRECT})
    legacy = {n: file_sha(data / n) for n in NATIVE_MEMBERS if n.endswith(".IDX")}
    expected = {}
    with generation.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, generation.directory / "source" / "BOM.DBF")
        for mode, serial in (("serial", SERIAL), ("design", SERIAL), ("serial", DIRECT)):
            proposal = reviewed(workspace, mode, serial)
            requests = native_requests(proposal, reader)
            fields = bind(proposal, target)
            if mode == "design":
                reject_changed_designs(editor, writer, reader, proposal, target)
            if mode == "serial" and serial == SERIAL:
                op = exercise_failures(work, workspace, writer, exe, faults, calls, proposal, fields)
            else:
                key = str(uuid4())
                sent = ok(workspace("release_copy", write=True, key=key, **fields))
                assert sent["status"] == "verified", (sent, calls[-2:])
                op = UUID(sent["operation_id"])
                count = len(calls)
                assert calls[-2:] == [("create_design_set", 0, "applied"), ("recover_design_set", 0, "already_applied")]
                assert ok(workspace("release_copy", write=True, key=key, **fields)) == sent
                assert workspace("release_copy", write=True, **fields)[0] == 409
                assert len(calls) == count
            for number, (_, payload) in requests.items():
                identity = uuid5(op, number)
                planned = payload["desired"]
                rows = [row | {"KEYID": uuid5(identity, str(i)).hex.upper()} for i, row in enumerate(planned["rows"])]
                expected[number] = payload["expected"] | planned | {"rows": rows}
                identities[number] = payload["new_master"]["description"]
            opened = ok(workspace("copy_detail", proposal_id=proposal["proposal_id"]))
            assert opened["proposal"]["delivery"]["status"] == "verified"
            assert opened["proposal"]["serial_link"] == proposal["serial_link"]
    assert len(expected) == 5
    validate_detached(work, originals, identities, expected)
    assert legacy == {n: file_sha(data / n) for n in legacy}
    # A normal part edit after commit must prevent a later exact-match reply.
    with editor.store.transaction() as db:
        record = load_copy(db, proposal["proposal_id"])
        plan = _sealed_payload(db, UUID(record["summary"]["delivery"]["operation_id"]))
    root = record["summary"]["root_part_number"]
    master = send("inspect_master", root)["observed"]
    changed = send("apply_master", root, expected=master, desired=master | {"location": "QA"})
    assert changed["status"] == "applied"
    reply = writer.run_copy("recover_design_set", op, root, plan)
    assert reply["status"] == "recovery_required" and reply["code"] == "unexpected_master_defaults"
    # A different request that never began cannot own this nonblank master.
    # An occupied target is an ordinary collision, even when it has a location.
    other = deepcopy(plan)
    other["submission_id"] = str(uuid4())
    scope = f"copy:{target}:{other['proposal_id']}:{other['submission_id']}"
    new_op = uuid5(UUID(str(writer.service_id)), scope)
    for branch in other["branches"]:
        branch["branch_id"] = str(uuid5(new_op, branch["parent"]))
    for action in ("create_design_set", "recover_design_set"):
        reply = writer.run_copy(action, new_op, root, other)
        assert reply["status"] == "conflict" and reply["code"] == "native_state_changed", reply
    assert not (writer.journal / f"{new_op}.intent").exists()
