"""Properties of the service's worksheet review and staging path. All evidence is synthetic."""

import json
from itertools import product
from types import SimpleNamespace

import pytest

from book_builder.service import bom_import_review as imports
from book_builder.service import bom_proposals, bom_workspace
from book_builder.service.bom_workspace_values import CandidateLines, StageBomChanges


def occurrence(key, *, item="", qty=1.0, ref="Port A", start=None, end=None, number="BRACKET"):
    return dict(
        line_id=key,
        part_number=number,
        item_number=item,
        quantity=qty,
        reference=ref,
        effective_from=start,
        effective_to=end,
    )


def candidate(*lines, revision=0, **extra):
    return CandidateLines.model_validate(
        dict(
            parent_part_number="CAB",
            source_fingerprint="a" * 64,
            expected_revision=revision,
            lines=lines,
            **extra,
        )
    )


def stage(incoming, preview, choices, mode="append"):
    return StageBomChanges.model_validate_json(
        json.dumps(
            dict(
                action="stage",
                kind="import",
                reason="Sheet 3",
                effective_date="2026-03-18",
                parents=[incoming.model_dump()],
                import_review=dict(mode=mode, comparison=preview["comparison"], choices=choices),
            )
        )
    )


@pytest.fixture
def worksheet(monkeypatch):
    header = dict(source_fingerprint="a" * 64, source_revision="A", source_lines=[], source_comment="Keep header")
    state = SimpleNamespace(header=header, latest=None, units={"BRACKET": "EA"}, prior=[])
    state.reader = SimpleNamespace(
        stock_units=lambda numbers: {number: state.units.get(number) for number in numbers},
        get_part=lambda number: {} if number in state.units else None,
        categories={"BRACKET": "Hardware"},
    )
    state.db = SimpleNamespace(execute=lambda *_: state.prior)
    monkeypatch.setattr(bom_workspace, "structure", lambda *_: (header, None, state.latest))
    return state


def test_missing_sheet_item_cannot_silently_double_an_edited_quantity(worksheet):
    sheet = worksheet
    sheet.header["source_lines"] = [occurrence("old", item="10") | {"unit": "EA"}]
    incoming = candidate(occurrence("incoming", qty=2.0))
    preview = imports.preview_import(sheet.db, sheet.reader, incoming, "append")
    with pytest.raises(bom_workspace.BomProblem) as error:
        imports.prepare_import(sheet.db, sheet.reader, stage(incoming, preview, {}))
    assert error.value.code == "bom_repeat_unconfirmed"
    (row,) = preview["rows"]
    assert (row["match"], row["prior_item"], row["prior_quantity"]) == ("edited", "10", 1.0)


def test_import_occurrence_identity_under_native_item_assignment(worksheet):
    sheet = worksheet
    saved = occurrence("saved", item="10", ref="port  A", start="2026-01-01") | {"unit": "EA"}
    for latest, item, qty, ref, start, end, unit in product(
        (False, True),
        ("", "  ", "10", "010", "20"),
        (1.0, 1.25, -0.5),
        (" Port A ", "Port B"),
        ("2026-01-01", None),
        ("2026-02-01", None),
        ("ea", "FT"),
    ):
        sheet.header["source_lines"] = [] if latest else [saved]
        sheet.latest = dict(revision=3, lines=[saved], header_comment="Existing") if latest else None
        line = occurrence("sheet", qty=qty, item=item, ref=ref, start=start, end=end)
        incoming = candidate(line, revision=3 if latest else 0, declared_units={"sheet": unit})
        (row,) = imports.preview_import(sheet.db, sheet.reader, incoming, "append")["rows"]
        same_position = item != "20" and ref != "Port B" and bool(start) and end is None
        expected = "exact" if qty == 1 else "edited"
        if not same_position:
            expected = "new"
        if unit == "FT":
            expected = "unit_changed"
        assert row["match"] == expected, (line, row, unit)
        assert row["prior_quantity"] == (1 if same_position else None)
        assert row["prior_revision"] == (incoming.expected_revision if same_position else None)


