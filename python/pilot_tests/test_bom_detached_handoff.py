"""Qualify the authenticated service and actual FoxPro writer on a fresh, laptop-only copy."""

# Pytest resolves imported fixture names by parameter.
# ruff: noqa: F811

import hashlib
import json
import os
import shutil
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.bom_direct_transport import local_path
from book_builder.service.bom_production_transport import SharedReleaseWriter
from book_builder.service.practice_source import _observe
from book_builder.service.store import Forbidden
from pcmrp.source_generation import _seal_reviewed_source
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1",
    reason="Requires the designated detached 9.70P company on the release laptop",
)
REPO = Path(__file__).resolve().parents[2]


def recapture(data, sources, generations, source_id):
    identity = uuid4().hex
    destination = generations / identity
    copy = destination / "source"
    copy.mkdir(parents=True)
    observed = _observe(data)
    assert _observe(data, copy) == observed
    stamp = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    receipt = dict(
        schema="pcmrp-detached-bom-qualification-1",
        instanceId=source_id,
        captureId=identity,
        capturedAtUtc=stamp,
        files=observed,
        twoReadPassesMatched=True,
        sourceWriteAccessRequested=False,
    )
    encoded = json.dumps(receipt, sort_keys=True).encode("utf8")
    (destination / "capture.json").write_bytes(encoded)
    review = dict(
        schema="pcmrp-source-review-2",
        sourceSchema=receipt["schema"],
        purchaseSourcePresent=True,
        instanceId=source_id,
        captureId=identity,
        receiptSha256=hashlib.sha256(encoded).hexdigest(),
        files=observed,
        bytes=sum(f["bytes"] for f in observed),
        storedByteIdentityVerified=True,
        transactionalSnapshot=False,
        backendPublished=False,
        limitation="Isolated local company qualification.",
    )
    sealed = _seal_reviewed_source(destination, review, captured_at=stamp)
    sources.publish(sealed, expected_generation=sources.current().generation.generation_id)
    return sealed


