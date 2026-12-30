"""Exercise copy-specific attempt decisions and readback with synthetic records, never a native process."""

from copy import deepcopy
from itertools import product
from types import SimpleNamespace
from uuid import UUID, uuid5

import pytest

from book_builder.service import assembly_copy_release as delivery
from book_builder.service import assembly_copy_workspace as workspace
from book_builder.service.bom_workspace import BomProblem

OPERATION = UUID("11111111-2222-4333-8444-555555555555")


def test_group_attempt_transitions_require_matching_operation_target_and_attempt(monkeypatch):
    created, events = [], []
    sealed = {"parent": "COPY", "quantity": -2.5}
    monkeypatch.setattr(delivery, "_sealed_payload", lambda *_: sealed)
    monkeypatch.setattr(delivery, "_new_payload", lambda *_: created.append("prepare") or dict(sealed))
    monkeypatch.setattr(delivery, "actor_time", lambda *_: ("Designer", "now"))
    monkeypatch.setattr(workspace, "event", lambda *args: events.append(args[-1]))
    # Only an explicit first send or a proved rollback permits preparing the group.
    actions = {
        None: "release_copy",
        "rolled_back": "release_copy",
        "not_confirmed": "verify_copy",
        "readback_mismatch": "verify_copy",
        "verified": None,
        "conflict": None,
    }
    for status, action in product(actions, ("verify_copy", "release_copy")):
        for drift in ["none", "attempt", "operation", "target"] if status else ["none", "attempt"]:
            previous = 3 if status else 0
            summary = {"proposal_id": "draft", "root_part_number": "COPY", "revision": 2, "status": "approved"}
            if status:
                summary["delivery"] = dict(
                    status=status,
                    operation_id=str(OPERATION) if drift != "operation" else "old",
                    target_id="practice" if drift != "target" else "other",
                    attempt=previous,
                )
            record = dict(summary=summary, sequence=8, numbers=["COPY"], plan={"branches": []})
            q = SimpleNamespace(
                action=action,
                expected_attempt=previous + int(drift == "attempt"),
                expected_revision=2,
                target_id="practice",
                proposal_id="draft",
            )
            events.clear()
            created.clear()
            if drift != "none" or actions[status] != action:
                with pytest.raises(BomProblem) as err:
                    delivery._accept(None, None, None, q, record, OPERATION, None)
                assert err.value.code == "stale_bom"
                assert not events and not created
                continue
            body, receipt = delivery._accept(None, None, None, q, record, OPERATION, None)
            assert body == sealed and receipt["operation_id"] == str(OPERATION)
            if action == "verify_copy":
                assert not created and not events and receipt["status"] == status
            else:
                assert created == ["prepare"] and len(events) == 1 and receipt["status"] == "not_confirmed"
                assert events[0]["summary"]["delivery"]["attempt"] == previous + 1
                assert events[0]["sequence"] == 9
                with pytest.raises(BomProblem):
                    delivery._accept(None, None, None, q, record, OPERATION, None)
                assert len(events) == len(created) == 1


class Replies:
    def __init__(self, *results):
        self.calls = []
        self.results = iter(results)

    def run_copy(self, action, operation, root, payload):
        assert operation == OPERATION and root == "COPY" and payload
        self.calls.append(action)
        result = next(self.results)
        if result is None:
            raise OSError("No reply")
        return result


def test_copy_recovery_distinguishes_prewrite_collision_from_partial_or_unknown_results():
    # A lost reply is deliberately ambiguous. Only a subsequent read can clear the attempt.
    cases = (
        (None, "not_confirmed", "not_confirmed"),
        ({}, "not_confirmed", "not_confirmed"),
        ({"status": "conflict", "code": "native_state_changed"}, "conflict", "readback_mismatch"),
        ({"status": "conflict", "code": "other"}, "readback_mismatch", "readback_mismatch"),
        ({"status": "recovery_required", "code": "native_state_changed"}, "readback_mismatch", "readback_mismatch"),
        ({"status": "observed", "code": "not_started"}, "rolled_back", "readback_mismatch"),
        ({"status": "observed", "code": "rolled_back"}, "rolled_back", "readback_mismatch"),
        ({"status": "observed", "code": "other"}, "not_confirmed", "not_confirmed"),
    )
    payload = {"branches": [{"parent": "COPY"}]}
    for response, on_check, on_send in cases:
        for sent in ("applied", "already_applied"):
            writer = Replies({"status": sent}, response)
            assert delivery._operate(writer, "release_copy", OPERATION, "COPY", payload) == on_send
            assert writer.calls == ["create_design_set", "recover_design_set"]
        writer = Replies(None, response)
        assert delivery._operate(writer, "release_copy", OPERATION, "COPY", payload) == "not_confirmed"
        assert writer.calls == ["create_design_set"]
        assert delivery._operate(writer, "verify_copy", OPERATION, "COPY", payload) == on_check
        assert writer.calls == ["create_design_set", "recover_design_set"]


def test_verification_requires_every_master_comment_and_repeated_row_in_every_branch():
    for size in (1, 2, 4):
        branches, observed = [], {}
        for i in range(size):
            number = "COPY" if i == size - 1 else f"CHILD-{i}"
            branch_id = uuid5(OPERATION, number)
            master = {"description": number, "unit": "EA"}
            rows = [{"KEYID": "", "PARTNO": "PIN", "QTY": -1, "REFERENCE": "Mount"} for _ in range(2)]
            header = ["Keep first", *([""] * 18), "Keep last"]
            branches.append(
                dict(
                    parent=number,
                    branch_id=str(branch_id),
                    new_master=master,
                    expected=dict(kind="A", revision="", rows=[], header=None),
                    desired=dict(rows=rows, header=header),
                )
            )
            observed[number] = dict(
                kind="A",
                revision="",
                new_master=master,
                header=header,
                rows=[r | {"KEYID": uuid5(branch_id, str(n)).hex.upper()} for n, r in enumerate(rows)],
            )
        payload = {"branches": branches}

        def check(records, payload=payload):
            writer = Replies({"status": "already_applied", "observed": records})
            outcome = delivery._operate(writer, "verify_copy", OPERATION, "COPY", payload)
            assert writer.calls == ["recover_design_set"]
            return outcome

        assert check(dict(reversed(observed.items()))) == "verified"
        for number in observed:
            for change in ("missing", "description", "unit", "comment", "order", "quantity", "reference", "key"):
                altered = deepcopy(observed)
                item = altered[number]
                if change == "missing":
                    del altered[number]
                elif change in ("description", "unit"):
                    item["new_master"][change] = "Different"
                elif change == "comment":
                    item["header"][-1] = ""
                elif change == "order":
                    item["rows"].reverse()
                else:
                    key = {"quantity": "QTY", "reference": "REFERENCE", "key": "KEYID"}[change]
                    item["rows"][1][key] = 1 if key == "QTY" else "different"
                assert check(altered) == "readback_mismatch"
