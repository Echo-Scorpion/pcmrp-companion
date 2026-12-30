"""Run signed ECN commands through the shared writer against an independent 9.70P clone."""

# ruff: noqa: F811
import json
import os
import shutil
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from dbfread import DBF

from book_builder.service.bom_production_transport import SharedReleaseWriter
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, component, detail, engineering  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import INSTANCE, prepare, receipt, source_files

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1",
    reason="Requires detached local 9.70P data, Windows, PostgreSQL and the pinned native provider",
)


@pytest.mark.timeout(420, func_only=True)
def test_new_part_and_bom_go_through_signed_ecn_to_detached_company(
    operations, policies, engineering, workspace, monkeypatch
):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts/bom-writer/tests"))
    from test_production_existing import enroll

    data, _, manifest, config = enroll()
    config.update(
        schema="companion-ecn-release-production-1",
        instance_id=str(operations.admission.instance_id),
        source_instance_id=INSTANCE,
    )
    operations.bom_editor.release_writer = SharedReleaseWriter(manifest.parent, config["instance_id"], INSTANCE)
    leaf = "ECN-API-LEAF"
    parent = "ECN-API-ASSEMBLY"

    def window(number, scope):
        manifest.write_text(json.dumps(config | {"allowed_parent": number, "release_scope": scope}), encoding="utf-8")

    def masters(number):
        return [r for r in DBF(str(data / "PARTMAST.DBF")) if r["PARTNO"] == number]

    window(leaf, "create_part")
    saved = result(
        workspace(
            "save_part",
            write=True,
            part_number=leaf,
            mode="create",
            fields={"description": "API drill leaf", "location": "BIN-2", "part_type": "FAB"},
        )
    )
    req = dict(part_number=leaf, proposal_id=saved["proposal_id"], expected_revision=1, reason="Qualify new part")
    assert result(workspace("submit_part", write=True, **req))["status"] == "submitted"
    assert result(workspace("approve_part", write=True, **req))["status"] == "approved"
    assert result(workspace("release_part", write=True, **req))["status"] == "verified"
    assert result(workspace("release_part", write=True, **req))["status"] == "verified"
    leaf_records = masters(leaf)
    assert len(leaf_records) == 1
    assert (
        leaf_records[0]["DESCRIPT"],
        leaf_records[0]["PART_ASSY"],
        leaf_records[0]["UNIT"],
        leaf_records[0]["LOCATE"],
    ) == ("API drill leaf", "P", "EA", "BIN-2")

    # Publish a normal captured generation of the qualified company. Only SALES and
    # PURCHASE use synthetic fixtures; this drill does not need business transactions.
    _, sources, generations, owner = policies
    files = source_files(data.parent / "synthetic-transactions")
    for name in ("PARTMAST.DBF", "PARTMAST.FPT", "BOM.DBF", "BOM.FPT", "RTMPLATE.DBF"):
        files[name] = (data / name).read_bytes()
    capture = uuid4().hex
    meta = json.loads(receipt(files, capture=capture))
    meta["capturedAtUtc"] = datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    generation = prepare(generations / capture, files, capture=capture, encoded=json.dumps(meta).encode())
    # The shared host publishes the sealed SQLite snapshot and retains only the raw BOM and memo.
    raw = generation.directory / "source"
    prepared = generation.directory / "preparation-inputs"
    raw.rename(prepared)
    raw.mkdir()
    for name in ("BOM.DBF", "BOM.FPT"):
        shutil.copyfile(prepared / name, raw / name)
    sources.publish(generation, expected_generation=sources.current().generation.generation_id)
    del files
    current = result(workspace("part_detail", part_number=leaf))["current"]
    assert (current["description"], current["location"], current["part_type"]) == ("API drill leaf", "BIN-2", "FAB")

    window(parent, "new_bom")
    result(
        workspace(
            "create_bom",
            write=True,
            new_part_number=parent,
            description="API drill assembly",
            unit="EA",
            part_type="FAB",
        )
    )
    design = detail(engineering, parent)
    status, body = engineering("save", change(design, lines=[component(leaf, 2.25) | {"item_number": "10"}]))
    assert status == 200, body
    req = dict(
        parent_part_number=parent,
        source_revision="",
        expected_revision=2,
        source_fingerprint=design["source_fingerprint"],
        effective_date="2026-12-09",
        reason="Qualify assembly and first BOM",
    )
    assert result(workspace("submit", write=True, **req))["status"] == "submitted"
    assert result(workspace("approve", write=True, **req))["status"] == "approved"
    verified = result(workspace("release", write=True, **req))
    assert verified["status"] == "verified", verified
    assert result(workspace("release", write=True, **req))["operation_id"] == verified["operation_id"]
    assert [(r["DESCRIPT"], r["PART_ASSY"], r["UNIT"]) for r in masters(parent)] == [("API drill assembly", "A", "EA")]
    rows = [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"] == parent]
    assert [(r["ITEMNO"], r["PARTNO"], r["PART_ASSY"], r["QTY"]) for r in rows] == [(10, leaf, "P", 2.25)]
    assert len(rows[0]["KEYID"]) == 32
    payload = owner.execute(
        "SELECT payload FROM companion_service.policy_versions ORDER BY revision DESC LIMIT 1"
    ).fetchone()[0]
    assert {r["part_number"] for r in payload["overrides"] if r["ticket_type"] == "FAB"} >= {leaf, parent}

    # An existing part retains its whole native identity while the first-BOM ECN atomically converts P to A.
    selected = "016410"
    native_before = masters(selected)[0]
    captured = result(workspace("part_detail", part_number=selected))
    old = captured["current"]
    assert old["part_kind"] == "P" and old["unit"] == native_before["UNIT"]
    window(selected, "convert_first_bom")
    result(
        workspace(
            "create_bom",
            write=True,
            new_part_number=selected,
            description=old["description"],
            unit=old["unit"],
            existing_source_fingerprint=captured["source_fingerprint"],
        )
    )
    proposed = detail(engineering, selected)
    status, body = engineering("save", change(proposed, lines=[component(leaf, 0.5) | {"item_number": "1"}]))
    assert status == 200, body
    submit = dict(
        parent_part_number=selected,
        source_revision=proposed["source_revision"],
        expected_revision=2,
        source_fingerprint=proposed["source_fingerprint"],
        effective_date="2026-12-09",
        reason="Build as assembly for first time",
    )
    result(workspace("submit", write=True, **submit))
    result(workspace("approve", write=True, **submit))
    assert masters(selected)[0] == native_before
    outcome = result(workspace("release", write=True, **submit))
    assert outcome["status"] == "verified", outcome
    assert masters(selected) == [native_before | {"PART_ASSY": "A"}]
    converted_rows = [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"] == selected]
    assert [(r["ITEMNO"], r["PARTNO"], r["QTY"]) for r in converted_rows] == [(1, leaf, 0.5)]

    # A master ECN can relabel stock and change classification while retaining every quantity and historical BOM field.
    selected = "700237"
    native_before = masters(selected)[0]
    saved_bom = [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"] == selected]
    assert saved_bom and native_before["PART_ASSY"] == "A"
    captured = result(workspace("part_detail", part_number=selected))
    fields = captured["current"] | {"unit": "BOX", "part_kind": "P"}
    window(selected, "edit_part_identity")
    comparison = result(workspace("part_review", part_number=selected, mode="edit", fields=fields))["review"]
    assert not any(row["unresolved"] for row in comparison["impacts"])
    draft = result(
        workspace(
            "save_part",
            write=True,
            part_number=selected,
            mode="edit",
            fields=fields,
            decision=dict(
                digest=comparison["digest"],
                confirmed=[row["id"] for row in comparison["impacts"]],
                resolution="Detached qualification retains each original quantity without conversion",
            ),
            source_fingerprint=captured["source_fingerprint"],
        )
    )
    req = dict(
        part_number=selected,
        proposal_id=draft["proposal_id"],
        expected_revision=1,
        reason="Reviewed stock unit and classification",
    )
    result(workspace("submit_part", write=True, **req))
    result(workspace("approve_part", write=True, **req))
    assert masters(selected)[0] == native_before
    outcome = result(workspace("release_part", write=True, **req))
    assert outcome["status"] == "verified", outcome
    assert masters(selected) == [native_before | {"UNIT": "BOX", "PART_ASSY": fields["part_kind"]}]
    assert [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"] == selected] == saved_bom
