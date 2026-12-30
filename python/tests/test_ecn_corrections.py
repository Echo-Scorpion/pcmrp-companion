"""An occurrence ID survives a reorder. A different bracket never inherits its decisions."""

from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service.bom_workspace import BomProblem
from book_builder.service.ecn_corrections import bom_corrections, requested, resolve, track


def bom(*lines):
    return dict(parent_part_number="LIFT", source_revision="B", revision=4, lines=list(lines))


def test_bracket_target_is_not_reassigned_to_another_occurrence_or_an_earlier_resolution():
    left = dict(line_id="left", item_number="010", part_number="BRACKET", quantity=1)
    right = left | dict(line_id="right")
    item = SimpleNamespace(line_id="right", field="quantity", note="Check right bracket count")
    submission = str(uuid4())
    original = bom(left, right)
    rows = requested(original, [item], submission, "Reviewer", "2026-12-10T12:00:00Z")
    assert rows[0]["original"]["position"] == 2 and rows[0]["open"]
    revised = bom(right | dict(quantity=2), left)
    current = track(revised, rows)
    assert current[0]["change"] == "moved" and current[0]["current"]["value"] == "2"
    decision = resolve(
        current, current[0]["id"], "Inspected both brackets", "Reviewer", "2026-12-11T12:00:00Z", str(uuid4())
    )
    assert not decision["open"] and rows[0]["open"]
    assert track(revised, [decision]) == [decision]
    removed = track(bom(left), [decision])[0]
    assert removed["open"] and removed["change"] == "deleted" and removed["current"] is None
    assert removed["decisions"][0]["reason"] == "Inspected both brackets"
    with pytest.raises(BomProblem):
        requested(bom(left), [item], submission, "Reviewer", "2026-12-12T12:00:00Z")


def test_resolving_the_part_unit_does_not_resolve_location_or_survive_another_unit_change():
    part = dict(part_number="SEAL", revision=2, proposed=dict(unit="FT", location="S1"))
    items = [SimpleNamespace(line_id=None, field=f, note="Check " + f) for f in ("unit", "location")]
    requests = requested(part, items, str(uuid4()), "Reviewer", "2026-12-10T12:00:00Z")
    changed = track(part | dict(proposed=dict(unit="EA", location="S1")), requests)
    resolved = resolve(
        changed, changed[0]["id"], "Compared to master", "Reviewer", "2026-12-11T12:00:00Z", str(uuid4())
    )
    assert not resolved["open"] and changed[1]["open"]
    assert track(part, [resolved])[0]["open"]
    with pytest.raises(BomProblem):
        resolve([resolved], resolved["id"], "Repeated", "Reviewer", "2026-12-12T12:00:00Z", str(uuid4()))


def test_approval_of_an_older_parallel_submission_cannot_clear_a_later_question():
    saved = bom(dict(line_id="rail", part_number="RAIL", quantity=2))
    issue = SimpleNamespace(line_id="rail", field="quantity", note="Check paired rails")
    returned = requested(saved, [issue], str(uuid4()), "Reviewer", "2026-12-10T12:00:00Z")
    events = [
        dict(action="return_bom", revision=4, corrections=returned),
        dict(action="approve", revision=3, corrections=None),
    ]
    db = SimpleNamespace(execute=lambda sql, params: events)
    assert bom_corrections(db, saved) == returned
    assert bom_corrections(db, saved | dict(revision=5)) == returned
    closed = resolve(returned, returned[0]["id"], "Count confirmed", "Reviewer", "2026-12-11T12:00:00Z", str(uuid4()))
    events.append(dict(action="approve", revision=4, corrections=[closed]))
    assert bom_corrections(db, saved) == [closed]
    assert bom_corrections(db, saved | dict(revision=5)) == []
