"""Closed request contracts. No fixture data or files leave this process."""

import json
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.lean_skills import RecordAssessment, SaveSkillTarget, SkillHistoryQuery
from book_builder.service.skills_evidence_values import SkillsFileQuery, SkillsUpload
from book_builder.service.skills_matrix_values import SkillsMatricesQuery
from book_builder.service.skills_values import SkillsAssign, SkillsCourseSave, SkillsPeopleSave

ACTOR = "S-1-5-21-1-2-3-1001"
CONTEXT = dict(expected_context=dict(actor_sid=ACTOR, instance_id=str(uuid4())))
KEY = dict(employee_id="E1", skill_id="LIFT", expected_version="1")
TEST_FILE = dict(sha256="a" * 64, byte_length=3, media_type="application/pdf")
ASSESSMENT = dict(level=3, assessed_on="2026-01-01", kind="certificate", evidence="Forklift permit")
PERSON = dict(employee_id="E1", employee="Casey", shift="Day", station="Stores", expected_version="0")


def parse(model, **fields):
    return model.model_validate_json(json.dumps(CONTEXT | fields))


def test_existing_assessment_pdf_opt_in_preserves_old_uploads_and_requires_the_exact_last_part():
    base = dict(**KEY, upload_id=str(uuid4()), file=TEST_FILE, offset=0, data_base64="YWJj")
    assert "assessment_version" not in parse(SkillsUpload, **base).model_dump()
    current = base | dict(expected_version="3", assessment_version="2")
    assert parse(SkillsUpload, **current).assessment_version == "2"
    for change in (
        dict(assessment_version="4"),
        dict(assessment_version="0"),
        dict(file=TEST_FILE | dict(media_type="image/png")),
        dict(file=TEST_FILE | dict(byte_length=184321), data_base64="YWJj" * 61440),
    ):
        with pytest.raises(ValidationError):
            parse(SkillsUpload, **(current | change))


def test_single_evidence_read_cannot_be_mixed_with_history_paging():
    person = dict(employee_id="E-1", skill_id="CAL")
    assert "version" not in parse(SkillHistoryQuery, **person).model_dump()
    assert parse(SkillHistoryQuery, **person, version="7").version == "7"
    for fields in (dict(version="0"), dict(version="1", offset=1), dict(version=-1)):
        with pytest.raises(ValidationError):
            parse(SkillHistoryQuery, **person, **fields)


def test_missing_optional_fields_preserve_the_prior_command_fingerprints():
    command = parse(RecordAssessment, **KEY, assessment=ASSESSMENT)
    assert "certificate" not in command.assessment.model_dump(exclude={"kind"})
    assert "signatures" not in command.assessment.model_dump()
    assert "upload_id" not in command.model_dump()
    person = parse(SkillsPeopleSave, people=[PERSON])
    assert set(person.people[0].model_dump()) == {*PERSON, "archived", "account_sid"}


def test_trainee_picture_requires_an_explicit_choice_and_preserves_older_course_digests():
    item = dict(skill_id="LIFT", skill="Lift", material="Review the permit.", level=1, check="self")
    course = dict(
        course_id="BAY",
        title="Induction",
        minutes=15,
        description="Review the permit.",
        sections=[dict(title="Getting started", items=[item])],
        require_photo=True,
    )

    def command(**changes):
        return parse(SkillsCourseSave, expected_version="0", course=course | changes).model_dump(mode="json")

    assert "trainee_photo" not in command()["course"]
    assert command(trainee_photo=False) == command()
    assert command(trainee_photo=True)["course"]["trainee_photo"] is True
    for changes in (dict(require_photo=False, trainee_photo=True), dict(trainee_photo=1)):
        with pytest.raises(ValidationError):
            command(**changes)


