"""Exercise a signed release against an independent controllable native adapter."""

# Pytest exposes imported fixture names as injected arguments.
# ruff: noqa: F811

from copy import deepcopy
from uuid import UUID, uuid4, uuid5

import pytest

from book_builder.service.bom_direct_transport import require_system_drive
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


class NativeDouble:
    label = "fixture only"
    target_id = str(uuid4())

    def __init__(self):
        self.calls = []
        self.observed = None
        self.saved = None
        self.outcome = "pass"
        self.write_count = 0

    def admitted(self):
        return True

    def run(self, action, op, parent, *, expected=None, desired=None):
        assert parent == "ROOT"
        self.calls.append(action)
        if action == "inspect":
            observed = deepcopy(self.observed)
            if self.outcome == "mismatch":
                observed["header"][2] = "Unexpected note"
            return dict(status="observed", observed=observed)
        if action == "recover":
            if self.saved is not None:
                return dict(status="already_applied")
            return dict(status="observed", code="not_started", observed=self.observed)
        assert action == "apply"
        if self.observed is None:
            self.observed = deepcopy(expected)
        if self.observed != expected:
            return dict(status="conflict")
        if self.outcome == "busy":
            return dict(status="busy")
        if self.outcome in ("duplicate_item", "duplicate_part"):
            return dict(status="rejected", code=self.outcome)
        committed = deepcopy(self.observed | desired)
        for i, row in enumerate(committed["rows"]):
            if not row["KEYID"]:
                row["KEYID"] = uuid5(op, str(i)).hex
        self.observed = self.saved = committed
        self.write_count += 1
        if self.outcome == "lost":
            raise TimeoutError
        return dict(status="applied")


def stage(engineering, workspace, policies, *, edit=True, empty=False, assemblies=(), serial_scope="test"):  # noqa: F811
    rows = [
        dict(
            BOMNO="ROOT",
            PARTNO="LEAF",
            BOMDESCRI="Root",
            ITEMNO=10,
            QTY=1.25,
            PART_ASSY="P",
            STAGEBIN="bin",
            KEYID="1" * 32,
        ),
        dict(BOMNO="ROOT", PARTNO="SUB", BOMDESCRI="Root", ITEMNO=20, QTY=-0.5, PART_ASSY="P", KEYID="2" * 32),
    ]
    route = dict(BOMNO="ROOT", COMMENT1="Cut", COMMENT3="Old note")
    publish(policies, quantity=2, native_rows=rows, routing=[route], captured_now=True, assemblies=assemblies)
    doc = detail(engineering, "ROOT")
    native = doc["source_routing"]
    notes = list(native["records"][0])
    notes[2] = "Approved note"
    body = change(doc, routing_edit=dict(expected_fingerprint=native["fingerprint"], slots=notes))
    if edit:
        body["lines"][0]["quantity"] = 3.25
        body["lines"].append(component("COMP", -0.75) | {"item_number": "30"})
    else:
        body = change(doc, header_comment="Reviewed same native design")
    if empty:
        body = change(doc, lines=[])
    assert engineering("save", body)[0] == 200
    q = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=doc["source_fingerprint"],
        effective_date="2025-01-01",
        serial_scope=serial_scope,
        reason="Checked practice BOM",
    )
    assert workspace("submit", write=True, **q)[0] == 200
    assert workspace("approve", write=True, **q)[0] == 200
    return q, rows, route


