"""Bounded checks of the production course transitions with in-memory I/O only.

The fixture starts after authorization. It captures what would be appended by the
service, not the behavior of a database, a session token or a permission grant.
"""

from datetime import date, timedelta
from itertools import product
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from book_builder.service import skills_actions as actions
from book_builder.service import skills_courses as courses
from book_builder.service import skills_groups as groups
from book_builder.service import skills_records as records
from book_builder.service.lean_skills import SkillTarget
from book_builder.service.lean_values import LeanConflict, stored
from book_builder.service.skills_values import (
    SkillsAssign,
    SkillsCourseSave,
    SkillsDecision,
    SkillsPlannedTarget,
    SkillsProgress,
    SkillsSubmission,
)

LEARNER = SimpleNamespace(sid="S-1-5-21-1-2-3-1001")
TRAINER = SimpleNamespace(sid="S-1-5-21-1-2-3-1002")
PERSON = dict(employee_id="001", employee="Lee", station="Bay 3", shift="Day")
CODE = "ABCDEF012345"


def _context(actor):
    return dict(expected_context={"actor_sid": actor.sid, "instance_id": "11111111-1111-4111-8111-111111111111"})


def _course(*, check="quiz", widths=(2, 3), key=(0, 1), trainer=False, level=2, renewal=None, **policy):
    questions = [
        dict(prompt=f"Pick setting {i}", choices=[str(x) for x in range(size)], correct=answer)
        for i, (size, answer) in enumerate(zip(widths, key, strict=True))
    ]
    item = dict(
        skill_id="GAP",
        skill="Read gap",
        material="Read the gauge.",
        check=check,
        level=level,
        questions=questions if check == "quiz" else [],
        trainer_check=trainer,
        renew_days=renewal,
    )
    other = dict(skill_id="CARD", skill="Card", material="Read the card.", check="self", level=1)
    course = dict(
        course_id="BAY",
        title="Bay practices",
        description="Read the job card and check the fit.",
        minutes=10,
        sections=[dict(title="Read", items=[other]), dict(title="Measure", items=[item])],
        **policy,
    )
    return stored(SkillsCourseSave, dict(**_context(TRAINER), expected_version="0", course=course)).course


class _Lesson:
    """Feed a reviewed plan into assign(), then submit against each actual saved version."""

    def __init__(self, monkeypatch, course, station=False):
        self.course = course
        self.events = []
        self.awards = []
        self.row = dict(code=CODE, version=0, revision=2, archived=False, assigned_sid=LEARNER.sid, employee_id="001")
        self.targets = {
            item.skill_id: SkillTarget(**PERSON, skill_id=item.skill_id, skill=item.skill, level=item.level)
            for item in course.items
        }
        plan = dict(
            preview="a" * 64,
            problems=(),
            targets=tuple(
                SkillsPlannedTarget(
                    target=target,
                    version="2",
                    previous_level=None,
                    previous_due_on=None,
                    achieved_level=None,
                    expires_on=None,
                )
                for target in self.targets.values()
            ),
        )
        people = {"001": SimpleNamespace(version="4")}
        monkeypatch.setattr(courses, "_plan", lambda *_: (plan, people, course, {}))
        monkeypatch.setattr(courses, "token_hex", lambda _: CODE)
        monkeypatch.setattr(courses, "_append", self.write_target)
        monkeypatch.setattr(courses, "append_event", self.record)
        monkeypatch.setattr(actions, "current", self.current)
        monkeypatch.setattr(actions, "require_system", lambda *_: None)
        monkeypatch.setattr(actions, "blocked_items", lambda *_: {})
        monkeypatch.setattr(actions, "_latest", self.latest)
        monkeypatch.setattr(actions, "_append", self.write_target)
        monkeypatch.setattr(actions, "append_event", self.record)
        monkeypatch.setattr(groups, "has_skills_groups", lambda _: False)
        request = stored(
            SkillsAssign,
            dict(
                **_context(TRAINER),
                course_id="BAY",
                revision="2",
                employees=["001"],
                preview=plan["preview"],
                station_pass=station,
            ),
        )
        assert courses.assign(self, TRAINER, request) == ("saved", "2", CODE)
        assert self.events[0][0] == "assign"
        assert tuple(r.skill_id for r in self.progress.results) == ("CARD", "GAP")
        assert all(r.remaining == course.retries + 1 and r.state == "open" for r in self.progress.results)

    def execute(self, _statement, values):
        # The one assignment write. No SQL is evaluated.
        code, course, revision, employee, person_version, targets = values
        assert (code, course, revision, employee, person_version) == (CODE, "BAY", 2, "001", 4)
        assert targets.obj == {"CARD": 3, "GAP": 3}

    def current(self, _db, _actor, code, *, review):
        assert code == CODE
        return self.row, self.course, self.progress

    def latest(self, _db, employee, skill):
        assert employee == "001"
        return dict(version=3, target=self.targets[skill].model_dump(mode="json"))

    def write_target(self, _db, _actor, target, version, assessment=None):
        assert target == self.targets[target.skill_id]
        if assessment:
            assert version == 4
            self.awards.append((target.skill_id, assessment))
        else:
            assert version == 3

    def record(self, _db, _actor, code, version, progress, action, skill_id=None, evidence=None):
        assert (code, version) == (CODE, len(self.events) + 1)
        self.row["version"] = version
        self.progress = stored(SkillsProgress, progress.model_dump(mode="json"))
        self.events.append((action, skill_id, evidence, self.progress))

    @property
    def result(self):
        return self.progress.results[1]

    def submit(self, answers=(), *, signed=True, station=False, **overrides):
        fields = dict(
            **_context(LEARNER),
            code=CODE,
            expected_version=str(len(self.events)),
            skill_id="GAP",
            confirmed=True,
            answers=answers,
            signature={"name": "Lee", "ink": []} if signed else None,
        )
        command = stored(SkillsSubmission, fields | overrides)
        if station:
            return actions.grade(self, LEARNER, command, self.row, self.course, self.progress, station_pass=True)
        return actions.submit(self, LEARNER, command)

    def decide(self, action, actor=TRAINER):
        command = stored(
            SkillsDecision,
            dict(
                **_context(actor),
                code=CODE,
                expected_version=str(len(self.events)),
                skill_id="GAP",
                action=action,
                note="Check the gauge position.",
                signature={"name": "Trainer", "ink": []},
            ),
        )
        return actions.decide(self, actor, command)


