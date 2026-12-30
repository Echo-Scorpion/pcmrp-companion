import json

import pytest
from history_archive import FIELDS, archive_history
from inventory_errors import InventoryError


def table(name, **values):
    return {
        "columns": FIELDS[name].split(),
        "rows": [dict.fromkeys(FIELDS[name].split()) | values],
    }


def archive(**tables):
    return {**dict.fromkeys(FIELDS), **tables}


def test_source_qualified_schedule_preserves_original_actor_and_unresolved_parent():
    schedules = table("schedule_orders", id=2, aerial_id="UNIT", parent_order_id=1)
    notes = table("schedule_order_notes", id=1, order_id=2, author="Legacy actor")
    captured = archive_history(
        "laptop",
        "view-1",
        archive(schedule_orders=schedules, schedule_order_notes=notes),
    )
    assert captured.findings == {"missing-history-links": 1}
    note = json.loads(captured.records["laptop", "schedule_order_notes", "1"])
    assert note["references"] == [["laptop", "schedule_orders", "2"]]
    assert note["values"]["author"] == "Legacy actor" and note["disposition"] == "archive-inactive"
    schedule = json.loads(captured.records["laptop", "schedule_orders", "2"])
    assert schedule["missingReferences"] == [["laptop", "schedule_orders", "1"]]
    receipt = json.loads(captured.records["laptop", "history_capture", "capture"])
    assert receipt["tables"]["report_schedules"] is None and receipt["automaticReplayAllowed"] is False


@pytest.mark.parametrize(
    ("publication", "disposition"),
    [
        ("new", "published-on-retained-replica"),
        ("old", "prior-publication-on-retained-replica"),
        ("unknown", "unresolved-publication"),
    ],
)
def test_pending_observations_retain_evidence_without_granting_replay(publication, disposition):
    batch = table(
        "inventory_observation_batches",
        batch_id="new",
        state="pending",
        origin_id="origin",
        replica_id="replica",
        prior_publication_id="old",
        changes_json="[]",
    )
    selected = archive(inventory_observation_batches=batch)
    snapshot = {
        "origin_id": "origin",
        "replica_id": "replica",
        "publication_id": publication,
    }
    captured = archive_history("store", "view", selected, snapshot=snapshot)
    value = json.loads(captured.records["store", "inventory_observation_batches", "new"])
    assert value["observationEvidence"] == disposition
    assert value["values"]["state"] == "pending" and value["disposition"] == "archive-inactive"


def test_unknown_fields_and_duplicate_source_keys_are_rejected():
    bad = {"columns": [*FIELDS["schedule_orders"].split(), "extra"], "rows": []}
    with pytest.raises(InventoryError, match="fields require review"):
        archive_history("store", "view", archive(schedule_orders=bad))
    repeated = table("schedule_orders", id=1)
    repeated["rows"].append(repeated["rows"][0].copy())
    with pytest.raises(InventoryError, match="Duplicate"):
        archive_history("store", "view", archive(schedule_orders=repeated))


def test_pending_initial_publication_distinguishes_absent_marker_from_absent_replica():
    batch = table(
        "inventory_observation_batches",
        batch_id="new",
        state="pending",
        origin_id="origin",
        replica_id="replica",
        changes_json="[]",
    )
    selected = archive(inventory_observation_batches=batch)
    snapshot = {"origin_id": "origin", "replica_id": "replica", "publication_id": None}
    identity = ("store", "inventory_observation_batches", "new")
    assert (
        json.loads(archive_history("store", "view", selected, snapshot=snapshot).records[identity])[
            "observationEvidence"
        ]
        == "prior-publication-on-retained-replica"
    )
    assert archive_history("store", "view", selected).findings == {"unresolved-observation-publication": 1}


def test_generic_job_cannot_be_archived_without_document_evidence():
    active = table("jobs", id=1, data='{"artifact":"retained.pdf"}')
    with pytest.raises(InventoryError, match="document and device reconciliation"):
        archive_history("store", "view", archive(jobs=active))


def test_bounded_cells_reject_excessive_history_text():
    note = table("schedule_order_notes", id=1, content="x" * 65_537)
    with pytest.raises(InventoryError, match="text limit"):
        archive_history("store", "view", archive(schedule_order_notes=note))
