"""Opt-in, disposable 9.70P qualification of the earlier single-branch writer."""
# ruff: noqa: F811

import json
import os
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4, uuid5

import pytest
from dbfread import DBF

from book_builder.service.bom_direct_release import _row
from book_builder.service.bom_release_file import _raw_lines, native_bom_rows
from book_builder.service.bom_source import EngineeringSource
from pilot_tests.test_assembly_copy import ok, synthetic_accounts  # noqa: F401
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import prepare, receipt, source_files

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1" or not os.environ.get("PCMRP_ASSEMBLY_COPY_QUALIFICATION"),
    reason="Requires a new marked 9.70P assembly-copy run with its own data and pinned provider",
)

SERIAL, OTHER, DIRECT = "UJI99000001", "UJI99000002", "UJI99000003"
SUB, EN, ES = "QA-COPY-PANEL", "QA-COPY-EN", "QA-COPY-ES"
BEFORE = dict(kind="A", revision="", rows=[], header=None)


def isolated_run():
    from test_practice_writer import NATIVE_MEMBERS, file_sha

    fixture = os.environ["PCMRP_ASSEMBLY_COPY_QUALIFICATION"]
    assert UUID(fixture).hex == fixture
    work = (
        Path(os.environ["LOCALAPPDATA"])
        / "PCMRPCompanion/Rehearsals/engineering-bom-970p"
        / "direct-writer-qualification/runs"
        / fixture
    )
    assert work.drive.upper() == os.environ["SystemDrive"].upper()
    assert work.resolve(strict=True) == work
    marker = work / "assembly-copy-qualification.json"
    assert marker.resolve(strict=True) == marker
    control = json.loads(marker.read_text(encoding="utf-8-sig"))
    assert control["schema"] == "assembly-copy-qualification-1" and control["fixture"] == fixture
    assert set(control["files"]) == set(NATIVE_MEMBERS)
    for name in NATIVE_MEMBERS:
        path = work / "data" / name
        assert path.resolve(strict=True) == path and path.stat().st_nlink == 1
        assert file_sha(path) == control["files"][name]
    (work / "journal").mkdir()  # Never reuse a run or a journal.
    return work


def seed(data, send):
    for number in (EN, ES, SUB, SERIAL, OTHER, DIRECT):
        assert send("inspect_master", number)["observed"] == {"missing": True}
    for number in (EN, ES):
        master = dict(description=number, kind="P", unit="EA", location="")
        assert send("apply_master", number, expected=None, desired=master)["status"] == "applied"

    fields = DBF(str(data / "BOM.DBF")).field_names

    def line(parent, child, qty, note):
        return dict.fromkeys(fields, "") | dict(
            BOMNO=parent,
            BOMDESCRI=parent,
            PARTNO=child,
            PARTDESC=child,
            ITEMNO=4,
            QTY=qty,
            PART_ASSY="A" if child == SUB else "P",
            REFDESMEMO=note,
            STAGEBIN="QA",
            REFDES2="R4",
            SDATE=None,
            EDATE=None,
        )

    for parent in (SUB, SERIAL, OTHER, DIRECT):
        child = EN if parent in (SUB, DIRECT) else SUB
        rows = [
            line(parent, child, "-2.2500" if parent == SUB else "1.0000", "First placement"),
            line(parent, child, "2.0000", "Second placement") | {"SDATE": "2099-01-01"},
        ]
        comments = ["Read both", *([""] * 18), "Final step"]
        result = send(
            "create_design",
            parent,
            expected=BEFORE,
            new_master=dict(description=parent, unit="Ea" if parent in (SUB, DIRECT) else "EA"),
            desired=dict(rows=rows, header=comments),
        )
        assert result["status"] == "applied"


def publish_copy(policies, data):
    _, sources, generations, _ = policies
    files = source_files(data.parent / "synthetic-transactions")
    for name in ("PARTMAST.DBF", "PARTMAST.FPT", "BOM.DBF", "BOM.FPT", "RTMPLATE.DBF"):
        files[name] = (data / name).read_bytes()
    capture = uuid4().hex
    meta = json.loads(receipt(files, capture=capture))
    meta["capturedAtUtc"] = datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    generation = prepare(generations / capture, files, capture=capture, encoded=json.dumps(meta).encode())
    sources.publish(generation, expected_generation=sources.current().generation.generation_id)
    return generation


