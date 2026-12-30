"""Contract checks for signed feedback controls without a database."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from book_builder.service import lean_instructions
from book_builder.service import sop_feedback_policy as rules
from book_builder.service.lean_values import LeanConflict, stored

CONTEXT = {"instance_id": "48bcde33-59d9-4829-8d7a-34d95d3801c6", "actor_sid": "S-1-5-21-1-2-3-9"}
CHANGE = dict(expected_context=CONTEXT, expected_revision="0", scope="future", enabled=False, note="Rollout")


def test_policy_controls_require_an_unambiguous_scope_and_no_identity_override():
    for fields in [
        {},
        {"scope": "procedure", "procedure_id": "INS-10"},
        {"scope": "all", "expected_total": 12},
        {"scope": "existing", "expected_total": 0},
    ]:
        assert stored(rules.SopFeedbackChange, CHANGE | fields).enabled is False
    for fields in [
        {"scope": "procedure"},
        {"scope": "existing"},
        {"scope": "all", "expected_total": -1},
        {"procedure_id": "INS-10"},
        {"expected_total": 0},
        {"enabled": 1},
        {"note": "  "},
        {"actor_sid": "other"},
        {"expected_revision": "01"},
    ]:
        with pytest.raises(ValidationError):
            stored(rules.SopFeedbackChange, CHANGE | fields)


def test_an_older_database_preserves_reader_behavior_but_cannot_claim_a_policy_change(monkeypatch):
    monkeypatch.setattr(rules, "has_sop_feedback", lambda _: False)
    db = Mock()
    assert rules.feedback_enabled(db, "INS-10")
    with pytest.raises(LeanConflict, match="sop_feedback_settings"):
        rules.configure(db, None, stored(rules.SopFeedbackChange, CHANGE))
    db.execute.assert_not_called()


def test_recheck_count_and_version_before_writing_any_part_of_a_batch(monkeypatch):
    db = Mock()
    state = {"revision": "3", "existing_total": 12, "future_enabled": True}
    monkeypatch.setattr(rules, "_settings", lambda *_: state)
    for version, total in [("2", 12), ("3", 11)]:
        body = CHANGE | dict(scope="existing", expected_revision=version, expected_total=total)
        with pytest.raises(LeanConflict, match="stale_lean"):
            rules.configure(db, None, stored(rules.SopFeedbackChange, body))
    db.execute.assert_not_called()


def test_an_old_sheet_or_an_open_form_cannot_submit_feedback_after_switch_off(monkeypatch):
    db = Mock()
    command = SimpleNamespace(procedure_id="INS-10", revision="2", action="feedback")
    selected = Mock()
    monkeypatch.setattr(lean_instructions, "_selected", selected)
    monkeypatch.setattr(lean_instructions, "feedback_enabled", lambda _, key: key != "INS-10")
    with pytest.raises(LeanConflict, match="sop_feedback_disabled"):
        lean_instructions.record(db, None, command)
    selected.assert_called_once_with(db, "INS-10", "2")
    db.execute.assert_not_called()