@pytest.mark.parametrize(
    "change",
    [
        dict(offset=1),
        dict(offset=184320),
        dict(data_base64="AA=="),
        dict(data_base64="!!!!"),
        dict(file=TEST_FILE | {"media_type": "text/html"}),
        dict(file=TEST_FILE | {"byte_length": 8 * 1024 * 1024 + 1}),
        dict(upload_id="C:/Work/private.pdf"),
        dict(filename="../file.pdf"),
    ],
)
def test_reject_invalid_lengths_paths_and_media(change):
    upload = dict(**KEY, upload_id=str(uuid4()), file=TEST_FILE, offset=0, data_base64="YWJj")
    with pytest.raises(ValidationError):
        parse(SkillsUpload, **(upload | change))


def test_certificate_and_its_upload_must_be_present_together():
    certificate = ASSESSMENT | dict(certificate=TEST_FILE)
    upload = dict(upload_id=str(uuid4()))
    parse(RecordAssessment, **KEY, **upload, assessment=certificate)
    for fields in (
        dict(assessment=certificate),
        dict(assessment=ASSESSMENT, **upload),
        dict(assessment=certificate | dict(kind="observed"), **upload),
    ):
        with pytest.raises(ValidationError):
            parse(RecordAssessment, **KEY, **fields)


def test_require_two_named_signatures_with_separate_marks():
    ink = [[[1, 1], [3, 3]]]
    paired = dict(trainer=dict(name="Trainer", ink=ink), operator=dict(name="Casey"))
    parse(RecordAssessment, **KEY, assessment=ASSESSMENT | dict(signatures=paired))
    for wrong in (
        {"trainer": paired["trainer"]},
        paired | {"operator": {"name": " "}},
        paired | {"operator": {"name": "Casey", "ink": ink}},
        paired | {"operator": {"name": "Casey", "ink": [[[1, 1], [1, 1]]]}},
    ):
        with pytest.raises(ValidationError):
            parse(RecordAssessment, **KEY, assessment=ASSESSMENT | dict(signatures=wrong))


def test_profiles_reject_duplicate_tags_and_ambiguous_photo_requests():
    details = dict(department="Shipping", clock_number="00017", tags=["Relief", "Forklift"])
    parse(SkillsPeopleSave, people=[PERSON | {"details": details}])
    for invalid in (["Shift", " shift "], ["x"] * 13, [""]):
        with pytest.raises(ValidationError):
            parse(SkillsPeopleSave, people=[PERSON | {"details": details | {"tags": invalid}}])
    with pytest.raises(ValidationError):
        parse(SkillsFileQuery, employee_id="E1", version="1", offset=184320)
    with pytest.raises(ValidationError):
        parse(SkillsFileQuery, employee_id="E1", version="1", upload_id=str(uuid4()))


def test_training_items_are_a_separate_searchable_view_of_live_work_only():
    parse(SkillsMatricesQuery, training_items=True, item_kind="linked", search="INS", offset=12)
    for invalid in (
        dict(archived=True),
        dict(dashboard=True),
        dict(edit=True),
        dict(matrix_id="M"),
        dict(item_kind="any"),
    ):
        with pytest.raises(ValidationError):
            parse(SkillsMatricesQuery, training_items=True, **invalid)
    with pytest.raises(ValidationError):
        parse(SkillsMatricesQuery, item_kind="other")


def test_analytics_and_optional_individual_plans_preserve_legacy_command_fields():
    parse(SkillsMatricesQuery, analytics=True)
    for filters in [
        dict(edit=True),
        dict(search="GAUGE"),
        dict(training_items=True),
        dict(dashboard=True),
        dict(offset=12),
    ]:
        with pytest.raises(ValidationError):
            parse(SkillsMatricesQuery, analytics=True, **filters)
    fields = dict(
        target={k: v for k, v in PERSON.items() if k != "expected_version"} | dict(skill_id="S", skill="Sort", level=3),
        expected_version="1",
    )
    body = parse(SaveSkillTarget, **fields).model_dump()
    assert "planned_on" not in body["target"] and "clear_plan" not in body
    with pytest.raises(ValidationError):
        parse(
            SaveSkillTarget,
            target=fields["target"] | dict(planned_on="2026-12-25"),
            expected_version="1",
            clear_plan=True,
        )
    assigned = parse(SkillsAssign, course_id="FIRST", revision="1", employees=["E1"], preview="a" * 64)
    assert "replace_individual_plans" not in assigned.model_dump()
