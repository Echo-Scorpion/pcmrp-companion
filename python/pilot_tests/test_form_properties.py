"""Bounded checks against the form route models and the actual write handlers.

A scripted cursor supplies rows at the database boundary and captures bindings.
It does not evaluate SQL or claim to test locking, grants or durable persistence.
"""

import json
from itertools import permutations, product
from unittest.mock import patch
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.service import controlled
from book_builder.service.controlled_values import (
    ControlledConflict,
    ControlledField,
    ControlledFormApproval,
    ControlledPin,
    ControlledScope,
    ControlledSubmission,
    ControlledWithdrawal,
)

CONTEXT = {"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": "S-1-5-21-1-2-3-1001"}
WHO = (CONTEXT["actor_sid"], "Sample reviewer")
ISSUE = "11111111-1111-4111-8111-111111111112"
STEP = {"job": "WO-07", "serial": "0007", "operation": "1 · Finish"}
FORM = {"expected_context": CONTEXT, "code": "FI-7", "revision": "2"}
CHECK = {"key": "finish", "label": "Surface", "kind": "pass_fail", "required": True}


class Cursor:
    def __init__(self, *rows):
        self.rows = iter(rows)
        self.bindings = []

    def execute(self, _statement, bindings):
        self.bindings.append(bindings)
        return self

    def fetchone(self):
        return next(self.rows)


def approval(**changes):
    body = dict(
        expected_context=CONTEXT,
        code="FI-7",
        expected_revision="1",
        label="B",
        title="Final inspection",
        scope={"part": "PLATE"},
        reason="Check after finishing",
        confirmed=True,
        fields=[CHECK],
    )
    return ControlledFormApproval.model_validate_json(json.dumps(body | changes))


def response(stage, answers, version=0, **changes):
    data = dict(
        expected_context=CONTEXT,
        link_id=ISSUE,
        expected_version=str(version),
        answers=[{"key": k, "value": v} for k, v in answers],
        stage=stage,
        signed=stage != "draft",
        reason="Gauge corrected" if stage == "correct" else "",
    )
    return ControlledSubmission.model_validate_json(json.dumps(data | changes))


def test_form_template_capacity_distinct_names_and_attachment_boundary():
    for count in (0, 1, 2, 59, 60, 61):
        fields = [CHECK | {"key": f"p{i}", "label": f"Part {i}"} for i in range(count)]
        if count in (0, 61):
            with pytest.raises(ValidationError):
                approval(fields=fields)
            continue
        published = approval(fields=fields)
        assert [f.key for f in published.fields] == [f["key"] for f in fields]
        assert [f.label for f in published.fields] == [f["label"] for f in fields]
        if count > 1:
            for duplicate in ({"key": "P0"}, {"label": " PART 0 "}):
                with pytest.raises(ValidationError):
                    approval(fields=[*fields[:-1], fields[-1] | duplicate])
    for count in (0, 1, 2, 19, 20, 21):
        field = CHECK | {"kind": "choice", "choices": [f"Side {i}" for i in range(count)]}
        if count < 2 or count > 20:
            with pytest.raises(ValidationError):
                approval(fields=[field])
        else:
            assert approval(fields=[field]).fields[0].choices == tuple(field["choices"])
            for last in (" side 0 ", "  ", "A" * 121):
                with pytest.raises(ValidationError):
                    approval(fields=[field | {"choices": [*field["choices"][:-1], last]}])
    for extra in (
        {"upload_id": ISSUE},
        {"reuse_revision": "1"},
        {"file": {}},
        {"confirmed": False},
        {"reason": " "},
    ):
        with pytest.raises(ValidationError):
            approval(**extra)


def test_form_approval_appends_exact_revision_or_rejects_before_binding_a_write():
    fields = [CHECK, {"key": "gauge", "label": "Gauge", "kind": "text", "required": False}]
    for current, expected, duplicate in product((0, 1, 2, 2**53 + 1), (0, 1, 2, 2**53 + 1), (False, True)):
        latest = {"revision": current, "kind": "form"} if current else None
        cursor = Cursor(latest, {"exists": 1} if duplicate else None)
        request = approval(expected_revision=str(expected), fields=fields)
        if current != expected or duplicate:
            conflict = "stale_publication" if current != expected else "duplicate_label"
            with pytest.raises(ControlledConflict, match=conflict):
                controlled._approve(cursor, WHO, "forms", request, None)
            assert len(cursor.bindings) == (1 if current != expected else 2)
            continue
        receipt = controlled._approve(cursor, WHO, "forms", request, None)
        assert receipt == {"code": "FI-7", "revision": str(current + 1)}
        assert len(cursor.bindings) == 3
        record = cursor.bindings[-1]
        assert record[:5] == ("forms", "FI-7", current + 1, "B", "form")
        assert record[6].obj == {"part": "PLATE"}
        assert record[7].obj["fields"] == request.model_dump(mode="json")["fields"]
        assert record[7].obj["file"] is None and record[8] is None
        assert record[9:] == (request.reason, *WHO)