def test_signed_release_retry_capture_and_new_design(operations, engineering, workspace, policies):  # noqa: F811
    q, rows, route = stage(engineering, workspace, policies)
    assert workspace("release", write=True, **q) == (409, {"error": "bom_release_unavailable"})
    fake = NativeDouble()
    operations.bom_editor.release_writer = fake
    assert workspace("history", parent_part_number="ROOT", source_revision="R1")[1]["result"][
        "direct_release_available"
    ]
    with pytest.raises(Forbidden):
        workspace("release", write=True, sid=OPERATOR.sid, **q)
    assert not fake.calls
    fake.outcome = "lost"
    key = str(uuid4())

    def release(key):
        status, answer = workspace("release", write=True, key=key, **q)
        assert status == 200, answer
        return answer["result"]

    pending = release(key)
    assert pending["status"] == "not_confirmed" and fake.write_count == 1
    assert workspace("retire_bom", write=True, **q)[0] == 409
    fake.outcome = "mismatch"
    assert release(key)["status"] == "readback_mismatch"
    assert workspace("retire_bom", write=True, **q)[0] == 409
    fake.outcome = "pass"
    verified = release(key)
    assert verified["status"] == "verified" and verified["revision"] == 1
    assert UUID(verified["operation_id"]) == UUID(pending["operation_id"])
    assert fake.calls == ["apply", "recover", "inspect", "recover", "inspect"] and fake.write_count == 1
    assert release(str(uuid4())) == verified and fake.write_count == 1
    assert workspace("release", write=True, key=key, **(q | {"reason": "changed"}))[0] == 409
    assert fake.observed["rows"][0]["KEYID"] == "1" * 32 and fake.observed["rows"][0]["STAGEBIN"] == "bin"
    assert [r["BOMDESCRI"] for r in fake.observed["rows"]] == ["Root"] * 3
    assert fake.observed["rows"][1]["QTY"] == "-0.5000" and fake.observed["rows"][2]["QTY"] == "-0.7500"
    assert fake.observed["header"][:3] == ["Cut", "", "Approved note"]
    stale = detail(engineering, "ROOT")
    assert stale["native_release"] == dict(
        state="awaiting_capture", revision=1, revision_label="1", operation_id=pending["operation_id"]
    )
    assert engineering("save", change(stale)) == (409, {"error": "bom_capture_pending"})
    # Reacquire the actual native data independently. Issued revisions remain readable.
    next_rows = [{k: v for k, v in r.items() if v is not None} for r in fake.observed["rows"]]
    publish(
        policies, quantity=2, native_rows=next_rows, routing=[route | {"COMMENT3": "Approved note"}], captured_now=True
    )
    fresh = detail(engineering, "ROOT")
    assert fresh["native_release"]["state"] == "captured" and fresh["draft"]["revision"] == 1
    next_body = change(fresh)
    next_body["lines"] = [{k: r[k] for k in next_body["lines"][0]} for r in fresh["source_lines"]]
    next_body["lines"][0]["quantity"] = 4.25
    assert engineering("save", next_body)[1]["bom"]["draft"]["routing_edit"] is None
    nxt = q | {"source_fingerprint": fresh["source_fingerprint"], "expected_revision": 2}
    assert workspace("submit", write=True, **nxt)[0] == 200
    assert workspace("approve", write=True, **nxt)[0] == 200
    assert workspace("release", write=True, **nxt)[1]["result"]["status"] == "verified"
    assert fake.write_count == 2 and fake.observed["rows"][0]["QTY"] == "4.2500"


def test_external_change_and_duplicate_policy_do_not_write(operations, engineering, workspace, policies):  # noqa: F811
    q, _, _ = stage(engineering, workspace, policies)
    fake = NativeDouble()
    fake.outcome = "duplicate_part"
    operations.bom_editor.release_writer = fake
    result = workspace("release", write=True, **q)[1]["result"]
    assert result["warnings"] == ["duplicate_part"] and result["status"] == "conflict"
    assert fake.write_count == 0
    fake.outcome = "pass"
    # Native state differs from the retained acquisition between inspection and retry.
    fake.observed["rows"][0]["STAGEBIN"] = "New shop location"
    observed = workspace("release", write=True, **q)[1]["result"]
    assert observed["status"] == "conflict" and fake.write_count == 0 and "inspect" not in fake.calls


