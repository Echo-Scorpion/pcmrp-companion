"""Exercise queue decisions against bounded permutations of service event results."""

from copy import deepcopy
from datetime import UTC, datetime, timedelta, timezone
from itertools import permutations, product
from types import SimpleNamespace

import pytest

from book_builder.service import bom_change_progress as progress
from book_builder.service import ecn_corrections as corrections
from book_builder.service import ecn_waiting as waiting
from book_builder.service.bom_workspace import BomProblem

TODAY = datetime(2026, 3, 20, tzinfo=UTC)


def proposal(number, revision, status, *, series="A", kind="bom"):
    return dict(
        kind=kind,
        status=status,
        proposal_id=f"{kind}-{number}-{series}-{revision}",
        part_number=number,
        source_revision=series,
        revision=revision,
    )


def test_child_review_uses_release_ready_revision_in_its_series_even_after_a_newer_edit():
    released = proposal("BRACKET", 1, "verified")
    approved = proposal("BRACKET", 2, "approved")
    submitted = proposal("BRACKET", 3, "submitted")
    unrelated = [
        proposal("BRACKET", 8, "approved", series="B"),
        proposal("BRACKET", 9, "approved", kind="part"),
        proposal("NEAR", 10, "approved"),
    ]
    for order in permutations([released, approved, submitted, *unrelated]):
        index = waiting.child_bom_index(order)
        for requirement, match, owner in (
            ("approval", approved, "Release operator"),
            ("capture", released, "Source capture"),
            ("changed", None, "Engineering editor"),
        ):
            dependency = waiting.child_bom_dependency(index, "BRACKET", "A", requirement)
            assert waiting.waiting_role(dict(status="preliminary", dependencies=[dependency])) == owner
            if match is None:
                assert dependency["proposal_id"] is None and "bom_target" not in dependency
            else:
                assert dependency["proposal_id"] == match["proposal_id"]
                assert dependency["bom_target"] == dict(
                    parent_part_number="BRACKET", source_revision="A", revision=match["revision"]
                )
    for included, owner in (([], "Engineering editor"), ([submitted], "Engineering approver")):
        index = waiting.child_bom_index([*unrelated, *included])
        dependency = waiting.child_bom_dependency(index, "BRACKET", "A", "approval")
        assert waiting.waiting_role(dict(status="preliminary", dependencies=[dependency])) == owner


def test_waiting_order_uses_instants_not_clock_text_and_keeps_blocked_work_visible():
    rows = []
    for n, (blocked, hours) in enumerate(((True, -8), (False, -4), (True, 1), (False, 6))):
        stamp = (TODAY + timedelta(hours=hours)).astimezone(timezone(timedelta(hours=-10 if n % 2 else 10)))
        rows.append(
            proposal(str(n), 1, "submitted")
            | dict(
                submitted_at=stamp.isoformat(),
                dependencies=[dict(requirement="approval")] if blocked else [],
            )
        )
    before = deepcopy(rows)
    for order in permutations(rows):
        for mode, expected in (("actionable", "1302"), ("oldest", "0123"), ("newest", "3210")):
            actual = list(order)
            waiting.order_queue(actual, "submitted", mode)
            assert "".join(row["part_number"] for row in actual) == expected
        assert rows == before


def event(number, revision, action, *, series="A", event_id=None):
    return dict(
        parent_part_number=number,
        source_revision=series,
        revision=revision,
        action=action,
        saved_at=TODAY,
        event_id=event_id or f"{number}-{series}-{revision}",
        status={"submit": "submitted", "approve": "approved", "verify": "verified", "return_bom": "preliminary"}[
            action
        ],
        returned=dict(reason="Update usage", corrections=[dict(note="Which bracket?")])
        if action == "return_bom"
        else None,
    )


def test_bulk_history_supersedes_only_active_earlier_siblings_of_the_approved_design():
    for previous, number, series, later, decision in product(
        ("submit", "approve", "verify", "return_bom"),
        ("CAB", "OTHER"),
        ("A", "B"),
        (1, 3),
        ("submit", "approve"),
    ):
        events = [event("CAB", 2, "submit")]
        if previous in ("approve", "verify"):
            events.append(event("CAB", 2, "approve"))
        if previous in ("verify", "return_bom"):
            events.append(event("CAB", 2, previous))
        events.append(event(number, later, "submit", series=series))
        if decision == "approve":
            events.append(event(number, later, "approve", series=series))
        audit = progress._lifecycles(SimpleNamespace(execute=lambda *_, rows=events: rows), ["CAB", "OTHER"])
        original = audit["CAB", "A", 2]
        newer_approved = number == "CAB" and series == "A" and later == 3 and decision == "approve"
        expected = {"submit": "submitted", "approve": "approved", "verify": "verified", "return_bom": "returned"}[
            previous
        ]
        if previous in ("submit", "approve") and newer_approved:
            expected = "superseded"
        assert original["status"] == expected
        assert original["submission_id"] == "CAB-A-2"
        assert ("verified_at" in original) == (previous == "verify")
        assert ("returned" in original) == (previous == "return_bom")
        if previous == "return_bom":
            assert original["returned"]["corrections"] == [dict(note="Which bracket?")]