def reviewed(workspace, mode, serial=SERIAL):
    source = ok(workspace("copy_source", source_part_number=serial))
    parent = source["assemblies"][0]
    replacement = ok(workspace("part_detail", part_number=ES, for_copy=True))
    second = [parent["lines"][1]["line_id"]]
    name = "QA-DIRECT" if serial == DIRECT else "QA-" + mode.upper()
    branches = [dict(occurrence_path=[], new_part_number=name, description="New design", part_type="FAB")]
    edit = dict(occurrence_path=second, replacement=ES, replacement_fingerprint=replacement["source_fingerprint"])
    if serial == DIRECT:
        assert source["occurrence_count"] == 2
        assert parent["unit"] == "Ea"
        edit.update(quantity=3.125, reference="New instruction")
    else:
        sub = source["assemblies"][1]
        assert sub["parents"] == [SERIAL, OTHER]
        assert sub["unit"] == parent["lines"][1]["unit"] == "Ea"
        assert source["occurrence_count"] == 6
        branches.append(dict(occurrence_path=second, new_part_number=name + "-SUB", description="Second panel"))
        edit.update(occurrence_path=[*second, sub["lines"][0]["line_id"]])
    saved = ok(
        workspace(
            "save_copy",
            write=True,
            mode=mode,
            source_part_number=serial,
            source_fingerprint=source["source_fingerprint"],
            serial_number=serial if mode == "serial" else None,
            expected_revision=0,
            branches=branches,
            changes=[edit],
        )
    )

    def reopen():
        result = ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))
        assert not result["source_changed"]
        return result["proposal"]

    req = dict(
        proposal_id=saved["proposal_id"],
        expected_revision=1,
        content_hash=reopen()["content_hash"],
        reason="Qualify assembly copy",
    )
    ok(workspace("submit_copy", write=True, **req))
    req["submission_id"] = reopen()["submission_id"]
    key = str(uuid4())
    approved = ok(workspace("approve_copy", write=True, key=key, **req))
    assert approved["status"] == "approved"
    assert approved["parents"] == [branch["new_part_number"] for branch in reversed(branches)]
    assert ok(workspace("approve_copy", write=True, key=key, **req)) == approved
    result = reopen()
    assert result["serial_link"] == (dict(serial_number=serial, root_part_number=name) if mode == "serial" else None)
    return result


def native_requests(proposal, reader):
    """Build per-branch expectations independently of the practice delivery command."""
    assert proposal["status"] == "approved"
    sources = {a["part_number"]: a for a in proposal["source"]["assemblies"]}
    fields, groups = reader.copy_records(sources)
    result = {}
    for branch in proposal["branches"]:
        parent = branch["new_part_number"]
        original = sources[branch["source_part_number"]]
        assert original["comments"] is not None, "Native qualification requires captured routing comments"
        masters = {r["part_number"]: dict(DESCRIPT=r["description"], PART_ASSY=r["part_kind"]) for r in branch["lines"]}
        rows = native_bom_rows(
            original["part_number"],
            original["description"],
            branch["lines"],
            _raw_lines(original["lines"]),
            groups[original["part_number"]],
            masters,
            fields,
        )
        target = [
            _row(fields, row | dict(BOMNO=parent, BOMDESCRI=branch["description"], KEYID="")) for row in rows.proposed
        ]
        result[parent] = (
            uuid5(UUID(proposal["submission_id"]), parent),
            dict(
                expected=BEFORE,
                new_master=dict(description=branch["description"], unit=branch["unit"]),
                desired=dict(rows=target, header=original["comments"] or None),
            ),
        )
    return result


