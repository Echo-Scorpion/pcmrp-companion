"""Bounded checks on the real ECN capture decisions, with no native or database I/O."""

from contextlib import nullcontext
from datetime import UTC, datetime, timedelta, timezone
from itertools import permutations, product
from pathlib import Path
from types import SimpleNamespace

import pytest

from book_builder.service import ecn_capture as capture
from book_builder.service import ecn_plan_ledger as ledger
from book_builder.service.part_ecn import official_fields, source_master

NOW = datetime(2026, 3, 25, 16, 0, tzinfo=UTC)


@pytest.fixture
def parts(monkeypatch):
    rows = {key: dict(DESCRIPT="Wheel", PART_ASSY="P", REV_LEVEL="", UOM="EA", LOCATE="03") for key in ("A", "B")}
    reader = SimpleNamespace(
        get_part=rows.get,
        master_units={},
        categories=dict.fromkeys(rows, "Parts"),
        normalized_master_units=set(),
        select_policy=lambda _: None,
    )
    monkeypatch.setattr(ledger, "EngineeringSource", lambda *args: reader)
    generation = SimpleNamespace(
        generation_id="g",
        directory=Path("."),
        open_reader=lambda: nullcontext((reader, None)),
    )

    def receipt(number):
        proposed, _ = source_master(reader, number)
        ecn = dict(
            before=None,
            proposed=proposed,
            status="verified",
            revision=2,
            part_number=number,
            operation_id=f"operation-{number}",
            proposal_id=f"proposal-{number}",
        )
        return dict(
            kind="part",
            parent_part_number=number,
            revision=2,
            proposal_id=ecn["proposal_id"],
            details=dict(ecn=ecn),
            intent=official_fields(proposed),
        )

    return SimpleNamespace(rows=rows, reader=reader, receipt=receipt, generation=generation)


def test_invalid_part_evidence_does_not_suppress_an_independent_capture(parts):
    good = parts.receipt("B")
    for invalid in (None, [], "missing", {}, {"description": "Wheel"}, {"unit": 3}, {"unit": "EA"}):
        broken = parts.receipt("A")
        broken["details"]["ecn"]["proposed"] = invalid
        for pending in permutations([broken, good]):
            assert ledger._confirmed(parts.generation, {}, pending) == [good]
    for invalid in ("", {}, []):
        broken = parts.receipt("A")
        broken["details"]["ecn"]["before"] = invalid
        assert ledger._confirmed(parts.generation, {}, [broken, good]) == [good]


def test_verified_operation_without_native_readback_cannot_become_a_manual_match(parts):
    for readback in (None, ""):
        details = dict(kind="P", generation="g", operation_id="op", native_readback_sha256=readback)
        assert not capture.matches_bom(parts.reader, "A", "", details, "g")
    assert capture.matches_bom(parts.reader, "A", "", dict(kind="P", generation="g"), "g")


def test_retained_stock_units_preserve_native_case_only_when_normalized(parts):
    baseline = parts.receipt("A")
    ecn, target = baseline["details"]["ecn"], baseline["intent"]
    units = ("EA", "Ea", "eA", "ea", "EA ", "EÅ", "FT", "")
    for normalized, intended, observed in product((False, True), units, units):
        parts.reader.normalized_master_units = {"A"} if normalized else set()
        parts.reader.master_units["A"] = observed
        should_match = intended in units[:4] and (observed == intended or normalized and observed in units[:4])
        assert capture.matches_part(parts.reader, ecn, target | dict(unit=intended)) == should_match
    # Upper-case expansions of a non-ASCII unit are not evidence of a match.
    proposed = ecn["proposed"] | dict(unit="ß")
    parts.reader.master_units["A"] = "SS"
    assert not capture.matches_part(parts.reader, ecn | dict(proposed=proposed), target | dict(unit="SS"))


def test_part_capture_needs_a_verified_proposal_and_unchanged_master(parts):
    for creating, change in product(
        (True, False),
        (None, "description", "location", "kind", "unit", "part_type", "revision", "operation", "proposal", "status"),
    ):
        row = parts.rows["A"]
        row.update(DESCRIPT="Wheel", LOCATE="03", PART_ASSY="P", UOM="EA", REV_LEVEL="" if creating else "B")
        parts.reader.categories["A"] = "Parts"
        prior, fingerprint = source_master(parts.reader, "A")
        if not creating:
            row["DESCRIPT"] = "Wheel A"
        evidence = parts.receipt("A")
        ecn = evidence["details"]["ecn"]
        if not creating:
            ecn.update(before=prior, source_fingerprint=fingerprint)
        assert capture.matches_part(parts.reader, ecn, evidence["intent"])
        if change in ("operation", "proposal"):
            ecn[change + "_id"] = None
        elif change == "status":
            ecn["status"] = "approved"
        elif change == "part_type":
            parts.reader.categories["A"] = "Other"
        elif change:
            row.update(
                {
                    "description": dict(DESCRIPT="New"),
                    "location": dict(LOCATE="02"),
                    "kind": dict(PART_ASSY="A"),
                    "unit": dict(UOM="BX"),
                    "revision": dict(REV_LEVEL="C"),
                }[change]
            )
        assert capture.matches_part(parts.reader, ecn, evidence["intent"]) == (change is None), (creating, change)


def test_capture_window_is_strict_and_offset_independent():
    zone = timezone(timedelta(hours=-5))
    for saved, observed, captured, use_zone in product(
        (-2, 0, 1), (None, -3, -2, -1, 0, 1), (-3, -2, -1, 0, 1), (False, True)
    ):
        offset = timedelta(microseconds=1)
        details = {}
        if observed is not None:
            stamp = NOW + observed * offset
            details["native_observed_at"] = (stamp.astimezone(zone) if use_zone else stamp).isoformat()
        row = dict(action="part_ecn_verify", saved_at=NOW + saved * offset, details=details)
        expected = saved <= 0 and (saved if observed is None else observed) < captured <= 0
        assert capture.eligible(row, "g", NOW + captured * offset, NOW) == expected
    for stamp in ("", "unknown", "2026-01-01", {}, 1, []):
        row = dict(action="verify", saved_at=NOW, details=dict(native_observed_at=stamp))
        assert not capture.eligible(row, "g", NOW, NOW)
    for details in ("", [], None):
        assert not capture.eligible(dict(action="verify", saved_at=NOW, details=details), "g", NOW, NOW)
