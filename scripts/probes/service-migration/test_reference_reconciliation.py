"""Missing originals and ambiguous retained work must stay visible in review."""

import copy

import pytest
from inventory_errors import InventoryError
from reference_reconciliation import review_references

from book_builder.retained_bytes import describe_bytes


def fixture():
    data = b"synthetic original document bytes"
    key = ["shared", "work_order_print_jobs", "1"]
    artifact = ["shared", "pdf", "packet-1"]
    capture = {
        "schema": "companion-reference-capture-1",
        "sources": {"shared": "read-view-1", "laptop": "read-view-2"},
        "records": [
            {
                "identity": key,
                "disposition": "archive-inactive",
                "pending": True,
                "provenance": "resolved",
                "references": [],
                "artifacts": [artifact],
            }
        ],
        "artifacts": [{"identity": artifact, "description": describe_bytes(data)}],
    }
    return capture, {tuple(artifact): data}


def reasons(result):
    return {item["reason"] for item in result["findings"]}


def test_same_legacy_key_in_two_sources_remains_separate_and_cannot_replay():
    capture, blobs = fixture()
    local = copy.deepcopy(capture["records"][0])
    local["identity"][0] = "laptop"
    local["artifacts"] = []
    capture["records"].append(local)
    before = copy.deepcopy((capture, blobs))
    result = review_references(capture, blobs)
    assert result["reviewPassed"]
    assert not result["automaticReplayAllowed"] and not result["transferReady"]
    assert (capture, blobs) == before


def test_missing_old_description_cannot_be_recreated_from_current_bytes():
    capture, blobs = fixture()
    capture["artifacts"][0]["description"] = None
    assert reasons(review_references(capture, blobs)) == {"original-description-absent"}


def test_missing_and_replaced_originals_remain_findings_even_for_archived_records():
    capture, blobs = fixture()
    assert reasons(review_references(capture, {})) == {"original-bytes-absent"}
    key = next(iter(blobs))
    blobs[key] = b"x" * len(blobs[key])
    assert reasons(review_references(capture, blobs)) == {"original-bytes-mismatch"}


def test_pending_work_needs_inactive_disposition_and_is_never_silently_completed():
    capture, blobs = fixture()
    capture["records"][0]["disposition"] = "retain-active"
    assert reasons(review_references(capture, blobs)) == {"pending-active-work"}
    capture["records"][0]["disposition"] = "retain-blocked"
    result = review_references(capture, blobs)
    assert result["reviewPassed"] and not result["automaticReplayAllowed"]
    assert capture["records"][0]["pending"]


def test_unresolved_purchase_origin_or_missing_peg_cannot_be_hidden_in_archive():
    capture, blobs = fixture()
    record = capture["records"][0]
    record.update(identity=["shared", "purchase_orders", "7"], provenance="unresolved")
    record["references"] = [["shared", "schedule_orders", "9"]]
    result = review_references(capture, blobs)
    assert reasons(result) == {"unresolved-provenance", "missing-references"}
    assert result["findings"][1]["reference"] == ["shared", "schedule_orders", "9"]


def test_active_work_cannot_reference_an_inactive_parent():
    capture, blobs = fixture()
    child = copy.deepcopy(capture["records"][0])
    child.update(identity=["shared", "work_order_items", "2"], disposition="retain-active", pending=False)
    child["references"] = [capture["records"][0]["identity"]]
    capture["records"].append(child)
    assert reasons(review_references(capture, blobs)) == {"active-reference-to-inactive-record"}


@pytest.mark.parametrize(
    "mutation,reason",
    [
        (lambda c: c.update(schema="newer-schema"), "unsupported"),
        (lambda c: c["records"].append(copy.deepcopy(c["records"][0])), "duplicate source-qualified"),
        (lambda c: c["records"][0].update(unknown="unclassified"), "unclassified"),
        (lambda c: c["records"][0].update(pending=1), "pending state"),
        (lambda c: c["records"][0].update(disposition="discard"), "disposition"),
        (lambda c: c["records"][0].update(identity=["unknown", "jobs", "1"]), "captured source"),
        (lambda c: c["records"][0]["artifacts"].append(c["artifacts"][0]["identity"]), "duplicate references"),
    ],
)
def test_unknown_or_ambiguous_capture_is_rejected(mutation, reason):
    capture, blobs = fixture()
    mutation(capture)
    with pytest.raises(InventoryError, match=reason):
        review_references(capture, blobs)