@pytest.mark.timeout(420)
@pytest.mark.parametrize("routine_delivery", [False, True], ids=["named-window", "automatic"])
def test_authenticated_release_and_purchasing_recapture_on_detached_company(
    operations,
    workspace,
    engineering,
    policies,
    signing_key,
    monkeypatch,
    tmp_path,  # noqa: F811
    routine_delivery,
):
    monkeypatch.syspath_prepend(str(REPO / "scripts/bom-writer/tests"))
    monkeypatch.syspath_prepend(str(REPO / "scripts/bom-relay"))
    from relay_fixture import detached_relay
    from test_production_existing import enroll, open_pc_mrp_table, routine, sha
    from book_builder.service.bom_routine_delivery import deliver_one

    original = local_path(Path(os.environ["LOCALAPPDATA"]) / "PCMRPCompanion/Rehearsals/engineering-bom-970p/UTEM-Practice")
    files = _observe(original)
    data, exe, manifest, config = enroll(original=original)
    for entry in files:
        name = entry["name"]
        if not (data / name).exists():
            shutil.copy2(local_path(original / name, file=True), data / name)
    assert _observe(data) == files
    part, child = "700237", "015842"
    sid, source_id = str(operations.admission.instance_id), str(operations.source_instance)
    config.update(
        allowed_parent=part,
        instance_id=sid,
        source_instance_id=source_id,
        window_end_utc=(datetime.now(UTC) + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
    )
    manifest.write_text(json.dumps(routine(config) if routine_delivery else config), encoding="utf8")
    client = tmp_path / "release-client"
    client.mkdir()
    operations.bom_editor.release_writer = SharedReleaseWriter(client, sid, source_id)
    _, sources, generations, _ = policies
    print("Detached company copied. Capturing first generation.", flush=True)
    before = recapture(data, sources, generations, source_id)

    def purchasing(number):
        status, answer = call(
            operations, signing_key, "/inventory/query", dict(search=number, include_demand_breakdown=True)
        )
        assert status == 200, answer
        return next(row for row in answer["result"]["items"] if row["partno"] == number)

    initial, parent = purchasing(child), purchasing(part)
    with sqlite3.connect((before.directory / "snapshot.db").as_uri() + "?mode=ro", uri=True) as db:
        order = db.execute(
            "SELECT qtyord-qtyfill FROM sales WHERE sono='016385' AND partno=? AND complete='N'", (part,)
        ).fetchall()
        assert order == [(4,)]
    print("Starting order demand:", {n: r["order_demand"] for n, r in ((child, initial), (part, parent))}, flush=True)
    bom = detail(engineering, part)
    assert bom["part_kind"] == "A" and len(bom["source_lines"]) == 1
    source = bom["source_lines"][0]
    assert (source["part_number"], source["quantity"]) == (child, 1.25)
    edit = change(bom)
    edit["lines"][0]["quantity"] = 2.25
    assert engineering("save", edit)[0] == 200
    q = dict(
        parent_part_number=part,
        source_revision=bom["source_revision"],
        expected_revision=1,
        source_fingerprint=bom["source_fingerprint"],
        effective_date=datetime.now().date().isoformat(),
        serial_scope="",
        reason="Detached production handoff",
    )
    assert workspace("submit", write=True, **q)[0] == 200
    revision = dict(parent_part_number=part, source_revision=bom["source_revision"], revision=1)
    assert workspace("review_detail", **revision)[1]["result"]["direct_release_available"] is False
    with detached_relay(manifest.parent, client, os.environ.get("PCMRP_TEST_RELAY_EXE"), routine=routine_delivery):
        enabled = workspace("review_detail", **revision)[1]["result"]
        assert enabled["direct_release_available"], enabled.get("direct_release_notice")
        q["submission_id"] = enabled["entry"]["submission_id"]
        assert not workspace("review_detail", sid=OPERATOR.sid, **revision)[1]["result"]["direct_release_available"]
        with pytest.raises(Forbidden):
            workspace("release", write=True, sid=OPERATOR.sid, **q)
        assert workspace("approve", write=True, **q)[0] == 200
        if routine_delivery:
            # Simulate closing the approving desktop before its second request.
            # A different native station holds the BOM table during the first attempt.
            reader = open_pc_mrp_table(exe, data)
            try:
                assert deliver_one(operations.bom_editor, now=datetime.now(UTC) + timedelta(minutes=10))
                waiting = workspace("review_detail", **revision)[1]["result"]
                assert waiting["routine_delivery"] == "waiting" and not waiting["direct_release_available"]
                assert not list((manifest.parent / "bom-writer-journal").glob("*.intent"))
            finally:
                reader.communicate("\n", timeout=20)
            assert deliver_one(operations.bom_editor, now=datetime.now(UTC) + timedelta(minutes=20))
            assert not deliver_one(operations.bom_editor, now=datetime.now(UTC) + timedelta(minutes=30))
            assert len(list((manifest.parent / "bom-writer-journal").glob("*.committed"))) == 1
        status, response = workspace("release", write=True, **q)
        assert status == 200 and response["result"]["status"] == "verified", response
        assert workspace("release", write=True, **q)[1]["result"] == response["result"]
        operation = response["result"]["operation_id"]
    print("Native release and retry verified. Capturing changed company.", operation, flush=True)
    after = recapture(data, sources, generations, source_id)
    assert after.generation_id != before.generation_id
    fetched = detail(engineering, part)
    assert fetched["native_release"]["state"] == "captured" and fetched["source_lines"][0]["quantity"] == 2.25
    actual = purchasing(child)
    # Four ordered assemblies at one extra unit each. No shelf policy or source stock changed.
    assert actual["order_demand"] == initial["order_demand"] + 4, (initial, actual, parent)
    assert actual["shelf_demand"] == initial["shelf_demand"]
    assert _observe(original) == files
    assert sha(original / "BOM.DBF") != sha(data / "BOM.DBF")
    evidence = dict(
        parent=part,
        child=child,
        previous_per=1.25,
        released_per=2.25,
        open_assemblies=4,
        before_order_demand=initial["order_demand"],
        after_order_demand=actual["order_demand"],
        shelf_demand=actual["shelf_demand"],
        operation=operation,
        before_generation=before.generation_id,
        after_generation=after.generation_id,
    )
    print("Reconciled detached release", json.dumps(evidence, default=str), flush=True)
