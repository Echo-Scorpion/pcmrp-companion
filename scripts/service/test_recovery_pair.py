"""An incompatible reader can undo a decision even when the restore lost no bytes."""

import json
from uuid import uuid4

import pytest
from recovery_pair import capture, select_reader

OLD, NEW = "A" * 64, "B" * 64
INSTANCE, SOURCE = uuid4(), uuid4()


def rows(*, updated=False, declined=False):
    tables = {
        "state": [
            json.dumps(
                {"instance_id": str(INSTANCE), "source_instance_id": str(SOURCE)}
            )
        ],
        "bom_workspace_commands": ['{"id":1}'],
        "bom_workspace_events": [],
        "bom_proposal_events": ['{"event":"applied"}'],
        "replay_guard": [
            json.dumps({"singleton": True, "latest_clock": 10, "clock_failed": False})
        ],
        "preliminary_bom_revisions": ['{"revision":1}'],
        "principals": ['{"employee":1}'],
        "user_settings": ['{"language":"de"}'],
        "service_audit": ["first"],
        "policy_audit": ["granted"],
        "agent_access_audit": ["approved"],
        "assertions": [],
    }
    if updated:
        tables["fresh_schema"] = ["migration"]
    if declined:
        tables["preliminary_bom_revisions"].append('{"revision":2}')
        tables["bom_workspace_events"].extend(["submitted", "declined"])
        tables["bom_workspace_commands"].append('{"id":2}')
    return tables


def choose(current, restored, manifest, *, before=None, migrated=None):
    return select_reader(
        baseline=capture(before or rows(), OLD),
        migrated=capture(migrated or rows(updated=True), NEW),
        stopped=capture(current, NEW),
        restored=capture(restored, manifest),
    )


def test_declined_save_can_only_reopen_on_compatible_reader():
    later = rows(updated=True, declined=True)
    with pytest.raises(ValueError):
        choose(later, later, OLD)
    with pytest.raises(ValueError):
        choose(later, rows(), OLD)
    assert choose(later, later, NEW) == NEW


def test_old_binary_only_receives_its_own_verified_image_before_new_writes():
    current = rows(updated=True)
    current["replay_guard"] = [
        '{"singleton":true,"latest_clock":11,"clock_failed":false}'
    ]
    current["service_audit"].append("reopen")
    assert choose(current, rows(), OLD) == OLD
    with pytest.raises(ValueError):
        choose(current, current, OLD)
    with pytest.raises(ValueError):
        choose(current, rows(), NEW)


@pytest.mark.parametrize(
    "table", ["principals", "user_settings", "bom_workspace_commands", "other"]
)
def test_same_count_edits_and_new_data_prevent_downgrade(table):
    changed = rows(updated=True)
    changed[table] = ["replacement"]
    with pytest.raises(ValueError):
        choose(changed, rows(), OLD)


@pytest.mark.parametrize("where", ["migrated", "stopped", "restored"])
def test_missing_or_overwritten_history_holds_both_paths(where):
    migrated = rows(updated=True)
    stopped = rows(updated=True, declined=True)
    restored = rows(updated=True, declined=True)
    target = {"migrated": migrated, "stopped": stopped, "restored": restored}[where]
    target["preliminary_bom_revisions"][0] = "overwritten"
    with pytest.raises(ValueError):
        choose(stopped, restored, NEW, migrated=migrated)


def test_reordered_rows_match_but_missing_duplicate_or_other_instance_does_not():
    stopped = rows(updated=True, declined=True)
    restored = rows(updated=True, declined=True)
    restored["bom_workspace_commands"].reverse()
    assert choose(stopped, restored, NEW) == NEW
    restored["bom_workspace_commands"].append('{"id":2}')
    with pytest.raises(ValueError):
        choose(stopped, restored, NEW)
    other = rows(updated=True, declined=True)
    other["state"] = [
        json.dumps({"instance_id": str(uuid4()), "source_instance_id": str(SOURCE)})
    ]
    with pytest.raises(ValueError):
        choose(stopped, other, NEW)


def test_no_fallback_when_backup_or_history_is_incomplete():
    for name in (
        "state",
        "preliminary_bom_revisions",
        "bom_workspace_events",
        "bom_workspace_commands",
        "bom_proposal_events",
        "replay_guard",
        "assertions",
    ):
        missing = rows()
        del missing[name]
        with pytest.raises(ValueError):
            capture(missing, OLD)
    with pytest.raises(ValueError):
        capture(rows(), "unreviewed")


def test_later_restore_requires_exact_bytes_for_every_table_even_transient_state():
    later = rows(updated=True, declined=True)
    for table in later:
        restored = rows(updated=True, declined=True)
        restored[table].append("extra")
        with pytest.raises(ValueError):
            choose(later, restored, NEW)


def test_a_late_decision_cannot_be_classified_as_part_of_migration():
    late = rows(updated=True, declined=True)
    with pytest.raises(ValueError):
        choose(late, rows(), OLD, migrated=late)


def test_new_audit_output_cannot_replace_the_original():
    changed = rows(updated=True)
    changed["service_audit"] = ["new"]
    with pytest.raises(ValueError):
        choose(changed, rows(), OLD)


def test_migration_must_preserve_closed_revision_and_prior_decisions():
    before = rows(declined=True)
    migrated = rows(updated=True, declined=True)
    migrated["bom_workspace_events"].pop()
    with pytest.raises(ValueError):
        choose(migrated, before, OLD, before=before, migrated=migrated)


def test_proposal_substitutions_cannot_turn_into_valid_history():
    changed = rows(updated=True)
    changed["bom_proposal_events"] = ['{"event":"replaced"}']
    with pytest.raises(ValueError):
        choose(changed, changed, NEW)
    with pytest.raises(ValueError):
        choose(changed, rows(), OLD, migrated=changed)


@pytest.mark.parametrize(
    "clock,failed", [(1, False), (11, True), (False, False), (float("inf"), False)]
)
def test_invalid_or_regressed_service_clock_holds_restore(clock, failed):
    changed = rows(updated=True)
    changed["replay_guard"] = [
        json.dumps({"singleton": True, "latest_clock": clock, "clock_failed": failed})
    ]
    with pytest.raises(ValueError):
        choose(changed, rows(), OLD)


def test_new_live_reservations_require_the_latest_image():
    changed = rows(updated=True)
    changed["assertions"].append('{"expires_at":15}')
    with pytest.raises(ValueError):
        choose(changed, rows(), OLD)
    assert choose(changed, changed, NEW) == NEW


@pytest.mark.parametrize("name", ["policy_audit", "agent_access_audit"])
def test_preserve_business_audit_when_switching_readers(name):
    current = rows(updated=True)
    current[name] = ["substituted"]
    with pytest.raises(ValueError):
        choose(current, current, NEW)
    current = rows(updated=True)
    current[name].append("changed")
    with pytest.raises(ValueError):
        choose(current, rows(), OLD)
    assert choose(current, current, NEW) == NEW


def test_reservations_cannot_become_part_of_the_migration():
    changed = rows(updated=True)
    changed["assertions"].append('{"expires_at":15}')
    with pytest.raises(ValueError):
        choose(changed, rows(), OLD, migrated=changed)
