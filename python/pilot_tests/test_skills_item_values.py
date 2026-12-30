"""Pure training-item boundaries. No file, service, database or outside source is used."""

import json
from datetime import date

import pytest
from pydantic import ValidationError

from book_builder.service.lean_skills import Assessment, SkillTarget, skill_gaps
from book_builder.service.skills_item_values import SkillsItemSave
from book_builder.service.skills_matrix_values import SkillsMatricesQuery
from book_builder.service.skills_values import SkillsItem

CONTEXT = {
    "expected_context": {"actor_sid": "S-1-5-21-1-2-3-1001", "instance_id": "11111111-1111-4111-8111-111111111111"}
}
ITEM = {"skill_id": "GAUGE", "skill": "Check spacing"}
MANUAL = {"code": "DRAW-12", "revision": "2", "sha256": "b" * 64}
PROC = {"procedure_id": "INS-10", "revision": "1"}
PREVIEW = "a" * 64


def _request(**changes):
    return SkillsItemSave.model_validate_json(json.dumps(CONTEXT | {"link": ITEM | changes, "preview": PREVIEW}))


@pytest.mark.parametrize(
    "change",
    [
        {},
        {"procedure": PROC, "manual": MANUAL},
        {"procedure": PROC, "previous_manual": MANUAL, "previous_procedure_id": "OTHER"},
        {"manual": MANUAL, "previous_manual": MANUAL},
        {"manual": MANUAL | {"sha256": "broken"}},
        {"manual": MANUAL | {"code": "../file"}},
        {"manual": MANUAL | {"revision": "0"}},
        {"manual": MANUAL | {"path": "local"}},
        {"manual": MANUAL, "level": 3},
        {"procedure": {"procedure_id": "INS-10"}},
    ],
)
def test_a_training_update_requires_one_distinct_reviewed_destination(change):
    with pytest.raises(ValidationError):
        _request(**change)


def test_an_item_preview_cannot_mix_other_drill_downs_or_accept_another_context():
    link = _request(manual=MANUAL).link.model_dump(mode="json")
    request = CONTEXT | {"link_preview": link}
    assert SkillsMatricesQuery.model_validate_json(json.dumps(request)).link_preview.manual.code == "DRAW-12"
    for change in (
        {"edit": True},
        {"matrix_id": "X"},
        {"training_items": True},
        {"dashboard": True},
        {"archived": True},
        {"offset": 12},
        {"search": "find"},
        {"analytics": True},
        {"item_kind": "other"},
    ):
        with pytest.raises(ValidationError):
            SkillsMatricesQuery.model_validate_json(json.dumps(request | change))


def test_original_training_is_not_relabelled_as_evidence_for_a_new_manual():
    target = SkillTarget(**ITEM, employee_id="E1", employee="Jules", shift="Day", station="Bench", level=3)
    today = date.today()
    assessed = Assessment(level=3, assessed_on=today, kind="observed", evidence="Checked spacer")
    assert "manual" not in target.model_dump() and "manual" not in assessed.model_dump()
    assert "manual" not in SkillsItem(**ITEM, material="Check spacing", level=2, check="self").model_dump()
    linked = target.model_copy(update={"manual": _request(manual=MANUAL).link.manual})
    assert skill_gaps(target, assessed, today, None, None) == ()
    assert skill_gaps(linked, assessed, today, None, None, manual_current=True) == ("reverify",)
    witnessed = assessed.model_copy(update={"manual": linked.manual})
    assert skill_gaps(linked, witnessed, today, None, None, manual_current=True) == ()
    assert skill_gaps(linked, witnessed, today, None, None) == ("unavailable",)
    assert skill_gaps(target, witnessed, today, None, None) == ("reverify",)
    for model in (target, assessed, SkillsItem(**ITEM, material="Check spacing", level=2, check="self")):
        with pytest.raises(ValidationError):
            type(model).model_validate_json(
                json.dumps(model.model_dump(mode="json") | {"manual": MANUAL, "procedure_id": "X"})
            )
