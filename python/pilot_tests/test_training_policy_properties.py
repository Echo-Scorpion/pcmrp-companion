"""Exhaust the retry and approval decisions on a tiny two-question course."""

from itertools import product

from book_builder.service.skills_course_policy import graded
from book_builder.service.skills_records import learner_course, learner_results
from book_builder.service.skills_values import (
    SkillsCourse,
    SkillsItem,
    SkillsProgress,
    SkillsQuestion,
    SkillsResult,
    SkillsSection,
)


def test_retry_and_signoff_boundaries_on_all_two_question_outcomes():
    questions = (
        SkillsQuestion(prompt="Which side?", choices=("Left", "Right"), correct=0),
        SkillsQuestion(prompt="Measure what?", choices=("Length", "Width"), correct=1),
    )
    quiz = SkillsItem(
        skill_id="WIDTH",
        skill="Measure width",
        material="Measure at the left.",
        level=3,
        check="quiz",
        questions=questions,
    )
    source = SkillsCourse(
        course_id="CHECK",
        title="Inspect one piece",
        description="Confirm the width.",
        minutes=3,
        sections=(SkillsSection(title="Measure", items=(quiz,)),),
    )
    for approval, trainer, unlimited, lock, reopen, reveal, show in product((False, True), repeat=7):
        item = quiz.model_copy(update={"trainer_check": trainer})
        course = source.model_copy(
            update=dict(
                level_write_mode="manager_sign_off" if approval else "automatic",
                unlimited_retries=unlimited,
                lock_on_failure=lock,
                reopen_before_retry=reopen,
                reveal_answers_on_failure=reveal,
                show_failures=show,
            )
        )
        assert all(question.correct is None for question in learner_course(course).items[0].questions)
        for remaining, answers in product((1, 2, 11), product(range(2), repeat=2)):
            initial = SkillsResult(skill_id=item.skill_id, remaining=remaining)
            score = int(answers[0] == 0) + int(answers[1] == 1)
            result = graded(course, item, initial, answers, score)
            assert initial.attempts == 0 and initial.remaining == remaining
            assert result.attempts == 1
            assert result.remaining == (remaining if unlimited else remaining - 1)
            if answers == (0, 1):
                assert result.state == ("waiting" if approval or trainer else "done")
                assert not result.review_required and not result.corrections
            else:
                assert (result.state == "open") == (not lock and (unlimited or remaining > 1))
                assert result.state in {"locked", "open"}
                assert result.review_required == reopen
                expected = {}
                if reveal and answers[0] != 0:
                    expected[1] = "Left"
                if reveal and answers[1] != 1:
                    expected[2] = "Width"
                assert {entry.question: entry.answer for entry in result.corrections} == expected
            progress = SkillsProgress(results=(result,), due_on=None, planned_on=None)
            [visible] = learner_results(course, progress)
            assert visible.score == (score if show or score == 2 else None)
            assert result.score == score


def test_unlimited_attempts_do_not_deplete_the_finite_retry_counter():
    question = SkillsQuestion(prompt="Which side?", choices=("Left", "Right"), correct=0)
    quiz = SkillsItem(
        skill_id="WIDTH",
        skill="Measure width",
        material="Measure at the left.",
        level=3,
        check="quiz",
        questions=(question,),
    )
    course = SkillsCourse(
        course_id="CHECK",
        title="Inspect one piece",
        description="Confirm the width.",
        minutes=3,
        retries=0,
        unlimited_retries=True,
        sections=(SkillsSection(title="Measure", items=(quiz,)),),
    )
    result = SkillsResult(skill_id="WIDTH", remaining=1)
    for attempt in range(1, 1025):
        result = graded(course, quiz, result, (1,), 0)
        assert result.attempts == attempt and result.state == "open" and result.remaining == 1
    passed = graded(course, quiz, result, (0,), 1)
    assert passed.attempts == 1025 and passed.state == "done"