def test_non_system_aliases_are_rejected_before_touching_any_drive():
    for invalid in (
        r"L:\Practice",
        r"\\server\share\Practice",
        r"\\?\C:\Practice",
        r"C:\some\..\Practice",
        r"C:\PROGRA~1\Practice",
        r"C:\data\foo:stream",
        r"C:\data\NUL",
    ):
        with pytest.raises(ValueError):
            require_system_drive(invalid, "C:")
    require_system_drive(r"C:\ordinary\Practice", "C:")


def test_busy_retry_only_after_exact_prerelease_readback(operations, engineering, workspace, policies):  # noqa: F811
    q, _, _ = stage(engineering, workspace, policies)
    fake = NativeDouble()
    operations.bom_editor.release_writer = fake
    fake.outcome = "busy"
    first = workspace("release", write=True, **q)[1]["result"]
    assert first["status"] == "retryable" and fake.write_count == 0
    fake.outcome = "pass"
    retry = workspace("release", write=True, **q)[1]["result"]
    assert retry["status"] == "verified" and retry["operation_id"] == first["operation_id"]
    assert fake.calls == ["apply", "recover", "apply", "inspect"] and fake.write_count == 1


def test_reject_mapped_drive_before_any_filesystem_lookup(monkeypatch):
    import os
    from pathlib import Path

    from book_builder.service.bom_direct_transport import local_path

    if os.name != "nt":
        pytest.skip("Windows-specific volume classifier")

    def unexpected_stat(_path):
        pytest.fail("Must not open a non-system drive")

    monkeypatch.setattr(Path, "lstat", unexpected_stat)
    with pytest.raises(ValueError):
        local_path(Path("L:/unrelated-source"))


def test_enrollment_paths_reject_hardlinked_authority(tmp_path):
    import os

    from book_builder.service.bom_direct_transport import local_path

    if os.name != "nt":
        pytest.skip("Windows-specific file identity")
    original = tmp_path / "authority.json"
    original.write_text("fixture")
    alias = tmp_path / "alias.json"
    alias.hardlink_to(original)
    with pytest.raises(ValueError):
        local_path(original, file=True)


def test_unchanged_check_confirms_noop_release_after_actual_postrelease_observation(
    operations,
    engineering,
    workspace,
    policies,
    tmp_path,  # noqa: F811
):
    import json
    from datetime import UTC, datetime

    editor = operations.bom_editor
    editor.source_check_file = tmp_path / "source-check-status.json"
    q, _, _ = stage(engineering, workspace, policies, edit=False)
    editor.release_writer = NativeDouble()
    receipt = workspace("release", write=True, **q)[1]["result"]
    assert receipt["status"] == "verified"
    assert detail(engineering, "ROOT")["native_release"]["state"] == "awaiting_capture"
    with editor.store.transaction() as db:
        state = editor.store.state(db)
    editor.source_check_file.write_text(
        json.dumps(
            {
                "schema": "companion-source-check-status-1",
                "instanceId": str(editor.store.database.instance_id),
                "sourceInstanceId": str(editor.store.source_instance),
                "failedAtUtc": None,
                "lastSuccess": {
                    "generationId": state["active_generation"],
                    "cursor": str(state["cursor"]),
                    "checkedAtUtc": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                    "outcome": "unchanged",
                },
            }
        )
    )
    assert detail(engineering, "ROOT")["native_release"]["state"] == "captured"