def test_undeclared_bytes_and_missing_artifact_binding_are_not_assumed_valid():
    capture, blobs = fixture()
    with pytest.raises(InventoryError, match="no declared artifact"):
        review_references(capture, {("laptop", "pdf", "unselected"): b"unselected"})
    capture["records"][0]["artifacts"] = [["shared", "pdf", "missing"]]
    assert reasons(review_references(capture, blobs)) == {"missing-artifacts"}


def test_read_view_and_retained_reference_changes_change_review_identity():
    capture, blobs = fixture()
    first = review_references(capture, blobs)
    capture["sources"]["shared"] = "later-read-view"
    second = review_references(capture, blobs)
    assert first["captureSha256"] != second["captureSha256"]
    capture["records"][0]["pending"] = False
    assert second["captureSha256"] != review_references(capture, blobs)["captureSha256"]


def test_byte_budget_applies_before_hashing(monkeypatch):
    import reference_reconciliation as module

    capture, blobs = fixture()
    monkeypatch.setattr(module, "MAX_ARTIFACT_BYTES", 1)
    monkeypatch.setattr(module, "matches_bytes", lambda *_: pytest.fail("must not hash"))
    with pytest.raises(InventoryError, match="byte inventory bound"):
        review_references(capture, blobs)


def test_same_integer_key_in_other_source_cannot_satisfy_a_missing_reference():
    capture, blobs = fixture()
    capture["records"][0]["references"] = [["laptop", "work_order_print_jobs", "1"]]
    assert reasons(review_references(capture, blobs)) == {"missing-references"}


@pytest.mark.parametrize("limit", ["MAX_RECORDS", "MAX_REFERENCES", "MAX_MANIFEST_BYTES"])
def test_selected_capture_limits_fail_without_a_partial_review(monkeypatch, limit):
    import reference_reconciliation as module

    capture, blobs = fixture()
    monkeypatch.setattr(module, limit, 0)
    with pytest.raises(InventoryError, match="bound exceeded"):
        review_references(capture, blobs)


def test_changed_or_invalid_description_is_not_accepted_as_original():
    capture, blobs = fixture()
    capture["artifacts"][0]["description"]["version"] = True
    assert reasons(review_references(capture, blobs)) == {"original-description-invalid"}


@pytest.mark.parametrize("case", ["text", "edges", "unknown-field", "nested"])
def test_oversized_capture_is_rejected_before_json_encoding(monkeypatch, case):
    import reference_reconciliation as module

    capture, blobs = fixture()
    if case == "text":
        capture["artifacts"][0]["description"]["metadata"] = "x" * (module.MAX_TEXT_CHARS + 1)
    elif case == "edges":
        capture["records"][0]["references"] = [["shared", "jobs", "1"]] * (module.MAX_REFERENCES + 1)
    elif case == "unknown-field":
        capture["records"][0]["extra"] = "x" * (module.MAX_TEXT_CHARS + 1)
    else:
        nested = []
        nested.append(nested)
        capture["artifacts"][0]["description"]["metadata"] = nested
    monkeypatch.setattr(module.json.JSONEncoder, "iterencode", lambda *_: pytest.fail("must not encode"))
    with pytest.raises(InventoryError):
        review_references(capture, blobs)


def test_streamed_hash_matches_canonical_json_and_stops_on_cumulative_budget(monkeypatch):
    import hashlib
    import json

    import reference_reconciliation as module

    capture, blobs = fixture()
    encoded = json.dumps(capture, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    assert review_references(capture, blobs)["captureSha256"] == hashlib.sha256(encoded).hexdigest()
    monkeypatch.setattr(module, "MAX_MANIFEST_BYTES", len(encoded) - 1)
    with pytest.raises(InventoryError, match="byte bound exceeded"):
        review_references(capture, blobs)
