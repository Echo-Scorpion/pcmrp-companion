"""An exception can go only to someone who can see it under their own current permissions."""

from uuid import uuid4

from pilot_tests.test_dispatch import change, release_body
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, lean_release, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

SHEET = dict(procedure_id="INS-10", revision="1")
INELIGIBLE = (409, {"error": "sop_assignee"})
HIDDEN = (409, {"error": "lean_missing"})


def _assignment(record):
    return dict(**record, assignee=OTHER, expected_version="0", command=str(uuid4()))


def _feedback(call, **scope):
    status, receipt = call(
        "record-procedure",
        OPERATOR.sid,
        **SHEET,
        expected_current="1",
        language="en",
        action="feedback",
        note="Check the guide stop.",
        **scope,
    )
    assert status == 200
    return dict(**SHEET, record_id=receipt["reference"])


def test_signed_assignment_and_lost_replies_need_the_recipients_exact_step(lean, users, operations):  # noqa: F811
    call, enable = lean
    send, _, _ = users
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    enable("dispatch", members=[OTHER])
    publish(call, operation="Inspect")
    release = release_body(send, operations, reference="Two inspection stations", steps=2)
    first, second = release["route"]["operations"]
    first.update(name="Inspect", worker_sids=[OPERATOR.sid])
    second.update(name="Inspect", worker_sids=[OTHER])
    status, released = send("/dispatch/release", body=release, command_id=str(uuid4()))
    assert status == 200
    job = released["job_id"]
    status, held = call(
        "record-procedure",
        OPERATOR.sid,
        **SHEET,
        expected_current="1",
        language="en",
        job=job,
        operation="Inspect",
        operation_id=1,
        action="run",
        note="Check gauge",
        answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "14.01"}],
    )
    assert status == 200 and held["outcome"] == "held"
    record = dict(**SHEET, record_id=held["reference"])
    assign = _assignment(record)
    resolve = dict(**record, resolution="Gauge replaced.", command=str(uuid4()))
    log = {"procedure_id": SHEET["procedure_id"]}

    # Check the sender first. Hidden records disclose nothing about the candidate.
    assert call("sop-assign", OTHER, **assign) == HIDDEN
    assert call("sop-assign", **assign) == INELIGIBLE
    (entry,) = call("procedure-log", **log)[1]["entries"]
    assert entry["assignment_version"] == "0" and not entry.get("assignee")

    def handover(version, worker):
        assert (
            change(
                send,
                operations,
                job,
                version,
                "assign",
                sid=ADMIN.sid,
                operation_id=1,
                worker_sids=[worker],
                reason="Shift handover",
            )[0]
            == 200
        )

    handover(1, OTHER)
    # The released step still names this worker when their Dispatch grant is removed.
    enable("dispatch")
    assert call("sop-assign", **assign) == INELIGIBLE
    enable("dispatch", members=[OTHER])
    saved = call("sop-assign", **assign)
    assert saved[0] == 200 and saved[1]["revision"] == "1"
    assert call("procedure-log", OTHER, **log)[1]["entries"][0]["assignee"]["sid"] == OTHER
    enable("dispatch")
    assert call("sop-assign", **assign) == INELIGIBLE
    enable("dispatch", members=[OTHER])
    assert call("sop-assign", **assign) == saved
    handover(2, OPERATOR.sid)
    assert call("sop-assign", **assign) == INELIGIBLE
    assert call("resolve-record", OTHER, **resolve) == HIDDEN
    assert not call("procedure-log", OTHER, **log)[1]["entries"]

    # Dispatch supervisors can review either step. A retry must return the original receipt.
    enable("dispatch", supervisors=[OTHER])
    assert call("sop-assign", **assign) == saved
    resolved = call("resolve-record", OTHER, **resolve)
    assert resolved[0] == 200
    enable("dispatch", members=[OTHER])
    assert call("sop-assign", **assign) == INELIGIBLE
    assert call("resolve-record", OTHER, **resolve) == HIDDEN
    enable("dispatch", supervisors=[OTHER])
    assert call("sop-assign", **assign) == saved
    assert call("resolve-record", OTHER, **resolve) == resolved
    assert call("procedure-log", **log)[1]["entries"][0]["assignment_version"] == "1"


def test_signed_unnumbered_dispatch_feedback_still_needs_job_visibility(lean, lean_release):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, operation="Inspect")
    job = lean_release("Unnumbered feedback", "Inspect")
    assignment = _assignment(_feedback(call, job=job, operation="Inspect"))
    assert call("sop-assign", **assignment) == INELIGIBLE
    enable("dispatch", supervisors=[OTHER])
    saved = call("sop-assign", **assignment)
    assert saved[0] == 200
    enable("dispatch", members=[OTHER])
    assert call("sop-assign", **assignment) == INELIGIBLE


def test_signed_external_and_general_feedback_need_only_current_procedures_supervision(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, operation="Inspect")
    for scope in ({"job": "J4", "operation": "Inspect"}, {}):
        record = _feedback(call, **scope)
        assignment = _assignment(record)
        saved = call("sop-assign", **assignment)
        assert saved[0] == 200
        enable("procedures", members=[OTHER])
        assert call("sop-assign", **assignment) == INELIGIBLE
        assert call("sop-assign", **record, expected_version="1", assignee=OTHER) == INELIGIBLE
        # A former assignee losing access cannot lock out a different authorized supervisor.
        assert call("resolve-record", **record, resolution="Guide updated.")[0] == 200
        enable("procedures", supervisors=[OTHER])
        assert call("sop-assign", **assignment) == saved