def test_course_answer_choices_preserve_exact_scores_and_hide_private_attempts(monkeypatch):
    """All keys and submitted choices for one 2-choice and one 3-choice question."""
    choices = tuple(product(range(2), range(3)))
    for key, submitted, show, trainer, station in product(
        choices, choices, (False, True), (False, True), (False, True)
    ):
        course = _course(key=key, trainer=trainer, show_failures=show, retries=0)
        public = records.learner_course(course)
        assert all("correct" not in q.model_dump() for item in public.items for q in item.questions)
        assert tuple(q.correct for q in course.items[1].questions) == key
        lesson = _Lesson(monkeypatch, course, station)
        before = lesson.progress
        receipt = lesson.submit(submitted, station=station)
        action, skill, evidence, progress = lesson.events[-1]
        passed = submitted == key
        # Compare sets of labelled answers, including repeated option numbers.
        expected = len(set(enumerate(key)) & set(enumerate(submitted)))
        assert (action, skill) == ("pass" if passed else "fail", "GAP")
        assert (evidence.station_pass, evidence.answers, evidence.score) == (station, submitted, expected)
        assert progress.results[0] == before.results[0]
        assert (lesson.result.attempts, lesson.result.remaining, lesson.result.score) == (1, 0, expected)
        assert lesson.result.state == ("locked" if not passed else "waiting" if trainer else "done")
        assert len(lesson.awards) == int(passed and not trainer)
        assert receipt == ("assessed" if lesson.awards else "recorded", 2, "TR/" + CODE)
        visible = records.learner_results(public, progress)
        assert visible[0] == before.results[0]
        assert visible[1] == lesson.result.model_copy(update={"score": expected if show or passed else None})
        assert lesson.result.score == expected