def test_slow_native_inspect_outlives_runtime_idle_timeout_and_keeps_only_parent_locked(
    operations,
    engineering,
    workspace,
    policies,  # noqa: F811
):
    import time
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    q, _, _ = stage(engineering, workspace, policies)
    action_started, complete = Event(), Event()

    class SlowInspect(NativeDouble):
        def run(self, action, *args, **kwargs):
            if action == "inspect":
                action_started.set()
                assert complete.wait(20)
            return super().run(action, *args, **kwargs)

    fake = SlowInspect()
    operations.bom_editor.release_writer = fake
    with operations.bom_editor.store.transaction() as db:
        assert db.execute("SHOW idle_in_transaction_session_timeout").fetchone()[
            "idle_in_transaction_session_timeout"
        ] in {"5s", "5000ms"}
    with ThreadPoolExecutor(max_workers=1) as pool:
        job = pool.submit(workspace, "release", write=True, **q)
        try:
            assert action_started.wait(15)
            time.sleep(5.2)
            assert detail(engineering, "SUB")["parent_part_number"] == "SUB"
            assert workspace("retire_bom", write=True, **q)[0] == 409
        finally:
            complete.set()
        status, response = job.result(timeout=10)
    assert status == 200 and response["result"]["status"] == "verified" and fake.write_count == 1
    assert (
        workspace("history", parent_part_number="ROOT", source_revision="R1")[1]["result"]["active_approval"]["status"]
        == "verified"
    )


def test_zero_line_direct_release_preserves_exact_parent_routing(operations, engineering, workspace, policies):
    q, _, _ = stage(engineering, workspace, policies, empty=True)
    selection = {k: q[k] for k in ("parent_part_number", "source_revision", "expected_revision", "source_fingerprint")}
    assert workspace("release_file", **selection) == (400, {"error": "bom_native_export_unsupported"})
    target = NativeDouble()
    operations.bom_editor.release_writer = target
    result = workspace("release", write=True, **q)[1]["result"]
    assert result["status"] == "verified" and result["parents"] == ["ROOT"]
    assert target.write_count == 1 and target.observed["rows"] == []
    assert target.observed["kind"] == "P" and target.observed["revision"] == "R1"
    assert target.observed["header"][:3] == ["Cut", "", "Old note"]


@pytest.mark.parametrize("entry", ["editor", "bulk"])
def test_material_replacement_releases_entered_usage_in_stock_units(
    operations, engineering, workspace, policies, entry
):
    row = dict(
        BOMNO="ROOT",
        BOMDESCRI="Mount",
        ITEMNO=1,
        PARTNO="SUB",
        QTY=0.6,
        PART_ASSY="P",
        KEYID="a" * 32,
        STAGEBIN="west",
        REFDESMEMO="Cut per drawing",
    )
    publish(policies, quantity=0.6, native_rows=[row], stock_units={"LEAF": "SQFT"}, routing=[], captured_now=True)
    doc = detail(engineering, "ROOT")
    assert doc["source_lines"][0]["unit"] == "FT"
    candidate = change(doc)
    line = candidate["lines"][0]
    line.update(part_number="LEAF", quantity=0.095)
    candidate["unit_confirmations"] = {line["line_id"]: {"from_unit": "FT", "to_unit": "SQFT", "quantity": 0.095}}
    review = dict(effective_date="2025-01-01", reason="Replace flat stock with plate per drawing")
    if entry == "bulk":
        status, staged = workspace("stage", write=True, kind="replacement", parents=[candidate], **review)
        assert status == 200, staged
        result = workspace(
            "apply",
            write=True,
            proposal_id=staged["result"]["proposal_id"],
            reason=review["reason"],
            accept_warnings=True,
        )
    else:
        result = engineering("save", candidate)
    assert result[0] == 200, result
    saved = detail(engineering, "ROOT")["draft"]["lines"][0]
    assert (saved["part_number"], saved["quantity"], saved["unit"]) == ("LEAF", 0.095, "SQFT")

    request = dict(
        parent_part_number="ROOT",
        source_revision=doc["source_revision"],
        expected_revision=1,
        source_fingerprint=doc["source_fingerprint"],
        serial_scope="",
        **review,
    )
    assert workspace("submit", write=True, **request)[0] == 200
    assert workspace("approve", write=True, **request)[0] == 200
    adapter = NativeDouble()
    operations.bom_editor.release_writer = adapter
    assert workspace("release", write=True, **request)[1]["result"]["status"] == "verified"
    (written,) = adapter.observed["rows"]
    assert (written["PARTNO"], written["QTY"], written["ITEMNO"]) == ("LEAF", "0.0950", 1)
    assert (written["KEYID"], written["STAGEBIN"], written["REFDESMEMO"]) == ("a" * 32, "west", "Cut per drawing")