def test_import_choices_preserve_originals_and_only_declared_distinct_occurrences(worksheet):
    sheet = worksheet
    saved = occurrence("saved", item="10")
    sheet.header["source_lines"] = [saved]
    lines = [
        occurrence("first"),
        occurrence("second", qty=2.0),
        occurrence("third", ref="Port B"),
        occurrence("fourth", ref="Port B"),
    ]
    incoming = candidate(
        *lines,
        declared_units={line["line_id"]: "EA" for line in lines},
        declared_categories={line["line_id"]: "Hardware" for line in lines},
    )
    preview = imports.preview_import(sheet.db, sheet.reader, incoming, "append")
    assert [row["match"] for row in preview["rows"]] == ["exact", "edited", "new", "sheet_repeat"]
    for values in product((None, "skip", "distinct"), repeat=4):
        choices = {line["line_id"]: value for line, value in zip(lines, values, strict=True) if value}
        command = stage(incoming, preview, choices)
        if choices.keys() != {"first", "second", "fourth"}:
            with pytest.raises(bom_workspace.BomProblem) as error:
                imports.prepare_import(sheet.db, sheet.reader, command)
            assert error.value.code == "bom_repeat_unconfirmed"
            continue
        proposed, decisions, series = imports.prepare_import(sheet.db, sheet.reader, command)
        (parent,) = proposed.parents
        keep = [line for line in lines if choices.get(line["line_id"]) != "skip"]
        assert [line.model_dump() for line in parent.lines] == [saved, *keep]
        assert parent.header_comment == "Keep header" and series == "A"
        assert parent.declared_categories.keys() == parent.declared_units.keys() == {line["line_id"] for line in keep}
        assert [row["decision"] for row in decisions] == [value or "append" for value in values]
        assert sheet.header["source_lines"] == [saved] and command.parents == (incoming,)


def test_staged_import_rechecks_series_and_keeps_the_matching_proposal(worksheet):
    sheet = worksheet
    saved = occurrence("saved", item="10", qty=1.0)
    edited = occurrence("second", item="20", qty=2.0)

    def prior(line):
        dest = candidate(line, revision=5, declared_units={line["line_id"]: "EA"}).model_dump()
        return dict(
            proposal_id=line["line_id"],
            proposal=dict(import_series="A", parents=[dest], originals=[dict(parent_part_number="CAB", lines=[])]),
        )

    for series, item, qty in product(("A", "B"), ("", "010", "20", "30"), (1.0, 2.0, 3.0)):
        sheet.prior = [prior(edited), prior(saved)]
        sheet.header["source_revision"] = series
        incoming = candidate(occurrence("incoming", item=item, qty=qty))
        preview = imports.preview_import(sheet.db, sheet.reader, incoming, "append")
        (row,) = preview["rows"]
        if series != "A" or item == "30":
            assert row["match"] == "new" and not row["prior_proposal_id"]
            continue
        match = saved if item == "010" or (not item and qty == 1.0) else edited
        assert row["match"] == ("prior_import" if qty == match["quantity"] else "edited")
        assert (row["prior_proposal_id"], row["prior_quantity"]) == (match["line_id"], match["quantity"])
        assert row["prior_revision"] == 5
        with pytest.raises(bom_workspace.BomProblem) as error:
            imports.prepare_import(sheet.db, sheet.reader, stage(incoming, preview, {}))
        assert error.value.code == "bom_repeat_unconfirmed"


@pytest.fixture
def legacy_sheet(worksheet, monkeypatch):
    """Keep the actual staged payload as the next prior-import query result."""

    def store(_db, _actor, key, state, proposal):
        assert state == "staged"
        worksheet.prior.insert(0, dict(proposal_id=str(key), proposal=proposal))

    monkeypatch.setattr(bom_proposals, "store_proposal", store)
    return worksheet


def _legacy_stage(sheet, *parents):
    command = StageBomChanges.model_validate_json(
        json.dumps(
            dict(
                action="stage",
                kind="import",
                reason="Supplier correction",
                effective_date="2026-03-18",
                parents=[parent.model_dump() for parent in parents],
            )
        )
    )
    assert command.import_review is None
    return bom_proposals.change_proposal(sheet.db, sheet.reader, None, command)


