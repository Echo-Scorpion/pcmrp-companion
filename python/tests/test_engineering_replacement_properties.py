"""Bulk replacement decisions must account for every dated occurrence without spreading edits."""

from copy import deepcopy
from datetime import date
from itertools import product
from types import SimpleNamespace

import pytest

from book_builder.service import bom_bulk_review as bulk
from book_builder.service import bom_workspace as workspace
from book_builder.service.bom_values import EngineeringBomLine
from book_builder.service.bom_workspace_values import StageBomChanges

DAY = date(2026, 3, 15)
PARENTS = ("CAB", "BASE")


def line(key, start=None, end=None):
    return dict(
        line_id=key,
        part_number="BRACKET",
        reference=key,
        item_number="10",
        quantity=1.0,
        effective_from=start,
        effective_to=end,
    )


@pytest.fixture
def catalog(monkeypatch):
    current = {
        number: dict(
            source_revision="R",
            source_fingerprint=letter * 64,
            source_comment="Assembly",
            source_lines=[line("left"), line("right")],
        )
        for number, letter in zip(PARENTS, ("a", "b"), strict=True)
    }
    drafts = {}
    units = dict(BRACKET="EA", ROD="FT")
    reader = SimpleNamespace(
        get_part=lambda _: dict(REV_LEVEL="R"),
        stock_units=lambda _: units,
        copy_parents={"BRACKET": PARENTS},
    )
    db = SimpleNamespace(execute=lambda *_: list(drafts.values()))

    def source(_reader, number, *, analysis_only):
        header = current[number]
        return header, [EngineeringBomLine.model_validate(row) for row in header["source_lines"]]

    monkeypatch.setattr(bulk, "source_structure", source)
    monkeypatch.setattr(workspace, "structure", lambda _r, _db, n: (current[n], None, drafts.get(n)))
    return SimpleNamespace(
        current=current,
        drafts=drafts,
        units=units,
        db=db,
        reader=reader,
        preview=lambda: bulk.replacement_comparison(db, reader, "BRACKET", "ROD", DAY),
    )


def command(catalog, preview, selection, skip="Keep old"):
    parents = []
    for parent in PARENTS:
        if not any(number == parent for number, _ in selection):
            continue
        source = catalog.current[parent]
        latest = catalog.drafts.get(parent)
        existing = latest["lines"] if latest else source["source_lines"]
        lines = deepcopy(existing)
        for row in lines:
            key = parent, row["line_id"]
            if key in selection:
                row.update(part_number="ROD", quantity=selection[key])
        parents.append(
            dict(
                parent_part_number=parent,
                expected_revision=latest["revision"] if latest else 0,
                source_fingerprint=source["source_fingerprint"],
                header_comment="Assembly",
                lines=lines,
            )
        )
    return StageBomChanges.model_validate(
        dict(
            action="stage",
            kind="replacement",
            effective_date=DAY,
            parents=tuple(parent | {"lines": tuple(parent["lines"])} for parent in parents),
            reason="Use rod",
            replacement_review=dict(
                from_part="BRACKET", to_part="ROD", comparison=preview["comparison"], skip_reason=skip
            ),
        )
    )


def test_each_parent_occurrence_has_one_replacement_or_explained_skip(catalog):
    preview = catalog.preview()
    keys = list(product(PARENTS, ("left", "right")))
    original = deepcopy(catalog.current)
    for mask, skip in product(range(1, 16), ("", "Keep old")):
        selected = {key: 0.0 if i == 0 else -0.125 * i for i, key in enumerate(keys) if mask & (1 << i)}
        proposal = command(catalog, preview, selected, skip)
        if mask != 15 and not skip:
            with pytest.raises(workspace.BomProblem) as error:
                bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
            assert error.value.code == "bom_disposition_required"
            continue
        _, rows = bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
        assert len(rows) == len(keys)
        assert {(row["part_number"], row["line_id"]) for row in rows} == set(keys)
        for row in rows:
            key = row["part_number"], row["line_id"]
            assert row["disposition"] == ("staged" if key in selected else "skipped")
            assert row["reason"] == ("Use rod" if key in selected else skip)
            assert row["replacement_quantity"] == selected.get(key)
            assert (row["quantity"], row["unit"], row["replacement_unit"]) == (1.0, "EA", "FT")
        assert catalog.current == original


def test_direct_usage_dates_are_inclusive_and_stale_drafts_cannot_be_selected(catalog):
    dates = (None, "2026-03-14", "2026-03-15", "2026-03-16")
    assert len(catalog.preview()["parents"]) == 4
    for start, end in product(dates, dates):
        catalog.current["CAB"]["source_lines"] = [line("left", start, end)]
        preview = catalog.preview()
        in_scope = start != "2026-03-16" and end != "2026-03-14"
        assert [row["part_number"] for row in preview["parents"]].count("CAB") == int(in_scope)
    catalog.current["CAB"]["source_lines"] = [line("left"), line("right")]
    catalog.drafts["CAB"] = dict(
        parent_part_number="CAB",
        source_revision="R",
        source_fingerprint="c" * 64,
        header_comment="Assembly",
        revision=2,
        lines=[line("left")],
    )
    preview = catalog.preview()
    proposal = command(catalog, preview, {("BASE", "right"): 1.25})
    _, rows = bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
    stale = [row for row in rows if row["disposition"] == "stale"]
    assert {(row["part_number"], row["line_id"]) for row in stale} == {("CAB", "left"), ("CAB", "right")}
    assert all(row["reason"] for row in stale)
    for key in ("left", "right"):
        proposal = command(catalog, preview, {("CAB", key): 2.0})
        with pytest.raises(workspace.BomProblem) as error:
            bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
        assert error.value.code == "stale_bom"


def test_replacement_preview_cannot_survive_a_changed_sibling_unit_or_parent(catalog):
    selection = {("CAB", "right"): 1.25}
    preview = catalog.preview()
    proposal = command(catalog, preview, selection)
    _, before = bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
    for parent, id_ in product(PARENTS, (0, 1)):
        row = catalog.current[parent]["source_lines"][id_]
        for target, key, value in (
            (row, "quantity", 1.5),
            (row, "item_number", "21"),
            (row, "reference", "Elsewhere"),
            (row, "effective_from", "2026-03-15"),
            (row, "effective_to", "2026-03-16"),
            (catalog.current[parent], "source_fingerprint", "d" * 64),
            (catalog.units, "BRACKET", "PK"),
            (catalog.units, "ROD", "IN"),
        ):
            saved = target[key]
            target[key] = value
            with pytest.raises(workspace.BomProblem) as error:
                bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
            assert error.value.code == "stale_bom"
            target[key] = saved
            _, restored = bulk.replacement_dispositions(catalog.db, catalog.reader, proposal)
            assert restored == before
