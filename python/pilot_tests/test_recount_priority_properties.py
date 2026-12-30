"""Signed, fixture-only recount activity across the 20-case page boundary."""

from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_personal_open_recount_survives_newer_shared_activity_until_observed(operations, signing_key):  # noqa: F811
    status, page = call(operations, signing_key, "/inventory/query", {"search": "COMP"})
    assert status == 200

    def basis(actor):
        return {
            "expected_context": context(operations, sid=actor.sid),
            "part_number": "COMP",
            "generation_id": page["generation_id"],
            "policy_revision": page["policy_revision"],
        }

    def read(actor):
        status, result = call(operations, signing_key, "/inventory/count-reviews", basis(actor), sid=actor.sid)
        assert status == 200 and result["context"] == basis(actor)["expected_context"]
        return result

    balance = read(ADMIN)["areas"]["STORES"]

    def record(actor, case_id=None):
        command = {**basis(actor), "area": "STORES"}
        if case_id is None:
            command.update(operation="request", reason="unexpected_balance")
        else:
            command.update(operation="observe", quantity="0", expected_balance=balance, case_id=case_id)
        status, result = call(
            operations, signing_key, "/inventory/recount", command, command_id=str(uuid4()), sid=actor.sid
        )
        assert status == 200
        assert result["status"] == ("requested" if case_id is None else "observed")
        if case_id is not None:
            assert result["case_id"] == case_id
        return result["case_id"]

    # The administrator's case is older than all of the operator's activity.
    # Only the administrator sees both employees' cases.
    oldest = record(ADMIN)
    completed = []
    for _ in range(20):
        case = record(OPERATOR)
        record(OPERATOR, case)
        completed.insert(0, case)
        if len(completed) in (18, 19, 20):
            review = read(ADMIN)
            assert [item["case_id"] for item in review["cases"]] == [oldest, *completed[:19]]
            assert review["more_cases"] is (len(completed) == 20)
            first, *others = review["cases"]
            assert first["mine"] and first["observation"] is None
            assert all(not row["mine"] and row["observation"] is not None for row in others)

    personal = read(OPERATOR)
    assert [row["case_id"] for row in personal["cases"]] == completed
    assert not personal["more_cases"]
    record(ADMIN, oldest)
    newest = record(OPERATOR)
    latest = read(ADMIN)
    assert latest["areas"]["STORES"] == balance
    assert latest["more_cases"]
    assert [row["case_id"] for row in latest["cases"]] == [newest, oldest, *completed[:18]]
    assert latest["cases"][1]["observation"]["quantity"] == "0"
    assert latest["cases"][0]["observation"] is None