@pytest.mark.parametrize("item", ["10", "010", ""])
def test_legacy_staged_only_quantity_correction_can_be_restaged(legacy_sheet, item):
    # As in test_staged_changes_replay_reversal_and_cross_parent_atomic_failure,
    # a staged multi-parent set can be corrected against the same untouched destination.
    sheet = legacy_sheet
    other = candidate(occurrence("other", number="MISSING")).model_copy(update={"parent_part_number": "BASE"})
    first = _legacy_stage(sheet, candidate(occurrence("first", item="10")), other)
    assert first["status"] == "staged" and first["warnings"]
    corrected = candidate(occurrence("incoming", item=item, qty=2.0))
    preview = imports.preview_import(sheet.db, sheet.reader, corrected, "append")
    (row,) = preview["rows"]
    assert (row["match"], row["prior_proposal_id"], row["prior_quantity"]) == ("edited", first["proposal_id"], 1.0)
    with pytest.raises(bom_workspace.BomProblem) as error:
        imports.prepare_import(sheet.db, sheet.reader, stage(corrected, preview, {}))
    assert error.value.code == "bom_repeat_unconfirmed"

    fixed_other = candidate(occurrence("fixed")).model_copy(update={"parent_part_number": "BASE"})
    second = _legacy_stage(sheet, corrected, fixed_other)
    assert second["status"] == "staged" and not second["warnings"]
    assert second["proposal_id"] != first["proposal_id"]
    assert [entry["proposal"]["parents"][0]["lines"][0]["quantity"] for entry in sheet.prior] == [2.0, 1.0]
    assert sheet.latest is None and not sheet.header["source_lines"]


@pytest.mark.parametrize("item", ["10", "010", ""])
def test_identical_stage_cannot_hide_an_edited_saved_position_from_legacy_append(legacy_sheet, item):
    # Extend the legacy append guard in pilot_tests/test_bom_import_review.py to a
    # saved position where an earlier stage has exactly the requested usage.
    sheet = legacy_sheet
    first = _legacy_stage(sheet, candidate(occurrence("first", item="10")))
    saved = occurrence("saved", item="10", qty=2.0)
    sheet.latest = dict(revision=1, lines=[saved], header_comment="Assembly")
    incoming = occurrence("incoming", item=item, qty=1.0)
    append = candidate(saved, incoming, revision=1, header_comment="Assembly")
    with pytest.raises(bom_workspace.BomProblem) as error:
        _legacy_stage(sheet, append)
    assert (error.value.status, error.value.code) == (409, "bom_repeat_unconfirmed")
    assert [entry["proposal_id"] for entry in sheet.prior] == [first["proposal_id"]]

    # The reviewed route may explicitly append a distinct occurrence and must keep the saved one.
    proposed = candidate(incoming, revision=1)
    preview = imports.preview_import(sheet.db, sheet.reader, proposed, "append")
    with pytest.raises(bom_workspace.BomProblem) as error:
        imports.prepare_import(sheet.db, sheet.reader, stage(proposed, preview, {}))
    assert error.value.code == "bom_repeat_unconfirmed"
    confirmed = stage(proposed, preview, {"incoming": "distinct"})
    result, decisions, _ = imports.prepare_import(sheet.db, sheet.reader, confirmed)
    assert [row.model_dump() for row in result.parents[0].lines] == [saved, incoming]
    assert [row["decision"] for row in decisions] == ["distinct"]


def test_import_permissions_do_not_transfer_after_preview(worksheet):
    sheet = worksheet
    lines = [occurrence("first"), occurrence("second")]
    for mode in ("append", "replace"):
        incoming = candidate(*lines)
        preview = imports.preview_import(sheet.db, sheet.reader, incoming, mode)
        choices = {"second": "distinct"} if mode == "append" else {}
        approved = stage(incoming, preview, choices, mode)
        result, decisions, _ = imports.prepare_import(sheet.db, sheet.reader, approved)
        assert result.parents[0].lines == incoming.lines
        assert [v["decision"] for v in decisions] == (["append", "distinct"] if mode == "append" else ["replace"] * 2)
        for update in (
            dict(line_id="other"),
            dict(quantity=-1.0),
            dict(item_number="10"),
            dict(reference="Other"),
            dict(effective_from="2026-03-01"),
            dict(effective_to="2026-05-01"),
        ):
            changed = candidate(lines[0] | update, lines[1])
            with pytest.raises(bom_workspace.BomProblem) as error:
                imports.prepare_import(sheet.db, sheet.reader, stage(changed, preview, choices, mode))
            assert error.value.code == "stale_bom"
        other_mode = "replace" if mode == "append" else "append"
        with pytest.raises(bom_workspace.BomProblem) as error:
            imports.prepare_import(sheet.db, sheet.reader, stage(incoming, preview, choices, other_mode))
        assert error.value.code == "stale_bom"
        for target, key, value in (
            (sheet.header, "source_revision", "B"),
            (sheet.header, "source_fingerprint", "b" * 64),
            (sheet.units, "BRACKET", "FT"),
            (sheet.reader.categories, "BRACKET", "Plastic"),
        ):
            old = target[key]
            target[key] = value
            with pytest.raises(bom_workspace.BomProblem) as error:
                imports.prepare_import(sheet.db, sheet.reader, approved)
            assert error.value.code == "stale_bom"
            target[key] = old