def test_course_retry_budget_and_separate_approval_remain_exact_after_every_step(monkeypatch):
    for retries in range(11):
        lesson = _Lesson(monkeypatch, _course(retries=retries, trainer=True, show_failures=False))
        untouched = lesson.progress.results[0]
        for attempt in range(1, retries + 2):
            assert lesson.submit((1, 1))[0] == "recorded"
            left = retries + 1 - attempt
            result = lesson.result
            assert (result.state, result.attempts, result.remaining) == ("open" if left else "locked", attempt, left)
            assert records.learner_results(lesson.course, lesson.progress)[1].score is None
            assert result.score == 1 and not lesson.awards
            assert lesson.progress.results[0] == untouched
            with pytest.raises(LeanConflict, match="stale_lean"):
                lesson.submit((0, 1), expected_version=str(attempt))
            assert len(lesson.events) == attempt + 1
        with pytest.raises(LeanConflict, match="skills_locked"):
            lesson.submit((0, 1))
        with pytest.raises(LeanConflict, match="skills_self"):
            lesson.decide("retry", LEARNER)
        assert len(lesson.events) == retries + 2 and not lesson.awards
        lesson.decide("retry")
        assert (lesson.result.remaining, lesson.result.state) == (1, "open")
        assert lesson.result.feedback == "Check the gauge position."
        assert records.learner_results(lesson.course, lesson.progress)[1].score is None
        lesson.submit((0, 1))
        assert lesson.result.state == "waiting" and lesson.result.feedback is None
        with pytest.raises(LeanConflict, match="skills_self"):
            lesson.decide("approve", LEARNER)
        with pytest.raises(LeanConflict, match="lean_transition"):
            lesson.submit((0, 1))
        assert len(lesson.events) == retries + 4 and not lesson.awards
        lesson.decide("return")
        returned = records.learner_results(lesson.course, lesson.progress)[1]
        assert (returned.score, returned.remaining, returned.state) == (2, 1, "open")
        assert returned.feedback == "Check the gauge position."
        lesson.submit((0, 1))
        assert lesson.result.state == "waiting" and not lesson.awards
        assert lesson.decide("approve") == ("assessed", retries + 7, "TR/" + CODE)
        assert lesson.result.state == "done" and lesson.result.attempts == retries + 3
        with pytest.raises(LeanConflict, match="lean_transition"):
            lesson.decide("approve")
        assert [e[0] for e in lesson.events] == [
            "assign",
            *(["fail"] * (retries + 1)),
            "retry",
            "pass",
            "return",
            "pass",
            "approve",
        ]
        assert len(lesson.awards) == 1 and lesson.awards[0][1].trainer == "Trainer"
        assert all(e[3].results[0] == untouched for e in lesson.events)


def test_course_awards_take_level_duration_and_trainer_from_the_saved_item(monkeypatch):
    for check, extra, level, days in product(("self", "trainer", "quiz"), (False, True), range(1, 5), (None, 1, 3650)):
        lesson = _Lesson(monkeypatch, _course(check=check, trainer=extra, level=level, renewal=days))
        before = date.today()
        receipt = lesson.submit((0, 1) if check == "quiz" else ())
        needs_review = extra or check == "trainer"
        if needs_review:
            assert receipt[0] == "recorded" and not lesson.awards
            assert lesson.result.state == "waiting" and lesson.result.completed_on is None
            receipt = lesson.decide("approve")
        assert receipt[0] == "assessed" and lesson.result.state == "done"
        [(skill, award)] = lesson.awards
        assert (skill, award.kind, award.level) == ("GAP", "course", level)
        assert award.trainer == ("Trainer" if needs_review else None)
        assert before <= award.assessed_on == lesson.result.completed_on <= date.today()
        assert award.expires_on == lesson.result.expires_on
        assert award.expires_on == (award.assessed_on + timedelta(days=days) if days else None)
        with pytest.raises(LeanConflict, match="lean_transition"):
            lesson.submit((0, 1) if check == "quiz" else ())
        assert len(lesson.awards) == 1 and len(lesson.events) == (3 if needs_review else 2)


def test_invalid_quiz_payloads_consume_no_attempt_and_leave_approval_untouched(monkeypatch):
    course = _course(widths=(2,) * 9 + (6,), key=(0,) * 9 + (5,), retries=0)
    lesson = _Lesson(monkeypatch, course)
    key = (0,) * 9 + (5,)
    before = lesson.progress
    for length in range(10):
        with pytest.raises(LeanConflict, match="skills_answers"):
            lesson.submit(key[:length])
    for index in range(9):
        with pytest.raises(LeanConflict, match="skills_answers"):
            lesson.submit((*key[:index], 2, *key[index + 1 :]))
    for field, value in (
        ("answers", [-1]),
        ("answers", [6]),
        ("answers", [0] * 11),
        ("confirmed", 1),
        ("score", 10),
        ("level", 4),
    ):
        with pytest.raises(ValidationError):
            lesson.submit(**{field: value})
    with pytest.raises(LeanConflict, match="skills_evidence"):
        lesson.submit(key, signed=False)
    assert lesson.progress == before and not lesson.awards and len(lesson.events) == 1
    assert lesson.submit(key) == ("assessed", 2, "TR/" + CODE)
    assert lesson.result.score == 10 and lesson.result.attempts == 1
