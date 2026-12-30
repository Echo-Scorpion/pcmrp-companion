"""Procedure library behavior through its public directory view and move command."""

import pytest

from book_builder.service.lean_values import LeanConflict
from book_builder.service.sop_order import Entry, Library, Move, folder_code


def example(extra=(), history=(), hidden=(), sites=False):
    return Library(
        [
            Entry("A2", "North / Rack", 1),
            Entry("A10", "North / Rack", 1),
            Entry("Q", "North / Rack / Inspection", 2),
            Entry("S", "North / Rack / Inspection / Press", 1),
            Entry("Z", "North / Tools", 1),
            *extra,
        ],
        history,
        set(hidden),
        sites=sites,
    )


RACK = folder_code("North / Rack")
TOOLS = folder_code("North / Tools")
INSPECT = folder_code("North / Rack / Inspection")
PRESS = folder_code("North / Rack / Inspection / Press")


def test_reorders_each_kind_and_promotes_the_subtree_without_changing_keys():
    before = example()
    history = []

    def commit(action, item, anchor=None):
        library = example(history=history)
        history.append(library.change(Move(snapshot=library.snapshot, action=action, item=item, anchor=anchor)))

    commit("before", "A10", "A2")
    commit("after", RACK, TOOLS)
    commit("promote", INSPECT)
    catalog = example(history=history)
    projection = catalog.project([RACK, TOOLS, INSPECT, PRESS], ["A10", "A2"], supervisor=True)
    assert projection.paths[INSPECT] == "North / Inspection"
    assert projection.paths[PRESS] == "North / Inspection / Press"
    assert before.snapshot != catalog.snapshot
    assert projection.positions[TOOLS] < projection.positions[RACK]
    assert projection.positions["A10"] < projection.positions["A2"]
    assert "S" not in projection.positions
    with pytest.raises(LeanConflict, match="stale_lean"):
        catalog.change(Move(snapshot=before.snapshot, action="promote", item=PRESS))


@pytest.mark.parametrize(
    ("variant", "error"),
    [
        (dict(extra=[Entry("B", "North / inspection / Press", 1)]), "sop_order_conflict"),
        (dict(extra=[Entry("B", "North / Inspection", None)]), "sop_order_conflict"),
        (dict(hidden=["S"]), "lean_missing"),
        (dict(extra=[Entry("B", "North / Rack / Inspection / New", None)]), "stale_lean"),
    ],
)
def test_partial_or_conflicting_move_is_refused(variant, error):
    current = example(**variant)
    with pytest.raises(LeanConflict, match=error):
        current.change(Move(snapshot=current.snapshot, action="promote", item=INSPECT))


def test_later_physical_folder_cannot_be_merged_silently_with_a_promoted_name():
    library = example()
    promoted = library.change(Move(snapshot=library.snapshot, action="promote", item=INSPECT))
    add = Entry("DIRECT", "North / Inspection", 1)
    library = example(extra=[add], history=[promoted])
    physical = folder_code(add.folder)
    view = library.project([physical, INSPECT, PRESS], ["S", "DIRECT"], supervisor=False)
    assert view.paths[physical] == "North / Inspection"
    assert view.paths[INSPECT] == "North / Rack / Inspection"
    assert view.paths[PRESS] == "North / Rack / Inspection / Press"
    assert view.snapshot is None


def test_a_pending_edit_does_not_rename_a_published_folder_or_insert_private_rank_gaps():
    library = example()
    changed = library.change(Move(snapshot=library.snapshot, action="promote", item=INSPECT))

    def read(extra):
        current = example(extra=extra, history=[changed])
        return current.project([TOOLS, INSPECT, PRESS], ["S", "Z"], supervisor=False)

    original = read([])
    assert original.paths[INSPECT] == "North / Inspection"
    assert read([Entry("S", "North / Inspection", None)]) == original
    assert read([Entry("A10", "North / A draft", None)]) == original


def test_site_root_is_never_removed_and_hidden_siblings_do_not_leave_rank_gaps():
    current = example(sites=True)
    with pytest.raises(LeanConflict, match="sop_site"):
        current.change(Move(snapshot=current.snapshot, action="promote", item=RACK))
    current = example(sites=True, hidden=["A2"])
    view = current.project([RACK], ["A10"], supervisor=False)
    public = example(sites=True, hidden=["A10"]).project([RACK], ["A2"], supervisor=False)
    assert view.positions["A10"] == public.positions["A2"]
    assert "A2" not in view.positions and view.snapshot is None
