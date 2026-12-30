"""Independent procedure links on synthetic Kanban cards."""

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_links import changed_links
from book_builder.service.lean_kanban import KanbanCard
from book_builder.service.lean_values import stored
from pilot_tests.test_kanban_integration import demo_card


def test_a_second_sop_is_distinct_and_cannot_replace_the_first_code_or_legacy_command():
    legacy = demo_card() | {"procedure_id": "CHECK"}
    assert "second_procedure_id" not in stored(KanbanCard, legacy).model_dump()
    design = legacy["design"] | {"qr_target": "procedure2"}
    current = legacy | {"second_procedure_id": "MOVE", "design": design}
    assert stored(KanbanCard, current).second_procedure_id == "MOVE"
    for invalid in ({"procedure_id": None}, {"second_procedure_id": "CHECK"}, {"second_procedure_id": None}):
        with pytest.raises(ValidationError):
            stored(KanbanCard, current | invalid)


def test_current_version_restore_and_first_use_of_each_print_action_are_authorized_independently():
    base = {"procedure_id": "MOVE", "second_procedure_id": "PACK", "qr_target": "procedure", "retired": False}
    assert changed_links(None, "MOVE", "PACK", False, "refill") == {"MOVE", "PACK"}
    assert changed_links(base, "MOVE", "PACK", False, "procedure") == set()
    assert changed_links(base, "MOVE", "PACK", False, "procedure2") == {"PACK"}
    assert changed_links(base, "CUT", "PACK", False, "refill") == {"CUT"}
    assert changed_links(base, "MOVE", "SHIP", False, "refill") == {"SHIP"}
    assert changed_links(base, "PACK", "MOVE", False, "procedure") == {"PACK", "MOVE"}
    assert changed_links(base | {"retired": True}, "MOVE", "PACK", False, "refill") == {"MOVE", "PACK"}
    assert changed_links(base, "MOVE", None, True, "refill") == set()
