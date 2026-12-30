"""Amending a roster or a subject never supplies someone else's observation."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service.skills_group_values import SkillsObservation, SkillsSessionQuery, SkillsSessionSave
from pilot_tests.test_skills_matrix_values import CONTEXT

SESSION = "S" + "A" * 24
SKILL = {"skill_id": "GAUGE", "skill": "Check the gauge"}
SOP = SKILL | {"procedure_id": "INS-10", "procedure_revision": "3"}
MANUAL = {"code": "DOC-1", "revision": "2", "sha256": "a" * 64}
CHANGE = CONTEXT | dict(
    session_id=SESSION,
    expected_version="0",
    expected_count=1,
    group={"group_id": "BENCH", "version": "1"},
    members=["E-12"],
    subjects=[SKILL],
    reason="Add practice on the bench.",
)


def _read(model, fields):
    return model.model_validate_json(json.dumps(fields))


@pytest.mark.parametrize(
    "change",
    [
        {"members": []},
        {"members": ["E-1", "E-1"]},
        {"members": [str(x) for x in range(101)]},
        {"subjects": []},
        {"subjects": [SKILL, SOP]},
        {"subjects": [SKILL | {"skill_id": str(x)} for x in range(31)]},
        {"reason": "  "},
        {"expected_count": 0},
        {"expected_count": True},
        {"expected_version": "-1"},
        {"session_id": "S/OTHER"},
        {"recorded_by": "a"},
        {"observed": True},
        {"level": 3},
        {"subjects": [SOP | {"level": 4}]},
        {"subjects": [SOP | {"manual": MANUAL}]},
        {"subjects": [SKILL | {"procedure_id": "INS-1"}]},
        {"subjects": [SKILL | {"procedure_revision": "2"}]},
    ],
)
def test_changes_never_accept_achievements_bad_links_or_duplicate_entries(change):
    with pytest.raises(ValidationError):
        _read(SkillsSessionSave, CHANGE | change)


def test_activity_types_and_single_session_previews_are_explicit():
    result = _read(
        SkillsSessionSave,
        CHANGE | {"subjects": [SOP, SKILL | {"skill_id": "HAND"}, SKILL | {"skill_id": "RULE", "manual": MANUAL}]},
    )
    assert result.subjects[0].procedure_revision == "3"
    assert result.subjects[1].procedure_id is None
    assert result.subjects[2].manual.code == "DOC-1"
    query = CONTEXT | {"group_id": "BENCH", "session_id": SESSION, "members": ["E-12"]}
    assert _read(SkillsSessionQuery, query).members == ("E-12",)
    for change in [{"session_id": None}, {"group_id": None}, {"members": ["E-1", "E-1"]}]:
        with pytest.raises(ValidationError):
            _read(SkillsSessionQuery, query | change)


def test_prior_observation_fingerprints_are_unmodified_until_a_session_is_edited():
    fields = CONTEXT | dict(
        session_id=SESSION,
        group=CHANGE["group"],
        employee_id="E-12",
        employee_version="1",
        expected_version="1",
        skill_id="GAUGE",
        observed=True,
        assessment=dict(
            kind="observed", trainer="River", assessed_on="2026-12-25", evidence="Reset the gauge", level=2
        ),
    )
    old = _read(SkillsObservation, fields).model_dump(mode="json")
    assert "session_version" not in old
    assert _read(SkillsObservation, fields | {"session_version": "3"}).model_dump(mode="json") == old | {
        "session_version": "3"
    }