def test_one_native_release_repairs_only_an_explicitly_replaced_outlier(operations, engineering, workspace, policies):
    common = dict(BOMNO="ROOT", BOMDESCRI="Shop group", QTY=1, PART_ASSY="P")
    rows = [
        common | dict(ITEMNO=10, PARTNO="LEAF", KEYID="1" * 32, STAGEBIN="west"),
        common | dict(ITEMNO=20, PARTNO="SUB", KEYID="2" * 32, STAGEBIN="east"),
        common | dict(ITEMNO=30, PARTNO="COMP", KEYID="3" * 32, BOMDESCRI="Inventory group"),
    ]
    publish(policies, quantity=2, native_rows=rows, routing=[], captured_now=True)
    doc = detail(engineering, "ROOT")
    original = change(doc)["lines"]
    new = component("UTLN-TEST") | dict(item_number="40")
    assert engineering("save", change(doc, lines=[*original, new]))[0] == 200
    q = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=doc["source_fingerprint"],
        effective_date="2025-01-01",
        serial_scope="test",
        reason="Confirm one chosen native group",
    )
    assert workspace("submit", write=True, **q)[0] == 200
    assert workspace("approve", write=True, **q) == (409, {"error": "bom_native_group_ambiguous"})
    # Engineer explicitly removes only the outlier and adds a new occurrence of the same part/item.
    fixed = [*original[:2], original[2] | dict(line_id=uuid4().hex)]
    assert engineering("save", change(detail(engineering, "ROOT"), lines=fixed))[0] == 200
    q["expected_revision"] = 2
    assert workspace("submit", write=True, **q)[0] == 200
    assert workspace("approve", write=True, **q)[0] == 200
    target = NativeDouble()
    operations.bom_editor.release_writer = target
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "verified"
    actual = target.observed["rows"]
    assert [r["BOMDESCRI"] for r in actual] == ["Shop group"] * 3
    assert [(r["KEYID"], r["STAGEBIN"]) for r in actual[:2]] == [("1" * 32, "west"), ("2" * 32, "east")]
    assert actual[2]["KEYID"] not in {r["KEYID"] for r in rows} and actual[2]["ITEMNO"] == 30