@pytest.mark.timeout(1800, func_only=True)
def test_detached_copy_set_recovers_child_and_root_and_preserves_both_serials(
    operations, policies, workspace, monkeypatch, synthetic_accounts
):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts/bom-writer/tests"))
    from test_practice_writer import NATIVE_MEMBERS, build, file_sha, run
    from test_serial_scope import read_native

    work = isolated_run()
    data = work / "data"
    exe = build(work, work)
    faulty = {}
    for phase in ("design_partial", "design_committed"):
        (work / phase).mkdir()
        faulty[phase] = build(work, work / phase, fail_at=phase)

    def send(operation, parent, op=None, *, fail=None, **payload):
        return run(
            faulty.get(fail, exe),
            data,
            work / "journal",
            operation,
            str(op or uuid4()),
            parent=parent,
            killed=bool(fail),
            **payload,
        )

    seed(data, send)
    generation = publish_copy(policies, data)
    originals = {SERIAL, OTHER, SUB, DIRECT}
    initial, descriptions = read_native(data, originals)
    expected = dict(initial)
    requests = {}
    with generation.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot, generation.directory / "source" / "BOM.DBF")
        for mode, serial in (("serial", SERIAL), ("design", SERIAL), ("serial", DIRECT)):
            proposal = reviewed(workspace, mode, serial)
            requests.update(native_requests(proposal, reader))
    assert len(requests) == 5
    assert {row["serial_scope"] for row in ok(workspace("ecn_queue", stage="approved", kind="copy"))["rows"]} == {
        SERIAL,
        DIRECT,
        "",
    }
    for parent in requests:
        assert send("inspect_design", parent)["observed"] == {"missing": True}

    for i, (parent, (op, payload)) in enumerate(requests.items()):
        if i == 0:
            send("create_design", parent, op, fail="design_partial", **payload)
            assert send("recover_design", parent, op, **payload)["code"] == "rolled_back"
            assert send("inspect_design", parent)["observed"] == {"missing": True}
        if i == 1:
            send("create_design", parent, op, fail="design_committed", **payload)
        else:
            assert send("create_design", parent, op, **payload)["status"] == "applied"
        recovered = send("recover_design", parent, op, **payload)
        assert recovered["status"] == "already_applied"
        assert send("inspect_design", parent)["observed"] == recovered["observed"]
        intended = payload["desired"]
        expected[parent] = (
            BEFORE
            | intended
            | {"rows": [row | {"KEYID": uuid5(op, str(j)).hex.upper()} for j, row in enumerate(intended["rows"])]}
        )
        assert recovered["observed"] == expected[parent] | {"new_master": payload["new_master"]}
        descriptions[parent] = payload["new_master"]["description"]
    actual, names = read_native(data, originals | requests.keys())
    assert actual == expected and names == descriptions
    first, second = actual["QA-DIRECT"]["rows"]
    assert first["PARTNO"] == EN and first["REFDESMEMO"] == "First placement"
    assert (second["PARTNO"], second["QTY"], second["REFDESMEMO"]) == (ES, "3.1250", "New instruction")
    assert second["SDATE"] == "2099-01-01"
    assert actual["QA-DIRECT"]["header"] == initial[DIRECT]["header"]
    for root in ("QA-SERIAL", "QA-DESIGN"):
        assert [r["PARTNO"] for r in actual[root]["rows"]] == [SUB, root + "-SUB"]
        assert [r["PARTNO"] for r in actual[root + "-SUB"]["rows"]] == [ES, EN]
        assert actual[root + "-SUB"]["rows"][0]["QTY"] == "-2.2500"
        assert actual[root + "-SUB"]["header"] == initial[SUB]["header"]
    masters = [r for r in DBF(str(data / "PARTMAST.DBF")) if r["PARTNO"] in requests]
    assert len(masters) == len(requests)
    assert all(r["PART_ASSY"] == "A" and not r["ONHAND"] for r in masters)
    assert {r["PARTNO"]: r["UNIT"] for r in masters} == {
        "QA-SERIAL": "EA",
        "QA-DESIGN": "EA",
        "QA-SERIAL-SUB": "Ea",
        "QA-DESIGN-SUB": "Ea",
        "QA-DIRECT": "Ea",
    }

    hashes = {name: file_sha(data / name) for name in NATIVE_MEMBERS}
    for parent, (op, payload) in requests.items():
        assert send("recover_design", parent, op, **payload)["status"] == "already_applied"
        assert send("create_design", parent, **payload)["status"] == "conflict"
    assert hashes == {name: file_sha(data / name) for name in NATIVE_MEMBERS}
