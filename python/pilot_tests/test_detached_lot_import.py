"""Offline owner review through the enrolled practice lot lookup, with no live services."""

import json
import os
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from pilot_tests.test_inventory_lot_trace import trace

from book_builder.bridge_assertions import Actor
from book_builder.service import practice_lot_import as cli
from book_builder.service import practice_lots, practice_operator
from book_builder.service.api import InventoryOperations
from book_builder.service.store import Forbidden

SID = "S-1-5-21-25-26-27-28"
INSTANCE = UUID("00000000-1234-4321-8888-000000000001")
SOURCE = UUID("00000000-1234-4321-8888-000000000002")
GENERATION = "a" * 64


@pytest.fixture
def preview(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(practice_operator, "current_sid", lambda: SID)
    if os.name != "nt":
        monkeypatch.setattr(practice_lots, "local_path", lambda path, **_: path.resolve(strict=True))
    home = tmp_path / "PCMRPCompanion/Rehearsals/Companion-Preview/Home"
    backend = home / "PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough/backend"
    backend.mkdir(parents=True)
    (backend / "operator.sid").write_text(SID)
    (backend / "instance.id").write_text(str(INSTANCE))
    manifest = {
        "schema": "companion-practice-documents-1",
        "instance_id": str(INSTANCE),
        "source_instance_id": str(SOURCE),
        "files": [{"name": "synthetic"}],
    }
    (backend / "practice-documents.json").write_text(json.dumps(manifest))
    (backend / "practice-documents.signed.json").write_text("synthetic marker")
    status = {
        "schema": "companion-source-check-status-1",
        "instanceId": str(INSTANCE),
        "sourceInstanceId": str(SOURCE),
        "failedAtUtc": None,
        "lastSuccess": {
            "generationId": GENERATION,
            "cursor": "1",
            "outcome": "published",
            "checkedAtUtc": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
    }
    check = backend / "last-source-check.json"
    check.write_text(json.dumps(status))
    candidate = home / "LotReview.input.json"
    candidate.write_text(json.dumps(trace()))

    def run(*args, code=0):
        result = cli.main(list(args))
        output = capsys.readouterr().out
        assert result == code, output
        return json.loads(output)

    reader = practice_lots.PracticeLotReader(home, INSTANCE, SOURCE, SID)
    return SimpleNamespace(
        run=run,
        home=home,
        backend=backend,
        candidate=candidate,
        reader=reader,
        retained=home / "LotReview.approved",
        status=status,
        check=check,
    )


def search(preview, *, lot="Batch-7", part="COMP", purchasing=True, generation=GENERATION):
    # The real route validates context, current permission and generation before accessing evidence.
    def execute(statement, params):
        assert "companion_service.principals" in statement and params == (SID,)
        return SimpleNamespace(fetchone=lambda: {"role": "Operator", "enabled": True, "purchasing": purchasing})

    store = SimpleNamespace(
        transaction=lambda: nullcontext(SimpleNamespace(execute=execute)),
        state=lambda _: {"active_generation": GENERATION, "policy_revision": 1},
    )
    ops = InventoryOperations.__new__(InventoryOperations)
    ops.admission = SimpleNamespace(instance_id=INSTANCE, admit=lambda *_: Actor(SID, uuid4()))
    ops.users = SimpleNamespace(store=store)
    ops.practice_lots = preview.reader
    ops.source_instance = SOURCE
    body = {
        "generation_id": generation,
        "policy_revision": "1",
        "part_number": part,
        "lot": lot,
        "expected_context": {"instance_id": str(INSTANCE), "actor_sid": SID},
    }
    request = SimpleNamespace(path="/inventory/lot-trace", body=json.dumps(body).encode())
    return ops.execute("synthetic", request)


def test_owner_preview_approval_and_replay_use_the_same_exact_lot_lookup(preview):
    assert preview.run("status")["generation_id"] == GENERATION
    assert search(preview)[1]["trace"] is None
    review = preview.run("preview")
    assert review["source_reference"] == trace()["source_reference"]
    assert review["receipts"] == trace()["receipts"]
    assert review["issues"] == trace()["issues"]
    assert review["confirmed_issue_ids"] == ["I1", "I2"]
    assert review["gaps"] == [] and review["blockers"] == []
    assert not preview.retained.exists()
    assert search(preview)[1]["trace"] is None
    approved = preview.run("approve", review["review_id"])
    assert approved["result"] == "retained"
    original = preview.retained.read_bytes()
    assert preview.run("approve", review["review_id"])["result"] == "unchanged"
    assert preview.retained.read_bytes() == original
    status, body = search(preview)
    assert status == 200
    assert body["trace"]["confirmed"] == trace()["issues"]
    assert body["trace"]["receipts"] == trace()["receipts"]
    assert search(preview, part="OTHER")[1]["trace"] is None
    assert not search(preview, lot="batch-7")[1]["trace"]["confirmed"]


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"unit": "BOX"}, "unit_mismatch"),
        ({"lot": "batch-7"}, "lot_mismatch"),
        ({"quantity": "3.000001"}, "excess_quantity"),
        ({"issue_id": "I2"}, "duplicate_identity"),
        ({"lot": None, "receipt_id": None}, "untraceable_issue"),
    ],
)
def test_discrepancy_cannot_be_overridden_or_hidden(preview, change, reason):
    facts = trace()
    facts["issues"][0].update(change)
    preview.candidate.write_text(json.dumps(facts))
    report = preview.run("preview")
    assert reason in report["blockers"]
    assert report["review_id"] is None
    assert not report["confirmed_issue_ids"]
    forged = preview.reader.review_id(preview.candidate.read_bytes())
    assert preview.run("approve", forged, "--keep-gaps", code=1)["error"] == "blocked"
    assert not preview.retained.exists()
    assert search(preview)[1]["trace"] is None


