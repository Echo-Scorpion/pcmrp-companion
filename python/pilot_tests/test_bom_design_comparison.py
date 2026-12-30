"""Two engineering design states are compared in their parent occurrence context."""

from book_builder.service.bom_design_comparison import align_designs


def line(part, key, position, *, root="FRAME", parent=None, item=None, qty=1, unit="EA", instruction=""):
    return dict(
        part_number=part,
        occurrence_path=(*(parent["occurrence_path"] if parent else ()), key),
        path=(*(parent["path"] if parent else (root,)), part),
        position_path=(*(parent["position_path"] if parent else ()), position),
        position=position,
        item_number=key if item is None else item,
        quantity=qty,
        unit=unit,
        extended=qty * (parent["extended"] if parent else 3),
        reference=instruction,
        effective_from=None,
        effective_to=None,
        revision="A",
        description=part,
        category="",
    )


def test_find_surviving_occurrences_uses_relative_order_and_explains_renumbering():
    before = [line("SEAL", k, i) for i, k in enumerate(["left", "right", "rear", "front"], 1)]
    after = [
        line("OTHER", "inserted", 1),
        line("SEAL", "front", 2),
        line("SEAL", "left", 3),
        line("SEAL", "right", 4),
    ]
    rows = align_designs(before, after, "occurrence", same_root=True)
    assert {row["before"]["item_number"]: row["change"] for row in rows if row["before"]} == {
        "left": "unchanged",
        "right": "unchanged",
        "front": "moved",
        "rear": "removed",
    }
    assert [row["after"]["item_number"] for row in rows if row["change"] == "added"] == ["inserted"]
    after[2]["item_number"] = "44"
    rows = align_designs(before, after, "occurrence", same_root=True)
    assert next(row for row in rows if row["before"] == before[0])["change"] == "review"


def test_pairing_uses_matched_parents_and_preserves_both_missing_subtrees():
    frame = line("FRAME", "a", 1, root="OLD", item="1")
    new_frame = line("FRAME", "b", 1, root="NEW", item="1")
    left = line("BRACE", "other", 2, root="OLD", item="2")
    right = line("STRUT", "other", 2, root="NEW", item="2")
    old = [
        frame,
        line("BOLT", "x", 1, parent=frame),
        left,
        line("BOLT", "x", 1, parent=left),
    ]
    new = [
        new_frame,
        line("BOLT", "x", 1, parent=new_frame, qty=-2, unit="FT"),
        right,
        line("BOLT", "x", 1, parent=right),
    ]
    pairs = align_designs(old, new, "part", same_root=False)
    assert [(row["change"], row["parent_index"]) for row in pairs] == [
        ("unchanged", None),
        ("review", 0),
        ("removed", None),
        ("removed", 2),
        ("added", None),
        ("added", 4),
    ]
    assert pairs[1]["fields"] == ["quantity", "extended", "unit"]
    assert "unit" in pairs[1]["reason"].lower()
    paired_by_item = align_designs(old, new, "item", same_root=False)
    assert paired_by_item[2]["fields"] == ["part_number"]
    assert paired_by_item[2]["reason"] == "Same item under matched parent"


def test_ambiguous_repeated_occurrences_remain_visible_and_unpaired():
    previous = [line("WASHER", f"old-{i}", i, item="01") for i in (1, 2)]
    current = [line("WASHER", f"new-{i}", i, item="01") for i in (1, 2)]
    pairs = align_designs(previous, current, "part", same_root=True)
    assert len(pairs) == 4
    assert {p["change"] for p in pairs} == {"review"}
    assert all(bool(row["before"]) != bool(row["after"]) for row in pairs)


def test_parent_unit_change_does_not_confirm_matching_extended_quantities():
    old = line("BAG", "one", 1, unit="EA")
    new = line("BAG", "one", 1, unit="BOX")
    child = line("BOLT", "two", 1, parent=old, qty=4)
    pairs = align_designs([old, child], [new, child], "occurrence", same_root=True)
    assert [row["change"] for row in pairs] == ["review", "review"]
    assert "parent unit" in pairs[1]["reason"]
