"""The wire format describes a saved view. It never accepts qualification evidence."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service.skills_matrix_values import SkillsMatricesQuery, SkillsMatrixSave
from book_builder.service.skills_records import _targets
from book_builder.service.skills_values import SkillsFilter

SID = "S-1-5-21-1-2-3-1001"
ENTRY = {"employee_id": "E-10", "employee": "Sample", "station": "Bay 5", "shift": "Day"}
CONTEXT = {"expected_context": {"actor_sid": SID, "instance_id": "11111111-1111-4111-8111-111111111111"}}
GAUGE = dict(skill_id="GAUGE", skill="Check spacing", level=3)
MATRIX = dict(
    matrix_id="BAY-1",
    expected_version="0",
    name="First shift",
    supervisor_sid=SID,
    employees=["E-10"],
    skills=[GAUGE],
    levels=["Observe", "With help", "Independently", "Can train another person"],
)


@pytest.mark.parametrize(
    "change",
    [
        {"employees": []},
        {"employees": ["E-10", "E-10"]},
        {"employees": [f"E-{n}" for n in range(101)]},
        {"skills": []},
        {"skills": [GAUGE, GAUGE | {"level": 2}]},
        {"skills": [GAUGE | {"level": 5}]},
        {"skills": [GAUGE | {"level": True}]},
        {"skills": [GAUGE | {"achieved": 3}]},
        {"supervisor_sid": "Unknown"},
        {"second_supervisor_sid": "Unknown"},
        {"second_supervisor_sid": SID},
        {"clear_second_supervisor": True},
        {"levels": ["A", "B", "C"]},
        {"levels": ["A", "B", "C", " "]},
        {"levels": ["A", "B", "C", "c"]},
        {"archived": True},
        {"copied_from": {"matrix_id": "BAY-1", "version": "1"}},
        {"expected_version": "1", "copied_from": {"matrix_id": "OTHER", "version": "1"}},
    ],
)
def test_matrix_rejects_ambiguous_or_forged_selections(change):
    with pytest.raises(ValidationError):
        SkillsMatrixSave.model_validate_json(json.dumps(CONTEXT | MATRIX | change))


def test_optional_second_owner_is_explicit_and_leaves_single_owner_command_digests_alone():
    base = SkillsMatrixSave.model_validate_json(json.dumps(CONTEXT | MATRIX))
    assert "second_supervisor" not in base.model_dump_json()
    other = "S-1-5-21-1-2-3-1002"
    saved = SkillsMatrixSave.model_validate_json(json.dumps(CONTEXT | MATRIX | {"second_supervisor_sid": other}))
    assert saved.second_supervisor_sid == other
    edit = CONTEXT | MATRIX | {"expected_version": "1", "clear_second_supervisor": True}
    assert SkillsMatrixSave.model_validate_json(json.dumps(edit)).clear_second_supervisor
    with pytest.raises(ValidationError):
        SkillsMatrixSave.model_validate_json(json.dumps(edit | {"second_supervisor_sid": other}))


def test_matrix_adds_only_selected_unique_record_only_people():
    request = CONTEXT | MATRIX
    saved = SkillsMatrixSave.model_validate_json(json.dumps(request | {"new_people": [ENTRY]}))
    assert saved.new_people[0].employee_id == "E-10"
    for extra in (
        {"account_sid": SID},
        {"archived": True},
        {"employee_id": "ELSE"},
        {"expected_version": "1"},
        {"level": 4},
    ):
        with pytest.raises(ValidationError):
            SkillsMatrixSave.model_validate_json(json.dumps(request | {"new_people": [ENTRY | extra]}))
    for changes in ({"new_people": [ENTRY, ENTRY]}, {"expected_version": "1", "archived": True, "new_people": [ENTRY]}):
        with pytest.raises(ValidationError):
            SkillsMatrixSave.model_validate_json(json.dumps(request | changes))


def test_procedure_selection_stores_only_the_explicit_live_reference_not_any_claimed_status():
    req = CONTEXT | MATRIX | {"skills": [GAUGE | {"procedure_id": "INS-10"}]}
    assert SkillsMatrixSave.model_validate_json(json.dumps(req)).skills[0].procedure_id == "INS-10"
    for item in ({"procedure_id": "../X"}, {"procedure_revision": "1"}, {"tags": ["Bay 4"]}, {"approved": True}):
        with pytest.raises(ValidationError):
            SkillsMatrixSave.model_validate_json(json.dumps(req | {"skills": [GAUGE | item]}))


def test_code_and_version_pin_the_source_and_the_edits():
    ref = {"matrix_id": "ORIGINAL", "version": "2"}
    command = SkillsMatrixSave.model_validate_json(json.dumps(CONTEXT | MATRIX | {"copied_from": ref}))
    assert command.copied_from.version == "2"
    assert command.skills[0].level == 3
    for query in [
        {"version": "1"},
        {"matrix_id": "BAY-1", "edit": True, "version": "2"},
        {"matrix_id": "BAY-1", "offset": 12},
    ]:
        with pytest.raises(ValidationError):
            SkillsMatricesQuery.model_validate_json(json.dumps(CONTEXT | query))


@pytest.mark.parametrize("keys", [None, [], ["GAUGE", "CLIP"]])
def test_skill_selection_survives_a_second_page_in_both_views(keys, monkeypatch):
    query = SkillsFilter.model_validate_json(json.dumps(CONTEXT | {"procedure_id": "SOP-10"}))
    seen = []

    def read_page(_db, _actor, page, _role, **filters):
        seen.append((page.archived, page.offset, filters))
        return {"items": [(page.archived, page.offset)], "next_offset": 100 if page.offset == 0 else None}

    monkeypatch.setattr("book_builder.service.skills_records.coverage", read_page)
    fields = {} if keys is None else {"skill_ids": keys}
    expected = ((False, 0), (False, 100), (True, 0), (True, 100))
    assert _targets(None, None, None, None, query, include_archived=True, employee_ids=["E-10"], **fields) == expected
    assert [(archived, offset) for archived, offset, _ in seen] == list(expected)
    for _, _, filters in seen:
        assert filters["employee_ids"] == ["E-10"]
        assert filters["skill_ids"] == keys
        assert filters["procedure_id"] == "SOP-10"