def test_duplicate_unissued_receiver_or_no_receipts_still_blocks(preview):
    facts = trace()
    facts["issues"] = []
    facts["receipts"].append({**facts["receipts"][0], "receipt_id": "R2"})
    preview.candidate.write_text(json.dumps(facts))
    assert "duplicate_identity" in preview.run("preview")["blockers"]
    facts["receipts"] = []
    preview.candidate.write_text(json.dumps(facts))
    assert "receipt_required" in preview.run("preview")["blockers"]


def test_explicit_gaps_survive_owner_acknowledgement_and_cannot_confirm_a_job(preview):
    facts = trace()
    issue = facts["issues"][0]
    facts["issues"].extend(
        [
            {**issue, "issue_id": "I3", "receipt_id": None, "job": "WO-3"},
            {**issue, "issue_id": "I4", "lot": None, "quantity": "1", "job": "WO-4"},
            {**issue, "issue_id": "I5", "state": "reversed", "job": "WO-5"},
        ]
    )
    preview.candidate.write_text(json.dumps(facts))
    review = preview.run("preview")
    assert review["confirmed_issue_ids"] == ["I1", "I2"]
    assert review["gaps"] == [
        {"issue_id": "I3", "reason": "receipt_missing"},
        {"issue_id": "I4", "reason": "lot_mismatch"},
        {"issue_id": "I5", "reason": "issue_reversed"},
    ]
    assert preview.run("approve", review["review_id"], code=1)["error"] == "review_gaps"
    assert not preview.retained.exists()
    preview.run("approve", review["review_id"], "--keep-gaps")
    result = search(preview)[1]["trace"]
    assert result["gaps"] == review["gaps"]
    assert [row["job"] for row in result["confirmed"]] == ["WO-1", "WO-2"]


def test_unaccepted_receipt_shows_evidence_without_confirming_consumption(preview):
    facts = trace()
    facts["receipts"][0]["state"] = "held"
    preview.candidate.write_text(json.dumps(facts))
    review = preview.run("preview")
    assert not review["confirmed_issue_ids"]
    assert {gap["reason"] for gap in review["gaps"]} == {"receipt_not_accepted"}
    preview.run("approve", review["review_id"], "--keep-gaps")
    result = search(preview)[1]["trace"]
    assert result["receipts"] == facts["receipts"]
    assert not result["confirmed"] and len(result["gaps"]) == 2