def test_release_preexisting_submitted_blank_new_item_and_verify_saved_basis(
    operations, engineering, workspace, policies, monkeypatch
):
    import base64
    import csv
    import io

    from book_builder.service import bom_editor

    row = dict(
        BOMNO="ROOT",
        PARTNO="SUB",
        BOMDESCRI="Root",
        ITEMNO=9,
        QTY=2,
        PART_ASSY="P",
        STAGEBIN="retain",
        KEYID="a" * 32,
    )
    route = dict(BOMNO="ROOT", COMMENT1="Keep")
    publish(policies, quantity=2, native_rows=[row], routing=[route], captured_now=True)
    doc = detail(engineering, "ROOT")
    body = change(
        doc, routing_edit=dict(expected_fingerprint=doc["source_routing"]["fingerprint"], slots=["Test"] + [""] * 19)
    )
    body["lines"].append(component("COMP") | {"item_number": ""})
    # Save through the old service's behavior to reproduce an immutable pre-upgrade snapshot.
    with monkeypatch.context() as old:
        old.setattr(bom_editor, "fill_new_item_numbers", lambda lines, source: lines, raising=False)
        saved = engineering("save", body)[1]["bom"]["draft"]
    assert saved["lines"][-1]["item_number"] == ""
    q = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=doc["source_fingerprint"],
        effective_date="2025-01-01",
        serial_scope="",
        reason="Review",
    )
    assert workspace("submit", write=True, **q)[0] == 200
    selected = workspace("review_queue", stage="submitted")[1]["result"]["rows"][0]
    scope = dict(parent_part_number="ROOT", source_revision="R1", revision=1)
    displayed = workspace("review_detail", **scope)[1]["result"]["comparison"]["rows"]
    assert [(r["after"]["part_number"], r["after"]["item_number"]) for r in displayed] == [("COMP", "10")]
    assert detail(engineering, "ROOT")["draft"]["lines"][-1]["item_number"] == "10"
    editor = operations.bom_editor
    with editor.store.transaction() as db:
        stored = db.execute(
            "SELECT lines FROM companion_service.preliminary_bom_revisions WHERE parent_part_number='ROOT'"
        ).fetchall()
        assert len(stored) == 1 and stored[0]["lines"][-1]["item_number"] == ""
    basis = {k: q[k] for k in ("parent_part_number", "source_revision", "source_fingerprint", "expected_revision")}
    assert (
        workspace("duplicate", write=True, **basis, new_part_number="COPY", description="Copy legacy draft")[0] == 200
    )
    assert detail(engineering, "COPY")["draft"]["lines"][-1]["item_number"] == "10"
    editor.release_writer = fake = NativeDouble()
    q["submission_id"] = selected["submission_id"]
    assert workspace("approve", write=True, **q)[0] == 200
    history = workspace("history", parent_part_number="ROOT", source_revision="R1")[1]["result"]
    approval = next(e for e in history["rows"] if e["action"] == "approve")
    assert any("10" in item and "COMP" in item for item in approval["change_details"])
    result = workspace("release_file", **basis)[1]["result"]
    exported = list(csv.DictReader(io.StringIO(base64.b64decode(result["file_base64"]).decode("cp1252"))))
    assert [r["ITEMNO"] for r in exported] == ["9", "10"] and exported[0]["STAGEBIN"] == "retain"
    reply = workspace("release", write=True, **q)[1]["result"]
    assert reply["status"] == "verified" and workspace("release", write=True, **q)[1]["result"] == reply
    real = fake.observed["rows"]
    assert [r["ITEMNO"] for r in real] == [9, 10] and fake.write_count == 1
    assert real[0]["KEYID"] == "a" * 32 and fake.observed["header"][0] == "Test"
    publish(
        policies,
        quantity=2,
        native_rows=[{k: v for k, v in r.items() if v is not None} for r in real],
        routing=[route | {"COMMENT1": "Test"}],
        captured_now=True,
    )
    fresh = detail(engineering, "ROOT")
    assert fresh["native_release"]["state"] == "captured"
    newer = change(fresh)
    newer["lines"] = change(fresh | {"draft": None})["lines"] + [component("LEAF") | {"item_number": ""}]
    assert engineering("save", newer)[1]["bom"]["draft"]["lines"][-1]["item_number"] == "11"


def test_cannot_approve_a_blank_between_consecutive_retained_numbers(engineering, workspace, policies):
    base = dict(BOMNO="ROOT", BOMDESCRI="Root", QTY=1, PART_ASSY="P")
    rows = [base | dict(PARTNO="SUB", ITEMNO=9, KEYID="1" * 32), base | dict(PARTNO="LEAF", ITEMNO=10, KEYID="2" * 32)]
    publish(policies, quantity=2, native_rows=rows, routing=[])
    doc = detail(engineering, "ROOT")
    body = change(doc)
    body["lines"].insert(1, component("COMP") | {"item_number": ""})
    assert engineering("save", body)[0] == 200
    q = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=doc["source_fingerprint"],
        effective_date="2025-01-01",
        serial_scope="",
        reason="Check",
    )
    assert workspace("submit", write=True, **q)[0] == 200
    assert workspace("approve", write=True, **q) == (400, {"error": "bom_invalid_item_numbers"})
    queue = workspace("review_queue", stage="submitted")[1]["result"]
    assert queue["total"] == 1 and queue["approved_count"] == 0