def test_form_operation_identity_and_duplicate_bindings_survive_optional_release_references():
    references = {"part": "P" * 256, "bom_revision": "B" * 256, "order_number": "0" * 256, "model": "M"}
    for size in (255, 256, 257):
        for key in ("part", "bom_revision", "order_number", "serial"):
            target = STEP | {key: "0" * size}
            if size > 256:
                with pytest.raises(ValidationError):
                    ControlledScope(**target)
            else:
                assert ControlledScope(**target).keys_only() == target
    for present in product((False, True), repeat=3):
        target = {k: v for (k, v), keep in zip(STEP.items(), present, strict=True) if keep}
        if target == STEP:
            continue
        scope = ControlledScope(**target, **references)
        assert scope.operation_identity() is None
        with pytest.raises(ControlledConflict, match="scope_mismatch"):
            scope.require_target("forms")
    for mask, occurrence in product(range(16), (None, "ROOT/LEFT", "ROOT/RIGHT")):
        target = STEP | {k: v for i, (k, v) in enumerate(references.items()) if mask & (1 << i)}
        identity = STEP
        if occurrence:
            target.update(part=references["part"], bom_revision=references["bom_revision"], occurrence=occurrence)
            identity = STEP | {"occurrence": occurrence}
        pin = ControlledPin(**FORM, scope=target, note="Measure the outer face.")
        assert pin.scope.operation_identity() == identity
        minimal = identity | ({"part": target["part"], "bom_revision": target["bom_revision"]} if occurrence else {})
        for previous in (None, minimal, target, target | {"model": "other"}):
            cursor = Cursor(
                {"revision": 2, "withdrawn": None}, {"scope": {}}, {"scope": previous} if previous else None
            )
            if previous:
                conflict = (
                    "scope_mismatch" if "model" in target and previous.get("model") == "other" else "already_issued"
                )
                with pytest.raises(ControlledConflict, match=conflict):
                    controlled._pin(cursor, WHO, "forms", pin)
                assert len(cursor.bindings) == 3
            else:
                receipt = controlled._pin(cursor, WHO, "forms", pin)
                assert receipt["version"] == "0"
                assert len(cursor.bindings) == 4
                insert = cursor.bindings[-1]
                assert insert[:4] == (UUID(receipt["link_id"]), "forms", "FI-7", 2)
                assert insert[4].obj == target
                assert insert[5:] == (pin.note, *WHO)
            assert cursor.bindings[2][:3] == ("forms", "FI-7", 2)
            assert cursor.bindings[2][3].obj == identity
            assert cursor.bindings[2][4] == occurrence


def test_form_issue_requires_the_current_approval_and_each_published_restriction():
    target = STEP | {"part": "PLATE", "bom_revision": "A", "occurrence": "ROOT/LEFT", "model": "M", "order_number": "4"}
    pin = ControlledPin(**FORM, scope=target)
    for latest, withdrawn in product((1, 2, 3), (None, 2)):
        if latest == 2 and not withdrawn:
            continue
        cursor = Cursor({"revision": latest, "withdrawn": withdrawn})
        with pytest.raises(ControlledConflict, match="stale_publication"):
            controlled._pin(cursor, WHO, "forms", pin)
        assert len(cursor.bindings) == 1
    for key in target:
        cursor = Cursor({"revision": 2, "withdrawn": None}, {"scope": target | {key: target[key] + "X"}})
        with pytest.raises(ControlledConflict, match="scope_mismatch"):
            controlled._pin(cursor, WHO, "forms", pin)
        assert len(cursor.bindings) == 2


def test_form_role_requests_follow_stage_and_explicit_occurrence():
    for occurrence in (None, "ROOT/RIGHT"):
        scope = STEP | ({"part": "P", "bom_revision": "D", "occurrence": occurrence} if occurrence else {})
        for command, supervise, bom in (
            (approval(scope=scope), True, bool(occurrence)),
            (ControlledPin(**FORM, scope=scope), True, bool(occurrence)),
            (ControlledWithdrawal(**FORM, reason="Changed gauge"), True, False),
            (response("draft", []), False, False),
            (response("complete", [("finish", "Pass")]), False, False),
            (response("correct", [("finish", "Pass")]), True, False),
        ):
            connection, actor = object(), object()
            with (
                patch.object(controlled, "require_system") as require,
                patch.object(controlled, "authorize_permission") as permission,
            ):
                controlled._guard(connection, actor, "forms", command)
                require.assert_called_once_with(connection, actor, "forms", supervise=supervise)
                if bom:
                    permission.assert_called_once_with(connection, actor, "edit_bom_drafts")
                else:
                    permission.assert_not_called()