def test_exact_input_capture_and_original_operator_are_required_pre_and_post_review(preview, monkeypatch):
    token = preview.run("preview")["review_id"]
    original = preview.candidate.read_bytes()
    preview.candidate.write_bytes(original + b" ")
    assert preview.run("approve", token, code=1)["error"] == "changed"
    assert not preview.retained.exists()
    preview.candidate.write_bytes(original)
    preview.status["lastSuccess"]["generationId"] = "b" * 64
    preview.check.write_text(json.dumps(preview.status))
    assert preview.run("approve", token, code=1)["error"] == "changed"
    assert not preview.retained.exists()
    preview.status["lastSuccess"]["generationId"] = GENERATION
    preview.check.write_text(json.dumps(preview.status))
    preview.run("approve", token)
    monkeypatch.setattr(practice_operator, "current_sid", lambda: SID + "1")
    assert preview.run("status", code=1)["error"] == "unavailable"
    (preview.backend / "operator.sid").write_text(SID + "1")
    assert search(preview)[1]["trace"] is None
    assert preview.run("status")["retained"]["state"] == "invalid"
    assert preview.run("approve", token, code=1)["error"] == "changed"


def test_failed_stale_and_different_capture_never_display_or_replace_an_old_review(preview):
    review = preview.run("preview")
    preview.run("approve", review["review_id"])
    original = preview.retained.read_bytes()
    preview.status["failedAtUtc"] = preview.status["lastSuccess"]["checkedAtUtc"]
    preview.check.write_text(json.dumps(preview.status))
    assert search(preview)[1]["trace"] is None
    assert preview.run("status")["generation_id"] is None
    preview.status["failedAtUtc"] = None
    preview.status["lastSuccess"]["generationId"] = "b" * 64
    preview.check.write_text(json.dumps(preview.status))
    assert search(preview)[1]["trace"] is None
    preview.candidate.write_text(json.dumps(trace("b" * 64)))
    changed = preview.run("preview")
    assert changed["retained"]["state"] == "different_capture"
    assert preview.run("approve", changed["review_id"], code=1)["error"] == "occupied"
    assert preview.retained.read_bytes() == original


def test_one_record_no_implicit_replacement_and_exact_retirement(preview):
    preview.run("approve", preview.run("preview")["review_id"])
    retained = preview.run("status")["retained"]
    assert retained["state"] == "available" and retained["part_number"] == "COMP"
    preview.candidate.write_bytes(preview.candidate.read_bytes().replace(b"WO-2", b"WO-OTHER"))
    token = preview.run("preview")["review_id"]
    assert preview.run("approve", token, code=1)["error"] == "occupied"
    assert preview.run("retire", token, code=1)["error"] == "changed"
    assert search(preview)[1]["trace"]["confirmed"][1]["job"] == "WO-2"
    assert preview.run("retire", retained["record_id"])["result"] == "retired"
    assert preview.run("status")["retained"] is None
    assert search(preview)[1]["trace"] is None
    preview.run("approve", token)
    assert preview.run("retire", retained["record_id"], code=1)["error"] == "changed"
    assert search(preview)[1]["trace"]["confirmed"][1]["job"] == "WO-OTHER"


def test_expiry_cannot_be_extended_by_retry_and_retirement_does_not_need_a_current_capture(preview, monkeypatch):
    token = preview.run("preview")["review_id"]
    preview.run("approve", token)
    retained = preview.run("status")["retained"]
    expired = datetime.fromisoformat(retained["approved_utc"]) + timedelta(hours=24)
    assert datetime.fromisoformat(retained["expires_utc"]) == expired
    monkeypatch.setattr(practice_lots, "now", lambda: expired)
    assert search(preview)[1]["trace"] is None
    preview.status["lastSuccess"]["checkedAtUtc"] = expired.isoformat().replace("+00:00", "Z")
    preview.check.write_text(json.dumps(preview.status))
    assert preview.run("status")["retained"]["state"] == "expired"
    assert preview.run("approve", token, code=1)["error"] == "expired"
    assert search(preview)[1]["trace"] is None
    preview.check.unlink()
    assert preview.run("status")["generation_id"] is None
    preview.run("retire", retained["record_id"])
    assert not preview.retained.exists()


