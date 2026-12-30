"""These synthetic assessments never need a workstation, a QR scan or a database."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service import skills_witness
from book_builder.service.lean_skills import RecordAssessment
from book_builder.service.skills_group_values import SkillsObservation
from book_builder.service.skills_witness_values import SkillsPair, SkillsSign, SkillsWitnessQuery
from pilot_tests.test_skills_evidence_values import ASSESSMENT, CONTEXT, KEY, parse
from pilot_tests.test_sop_capture_values import HASH, PAIR, TICKET

DRAFT = CONTEXT | KEY | dict(assessment=ASSESSMENT)
PAIR_OPEN = dict(action="open", record=DRAFT, pair_id=PAIR, ticket_sha256=HASH)
BOTH = dict(trainer=dict(name="Demo trainer"), operator=dict(name="Demo operator"))


@pytest.mark.parametrize("group", [False, True])
def test_private_details_bind_the_review_without_entering_phone_staging(group, monkeypatch):
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://staff.test")
    extra = dict(
        group=dict(group_id="CLASS", version="3"),
        session_id="S" + "A" * 24,
        session_version="2",
        employee_version="5",
        observed=True,
    )
    fields = KEY | extra if group else KEY
    model = SkillsObservation if group else RecordAssessment
    private = dict(
        evidence="Private evidence", trainer="Private assessor", notes="Private notes", activity_details="Private work"
    )
    for level in range(5):
        assessment = ASSESSMENT | private | dict(level=level, kind="observed" if group else "certificate")
        original = parse(model, **fields, assessment=assessment)
        staged = skills_witness._projection(original)
        assert "Private" not in json.dumps(staged)
        assert not {"notes", "activity_details", "original", "certificate", "signatures"} & staged["assessment"].keys()
        assert "upload_id" not in staged
        assert staged["assessment"]["evidence"] == "Withheld"
        reopened = model.model_validate_json(json.dumps(staged))
        assert reopened.assessment.level == level
        assert all(staged[key] == value for key, value in fields.items())
        for key in private:
            changed = parse(model, **fields, assessment=assessment | {key: "Private replacement"})
            assert skills_witness._binding(changed) != skills_witness._binding(original)
            assert skills_witness._projection(changed) == staged


def test_only_complete_fresh_pairs_are_valid_and_old_assessment_hashes_stay_unchanged():
    old = RecordAssessment.model_validate_json(json.dumps(DRAFT))
    assert "witness_pair_id" not in old.model_dump()
    assert parse(RecordAssessment, **KEY, assessment=ASSESSMENT, witness_pair_id=PAIR).witness_pair_id == PAIR
    with pytest.raises(ValidationError):
        parse(RecordAssessment, **KEY, assessment=ASSESSMENT | dict(signatures=BOTH), witness_pair_id=PAIR)
    assert parse(SkillsWitnessQuery, record=DRAFT).record == old
    assert parse(SkillsPair, **PAIR_OPEN).action == "open"
    assert parse(SkillsPair, action="close", pair_id=PAIR).action == "close"
    for wrong in (dict(action="close"), dict(pair_id="C" + "9" * 24), dict(record=None), dict(ticket_sha256=None)):
        with pytest.raises(ValidationError):
            parse(SkillsPair, **(PAIR_OPEN | wrong))
    for change in (
        dict(witness_pair_id=PAIR),
        dict(assessment=ASSESSMENT | dict(signatures=BOTH)),
        dict(expected_context=CONTEXT["expected_context"] | dict(actor_sid="S-1-5-21-1-2-3-1088")),
    ):
        with pytest.raises(ValidationError):
            parse(SkillsWitnessQuery, record=DRAFT | change)


def test_phone_submits_one_pair_no_grades_or_partial_marks():
    marks = {name: item | dict(ink=[[[0, 0], [index, 9]]]) for index, (name, item) in enumerate(BOTH.items(), 1)}
    command = dict(ticket=TICKET, signatures=marks, confirmed=True)
    assert TICKET not in repr(parse(SkillsSign, **command))
    assert parse(SkillsSign, **command).signatures.operator.name == "Demo operator"
    mark = dict(name="Assistant", ink=[[[0, 0], [25, 12]]])
    for change in (
        dict(level=4),
        dict(signatures=BOTH),
        dict(signatures=marks | dict(trainer=BOTH["trainer"])),
        dict(signatures=marks | dict(operator=BOTH["operator"])),
        dict(confirmed=False),
        dict(confirmed=1),
        dict(operator="Alex"),
        dict(signatures={"operator": BOTH["operator"]}),
        dict(signatures={"operator": mark, "trainer": mark}),
        dict(signatures=BOTH | dict(trainer=dict(name=" "))),
    ):
        with pytest.raises(ValidationError):
            parse(SkillsSign, **(command | change))