def test_form_response_history_model_checks_each_prefix_and_rejects_stale_or_withdrawn_work():
    # An issued form accepts drafts, then one completion, then only corrections.
    # Withdrawal freezes unfinished work but signed history remains correctable.
    issue = {
        "code": "FI-7",
        "revision": 2,
        "definition": dict(instructions="", fields=[CHECK], file=None, pages=None, source=None, reference=None),
    }
    for trace in product(("draft", "complete", "correct", "withdraw"), repeat=4):
        saved = []
        withdrawn = False
        completed = False
        for action in trace:
            if action == "withdraw":
                withdrawn = True
                continue
            version = len(saved)
            latest = {"version": version, "stage": saved[-1][2]} if saved else None
            for expected in (version + 1, max(0, version - 1), version) if version else (1, 0):
                cursor = Cursor(issue | {"withdrawn": 2 if withdrawn else None}, latest)
                command = response(action, [("finish", "Fail")], expected, note="Hold for inspection.")
                allowed = {"correct"} if completed else {"draft", "complete"}
                if expected != version or action not in allowed or (withdrawn and not completed):
                    conflict = "stale_response" if expected != version or action not in allowed else "withdrawn_form"
                    with pytest.raises(ControlledConflict, match=conflict):
                        controlled._respond(cursor, WHO, command)
                    assert cursor.bindings == [(UUID(ISSUE),), (UUID(ISSUE),)]
                    continue
                receipt = controlled._respond(cursor, WHO, command)
                assert receipt == {"code": "FI-7", "revision": "2", "link_id": ISSUE, "version": str(version + 1)}
                assert len(cursor.bindings) == 3
                insert = cursor.bindings[-1]
                assert insert[:3] == (UUID(ISSUE), version + 1, action)
                assert insert[3].obj == [{"key": "finish", "value": "Fail"}]
                assert insert[4:] == (["finish"], command.note, command.reason, *WHO)
                saved.append(insert)
                completed |= action == "complete"
                assert [row[1] for row in saved] == list(range(1, len(saved) + 1))
                assert sum(row[2] == "complete" for row in saved) == int(completed)


def test_form_answer_permutations_require_fresh_signoffs_and_explain_every_exception():
    fields = approval(
        fields=[
            CHECK,
            {"key": "width", "label": "Width", "kind": "measurement", "required": True, "unit": "mm", "minimum": "3"},
            {"key": "ok", "label": "I checked", "kind": "signoff", "required": True},
        ]
    ).fields
    for stage, signed, reason in product(("draft", "complete", "correct"), (False, True), ("", "  ", "Rechecked")):
        if signed != (stage != "draft") or bool(reason.strip()) != (stage == "correct"):
            with pytest.raises(ValidationError):
                response(stage, [], signed=signed, reason=reason)
    for stage, verdict, width, proof, note in product(
        ("draft", "complete", "correct"),
        (None, "Pass", "Fail"),
        (None, "3.0000", "2.99999999"),
        (None, False, True),
        ("", "Hold"),
    ):
        items = [
            (key, value) for key, value in (("finish", verdict), ("width", width), ("ok", proof)) if value is not None
        ]
        expected = (["finish"] if verdict == "Fail" else []) + (["width"] if width == "2.99999999" else [])
        for order in permutations(items):
            command = response(stage, order, note=note)
            if (stage == "draft" and proof is not None) or (stage != "draft" and (len(order) < 3 or not proof)):
                with pytest.raises(ControlledConflict, match="invalid_response"):
                    command.validate_answers(fields)
            elif stage != "draft" and expected and not note:
                with pytest.raises(ControlledConflict, match="exception_note_required"):
                    command.validate_answers(fields)
            else:
                assert command.validate_answers(fields) == expected
                assert [(a.key, a.value) for a in command.answers] == list(order)
        if items:
            with pytest.raises(ValidationError):
                response(stage, [*items, items[0]], note=note)
    with pytest.raises(ControlledConflict, match="invalid_response"):
        response("draft", [("removed", "Pass")]).validate_answers(fields)


def test_form_decimals_are_inclusive_and_exact_at_wire_precision():
    # Expected order is computed on signed integers in units of 10^-8, not floats or Decimal.
    ticks = (-(10**23 - 1), -(10**22 + 1), -1, 0, 1, 10**22, 10**22 + 1, 10**23 - 1)

    def reading(tick):
        whole, fraction = divmod(abs(tick), 100_000_000)
        return ("-" if tick < 0 else "") + f"{whole}.{fraction:08d}"

    for low, high in product((*ticks, None), repeat=2):
        bounds = dict(
            key="probe",
            label="Probe",
            kind="measurement",
            required=True,
            unit="mm",
            minimum=None if low is None else reading(low),
            maximum=None if high is None else reading(high),
        )
        if low is not None and high is not None and low > high:
            with pytest.raises(ValidationError):
                ControlledField(**bounds)
            continue
        field = ControlledField(**bounds)
        for value in ticks:
            command = response("complete", [("probe", reading(value))], note="Checked")
            outside = (low is not None and value < low) or (high is not None and value > high)
            assert command.validate_answers([field]) == (["probe"] if outside else [])
            assert command.answers[0].value == reading(value)
        for malformed in ("1e2", "2 mm", "+1", "1,2", ".5", "1.", "0.000000000", "0" * 16, True):
            with pytest.raises(ControlledConflict, match="invalid_response"):
                response("draft", [("probe", malformed)]).validate_answers([field])