def draft(revision, ids=("left", "center", "right")):
    return dict(
        parent_part_number="CAB",
        revision=revision,
        source_revision="A",
        header_comment="Rev A",
        lines=[dict(line_id=key, part_number="BRACKET", item_number="10", quantity=1.0, reference=key) for key in ids],
    )


def feedback(saved, key="center", field="quantity"):
    request = SimpleNamespace(field=field, line_id=key, note="Check this value")
    (row,) = corrections.requested(saved, [request], f"submit-{saved['revision']}", "Reviewer", TODAY.isoformat())
    return row


def test_answer_follows_the_occurrence_and_reopens_only_when_the_checked_point_changes():
    ids = ("left", "center", "right")
    original = draft(1)
    question = feedback(original)
    answer = corrections.resolve([question], question["id"], "Drawing", "Engineer", TODAY.isoformat(), "submit-2")
    frozen = deepcopy(answer)
    assert question["open"] and not answer["open"]
    with pytest.raises(BomProblem) as error:
        corrections.resolve([answer], answer["id"], "again", "Editor", TODAY.isoformat(), "submit-2")
    assert error.value.code == "ecn_correction_changed"
    for size in range(4):
        for order in permutations(ids, size):
            for field, value in (
                ("quantity", 1),
                ("quantity", -0.25),
                ("part_number", "OTHER"),
                ("item_number", "11"),
                ("reference", "Away"),
            ):
                saved = draft(3, order)
                for line in saved["lines"]:
                    if line["line_id"] == "center":
                        line[field] = value
                    else:
                        line["quantity"] = 12.0
                (tracked,) = corrections.track(saved, [answer])
                if "center" not in order:
                    expected = "deleted"
                    assert tracked["current"] is None
                elif field == "part_number":
                    expected = "replaced"
                elif order[1:2] != ("center",):
                    expected = "moved"
                elif field == "item_number" or value == -0.25:
                    expected = "changed"
                else:
                    expected = "unchanged"
                assert tracked["change"] == expected
                assert tracked["open"] == (expected != "unchanged")
                if tracked["open"]:
                    with pytest.raises(BomProblem) as error:
                        corrections.require_closed([tracked])
                    assert error.value.code == "ecn_correction_open"
                else:
                    corrections.require_closed([tracked])
                assert tracked["original"] == question["original"] and tracked["decisions"] == frozen["decisions"]
                assert answer == frozen


def test_earlier_approval_preserves_newer_correction_requests_in_all_return_orders():
    for order, approved in product(permutations((1, 2, 3)), (1, 2, 3)):
        events = [dict(action="return_bom", revision=r, corrections=[feedback(draft(r))]) for r in order]
        db = SimpleNamespace(execute=lambda *_, rows=events: rows)
        saved = draft(4)
        assert {row["revision"] for row in corrections.bom_corrections(db, saved)} == {1, 2, 3}
        events.append(dict(action="approve", revision=approved, corrections=[]))
        after = corrections.bom_corrections(db, saved)
        assert {row["revision"] for row in after} == set(range(approved + 1, 4))
        assert all(row["open"] and row["proposal_id"] == f"submit-{row['revision']}" for row in after)


def test_part_field_review_never_transfers_to_another_field_or_number():
    fields = dict(description="Wheel", location="03", part_kind="P", part_type="Hardware", unit="EA")
    before = dict(part_number="BRACKET", revision=1, proposed=fields)
    edits = dict(description="Wheel A", location="04", part_kind="A", part_type="Kit", unit="BOX")
    for asked, changed, renumbered in product(fields, fields, (False, True)):
        question = feedback(before, None, asked)
        answer = corrections.resolve([question], question["id"], "Checked", "Editor", TODAY.isoformat(), "submit-2")
        updated = before | dict(
            part_number="NEW" if renumbered else "BRACKET", proposed=fields | {changed: edits[changed]}
        )
        (tracked,) = corrections.track(updated, [answer])
        assert tracked["open"] == (asked == changed or renumbered)
        assert tracked["original"]["value"] == fields[asked]
        assert tracked["current"]["value"] == updated["proposed"][asked]