def test_corrupt_bytes_fail_closed_and_purchasing_is_checked_before_any_read(preview, monkeypatch):
    preview.run("approve", preview.run("preview")["review_id"])
    preview.retained.write_bytes(preview.retained.read_bytes().replace(b"WO-2", b"WO-X"))
    assert preview.run("status")["retained"]["state"] == "invalid"
    assert search(preview)[1]["trace"] is None
    monkeypatch.setattr(practice_lots.PracticeLotReader, "lookup", lambda *_: pytest.fail("Unauthorized read"))
    with pytest.raises(Forbidden):
        search(preview, purchasing=False)
    assert search(preview, generation="b" * 64) == (409, {"error": "stale_inventory"})


def test_candidate_validation_reports_fields_without_disclosing_rejected_values(preview):
    facts = trace()
    facts["issues"][1]["quantity"] = "hidden rejection value"
    preview.candidate.write_text(json.dumps(facts))
    rejection = preview.run("preview", code=1)
    assert rejection["error"] == "invalid_export"
    assert rejection["fields"] == [["issues", 1, "quantity"]]
    assert "hidden rejection" not in json.dumps(rejection)
    preview.candidate.write_bytes(b'{"part_number":"A","part_number":"B"}')
    assert preview.run("preview", code=1)["error"] == "invalid_export"
    preview.candidate.write_bytes(b"x" * (1024 * 1024 + 1))
    assert preview.run("preview", code=1)["error"] == "invalid_export"
    assert not preview.retained.exists()


def test_export_cannot_hide_conflicting_units_or_quantities_behind_missing_lot(preview):
    for change, reason in (({"unit": "BOX"}, "unit_mismatch"), ({"quantity": "6"}, "excess_quantity")):
        facts = trace()
        facts["issues"] = [{**facts["issues"][0], "lot": None, **change}]
        preview.candidate.write_text(json.dumps(facts))
        review = preview.run("preview")
        assert reason in review["blockers"] and review["review_id"] is None


def test_interrupted_or_busy_approval_cannot_replace_or_publish_partial_evidence(preview, monkeypatch):
    token = preview.run("preview")["review_id"]
    lock = preview.home / "LotReview.lock"
    lock.write_bytes(b"1")
    assert preview.run("approve", token, code=1)["error"] == "busy"
    assert lock.read_bytes() == b"1"
    lock.unlink()
    write_new = cli.write_new

    def change_at_publication(path, content):
        write_new(path, content)
        if path.name == "LotReview.pending":
            assert search(preview)[1]["trace"] is None
            preview.check.unlink()

    monkeypatch.setattr(cli, "write_new", change_at_publication)
    assert preview.run("approve", token, code=1)["error"] == "changed"
    assert not preview.retained.exists() and not (preview.home / "LotReview.pending").exists()
    assert not lock.exists()
    preview.check.write_text(json.dumps(preview.status))
    monkeypatch.setattr(cli, "write_new", write_new)
    assert preview.run("approve", token)["result"] == "retained"


def test_no_redirected_input_or_unexpected_manifest(preview):
    other = preview.home / "copy"
    os.link(preview.candidate, other)
    assert preview.run("preview", code=1)["error"] == "invalid_export"
    other.unlink()
    manifest = preview.backend / "practice-documents.json"
    fields = json.loads(manifest.read_bytes())
    fields["source_instance_id"] = 12
    manifest.write_text(json.dumps(fields))
    assert preview.run("preview", code=1)["error"] == "unavailable"
    assert not preview.retained.exists()
