"""Weekly owner counts on the disposable pilot service. No delivery or mail configuration."""

from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Actor
from book_builder.service import skills_matrix, skills_weekly
from book_builder.service.api_contract import ServiceContext
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_matrix import GAUGE, MATRIX
from pilot_tests.test_skills_training import PEOPLE, TODAY, TRAINEE, enroll
from pilot_tests.test_source_publication import store  # noqa: F401

_EMPTY = dict(matrices=0, planned=0, expiring=0, overdue=0, attention=0)
_FIRST = MATRIX | dict(employees=["E-18"])
_SECOND = _FIRST | dict(matrix_id="BAY-5", name="Bay five")


def _read(operations, sid=ADMIN.sid, day=TODAY, *, context_sid=None):  # noqa: F811
    service = operations.users.store
    actor = Actor(sid, uuid4())
    context = ServiceContext(instance_id=str(service.database.instance_id), actor_sid=context_sid or sid)
    with service.transaction() as db:
        _, role = service.authorized_state(db, actor)
        return skills_weekly.summary(db, actor, role, context, day)


def _date(days):
    return (TODAY + timedelta(days=days)).isoformat()


def _target(call, index, version="0", **fields):
    person = {key: PEOPLE[index][key] for key in ("employee_id", "employee", "station", "shift")}
    status, result = call("save-target", target=person | GAUGE | fields, expected_version=version)
    assert status == 200, result


def _grade(call, index, days, level=3):
    evidence = dict(
        assessed_on=_date(-2), expires_on=_date(days), kind="observed", level=level, evidence="Checked spacing"
    )
    pair = dict(employee_id=PEOPLE[index]["employee_id"], skill_id="GAUGE")
    assert call("assess", **pair, expected_version="1", assessment=evidence)[0] == 200


def test_qualified_matrix_never_inherits_an_overdue_higher_personal_target():
    """A level 2 operator meeting level 2 is not late for that matrix."""
    for personal in range(1, 5):
        for assessed in range(1, 5):
            row = SimpleNamespace(
                target=SimpleNamespace(due_on=TODAY - timedelta(days=1)),
                level=assessed,
                assessed_on=TODAY - timedelta(days=2),
                gaps=["below_target"] if assessed < personal else [],
                planned_on=None,
                expires_on=None,
                matrix_plans={},
            )
            for required in range(1, 5):
                buckets = list(skills_weekly._categories(row, "BAY-4", required, TODAY, TODAY + timedelta(days=6)))
                expected = [] if assessed >= required else ["overdue" if assessed < personal else "attention"]
                assert buckets == expected, (personal, assessed, required)


def test_weekly_counts_only_current_owners_with_live_supervision(lean, operations):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    enable("skills", supervisors=[OTHER, TRAINEE])
    pair = _FIRST | dict(supervisor_sid=OTHER, second_supervisor_sid=TRAINEE)
    assert call("skills-matrix", **pair)[0] == 200
    empty_team = _read(operations, OTHER)
    assert empty_team == _EMPTY | dict(matrices=1)
    assert not skills_weekly.actionable(empty_team)  # Ownership permits opt-in without a noisy email.
    _target(call, 0, due_on=_date(0))
    _target(call, 1, planned_on=_date(1))
    assert call("skills-matrix", **(_SECOND | dict(employees=["E-19"])))[0] == 200
    pending = _EMPTY | dict(matrices=1, attention=1)
    assert _read(operations, OTHER) == _read(operations, TRAINEE) == pending
    assert _read(operations, OTHER, context_sid=TRAINEE) == _EMPTY
    assert _read(operations) == _EMPTY | dict(matrices=1, planned=1)
    # The other owner's appointment alone becomes overdue, without a due date or expiry.
    assert _read(operations, day=TODAY + timedelta(days=2)) == _EMPTY | dict(matrices=1, overdue=1)
    assert _read(operations, OTHER, TODAY + timedelta(days=1)) == _EMPTY | dict(matrices=1, overdue=1)

    enable("skills", members=[TRAINEE], supervisors=[OTHER])
    assert _read(operations, TRAINEE) == _EMPTY
    assert _read(operations, OTHER) == pending
    enable("skills", supervisors=[OTHER, TRAINEE])
    moved = _FIRST | dict(expected_version="1", supervisor_sid=TRAINEE, clear_second_supervisor=True)
    assert call("skills-matrix", **moved)[0] == 200
    assert _read(operations, OTHER) == _EMPTY
    assert _read(operations, TRAINEE) == pending
    archived = _FIRST | dict(expected_version="2", supervisor_sid=TRAINEE, archived=True)
    assert call("skills-matrix", **archived)[0] == 200
    assert _read(operations, TRAINEE) == _EMPTY
    enable("skills", off=True)
    assert _read(operations) == _EMPTY


def test_weekly_counts_today_through_day_six_and_keeps_overdue_renewals_visible(lean, operations):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    team = MATRIX | dict(employees=[person["employee_id"] for person in PEOPLE])
    assert call("skills-matrix", **team)[0] == 200
    # The service refuses a new booking in the past. Select a future reporting
    # date so crossing midnight after collection cannot invalidate day zero.
    start = TODAY + timedelta(days=1)
    for index, offset in enumerate((0, 6, 7)):
        _target(call, index)
        _grade(call, index, offset + 1)
        _target(call, index, "2", planned_on=(start + timedelta(days=offset)).isoformat())
    assert _read(operations, day=start) == _EMPTY | dict(matrices=1, planned=2, expiring=2)
    tomorrow = start + timedelta(days=1)
    # Day zero has both a missed appointment and an expired result. Count it once.
    assert _read(operations, day=tomorrow) == _EMPTY | dict(matrices=1, planned=2, expiring=2, overdue=1)
    _target(call, 0, "3", planned_on=_date(3))
    assert _read(operations, day=tomorrow) == _EMPTY | dict(matrices=1, planned=3, expiring=2, overdue=1)
    _target(call, 0, "4", archived=True)
    assert _read(operations, day=tomorrow) == _EMPTY | dict(matrices=1, planned=2, expiring=2)


def test_weekly_uses_each_matrix_level_and_booking_before_counting_distinct_pairs(
    lean,  # noqa: F811
    operations,  # noqa: F811
    monkeypatch,
):
    call, enable = lean
    enroll(call, enable)
    assert call("skills-matrix", **(_FIRST | dict(skills=[GAUGE | dict(level=2)])))[0] == 200
    assert call("skills-matrix", **_SECOND)[0] == 200
    _target(call, 0)
    _grade(call, 0, 6, level=2)
    monkeypatch.setattr(skills_matrix, "_PAGE", 1)
    assert _read(operations) == _EMPTY | dict(matrices=2, expiring=1, attention=1)
    _target(call, 0, "2", planned_on=_date(1))
    assert _read(operations) == _EMPTY | dict(matrices=2, expiring=1, planned=1)

    def book(version, **fields):
        change = dict(employee_id="E-18", skill_id="GAUGE", matrix_id="BAY-5", expected_version=version, **fields)
        status, data = call("skills-register", validate_only=change)
        assert status == 200, data
        assert call("skills-record", change=change, preview=data["preview"]["digest"])[0] == 200

    book("3", clear_plan=True)
    assert _read(operations) == _EMPTY | dict(matrices=2, expiring=1, planned=1, attention=1)
    book("4", planned_on=_date(7))
    assert _read(operations) == _EMPTY | dict(matrices=2, expiring=1, planned=1)
    monkeypatch.setattr(skills_weekly, "_MAX_PAGES", 1)
    with pytest.raises(LeanConflict, match="skills_narrow"):
        _read(operations)
