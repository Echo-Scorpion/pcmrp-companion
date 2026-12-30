"""Bounded service properties for part identity, downstream review and ECN transitions."""

from copy import deepcopy
from itertools import permutations, product
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest

from book_builder.service import (
    assembly_copy_reservations,
    assembly_copy_workspace,
    bom_direct_release,
    bom_workspace,
    part_ecn,
    part_impact,
    part_review,
)
from book_builder.service.bom_workspace import BomProblem
from book_builder.service.part_ecn_values import PartDecision, ReadPartReview, ReturnPart, ReviewPart, SavePart

OTHER_ID = str(UUID(int=1))
MASTER = dict(DESCRIPT="Wheel", UOM="EA", PART_ASSY="P", LOCATE="03", REV_LEVEL="A")
FIELDS = dict(description="Fork", unit="EA", location="04", part_kind="P", part_type="")


@pytest.fixture
def service(monkeypatch):
    """Replace external locks, event I/O, access and source reads, leaving all transition checks in place."""
    log = []
    parts = {"WHEEL": MASTER.copy()}
    base = SimpleNamespace(
        parts=parts,
        get_part=parts.get,
        categories={},
        master_units={},
        normalized_master_units=set(),
        description_keys={"WHEEL": ("wheel",)},
    )
    reader = SimpleNamespace(base=base, parts=parts, get_part=parts.get, parents_with_components=lambda _: [])
    state = SimpleNamespace(db=SimpleNamespace(execute=lambda *_: []), reader=reader, log=log, drafts=[], impacts=[])
    monkeypatch.setattr(bom_direct_release, "parent_lock", lambda *_: True)
    monkeypatch.setattr(assembly_copy_reservations, "copy_in_flight", lambda *_: False)
    monkeypatch.setattr(assembly_copy_workspace, "reserved_numbers", lambda *_: set())
    monkeypatch.setattr(bom_workspace, "last_event", lambda *_: None)
    monkeypatch.setattr(part_ecn, "actor_time", lambda *_: ("Editor", "2026-12-01T12:00:00+00:00"))
    monkeypatch.setattr(part_review, "authorize_permission", lambda *_: None)
    monkeypatch.setattr(part_review, "_supplier_key", lambda *_: None)
    monkeypatch.setattr(part_review, "_drafts", lambda *_: state.drafts)
    monkeypatch.setattr(part_review, "_quantities", lambda *args, **kwargs: (deepcopy(state.impacts), {}))

    def record(_db, _actor, number, _series, revision, action, status, details):
        assert number == details["ecn"]["part_number"] and revision == details["ecn"]["revision"]
        assert details["ecn"]["status"] == status
        log.append((action, deepcopy(details["ecn"])))

    def latest(_db, number):
        return next((ecn for _, ecn in reversed(log) if ecn["part_number"] == number), None)

    monkeypatch.setattr(part_ecn, "event", record)
    monkeypatch.setattr(part_ecn, "latest_part_ecn", latest)
    state.run = lambda command: part_ecn.change_part(state.db, reader, None, command)
    state.review = lambda command: part_review.part_review(state.db, reader, None, command)["review"]
    return state


def save_command(service, mode, number="NEW", **options):
    original = "WHEEL" if mode == "duplicate" else number if mode == "edit" else None
    source = part_ecn.source_master(service.reader, original)[1] if original else None
    defaults = dict(
        action="save_part",
        part_number=number,
        source_part_number=original,
        mode=mode,
        source_fingerprint=source,
        fields=FIELDS,
    )
    return SavePart.model_validate(defaults | options)


def transition(receipt, action, **overrides):
    return ReviewPart.model_validate(
        dict(
            action=action,
            part_number=receipt["parents"][0],
            proposal_id=receipt["proposal_id"],
            expected_revision=receipt["revision"],
            reason="Approved drawing",
        )
        | overrides
    )


def blocked(service, command, code):
    original = deepcopy(service.log)
    with pytest.raises(BomProblem) as problem:
        service.run(command)
    assert problem.value.code == code
    assert service.log == original


@pytest.mark.parametrize(("mode", "number"), [("create", "NEW"), ("duplicate", "NEW"), ("edit", "WHEEL")])
def test_only_the_current_part_proposal_can_advance_in_order(service, mode, number):
    first = service.run(save_command(service, mode, number))
    second = service.run(save_command(service, mode, number, expected_revision=1, fields=FIELDS | dict(location="05")))
    assert first["proposal_id"] != second["proposal_id"] and (first["revision"], second["revision"]) == (1, 2)
    for stage, allowed in (("preliminary", "submit_part"), ("submitted", "approve_part"), ("approved", None)):
        assert service.log[-1][1]["status"] == stage
        for action, revision, identity in product(
            ("submit_part", "approve_part"), (1, 2, 3), (first["proposal_id"], second["proposal_id"], OTHER_ID)
        ):
            command = transition(second, action, expected_revision=revision, proposal_id=identity)
            if revision != 2 or identity != second["proposal_id"]:
                blocked(service, command, "stale_bom")
            elif action != allowed:
                blocked(service, command, "invalid_bom_transition")
        if allowed:
            advanced = service.run(transition(second, allowed))
            assert advanced["proposal_id"] == second["proposal_id"] and advanced["revision"] == 2
    assert [row["status"] for _, row in service.log] == ["preliminary", "preliminary", "submitted", "approved"]
    assert service.log[0][1]["proposed"]["location"] == "04"


@pytest.mark.parametrize("mode", ["create", "duplicate"])
def test_renumbered_part_requires_its_own_distinction_and_rechecks_future_matches(service, mode):
    service.drafts = [dict(part_number="FORK", description="Fork", unit="EA", status="submitted")]
    request = ReadPartReview(action="part_review", mode=mode, part_number="NEW", fields=FIELDS)
    review = service.review(request)
    first_decision = PartDecision(digest=review["digest"], distinction="Different tooth spacing")
    original = service.run(save_command(service, mode, decision=first_decision))
    service.run(transition(original, "submit_part"))
    service.reader.parts["NEW"] = MASTER.copy()
    fingerprint = part_ecn.source_master(service.reader, "NEW")[1]
    returned = service.run(
        ReturnPart(
            action="return_part",
            part_number="NEW",
            expected_revision=1,
            proposal_id=original["proposal_id"],
            source_fingerprint=fingerprint,
            replacement_part_number="NEXT",
            reason="Number was taken",
        )
    )
    assert returned["revision"] == 1 and returned["parents"] == ["NEXT"]
    assert service.log[-2][1]["status"] == "returned"
    assert service.log[-1][1]["review"]["distinction"] == ""
    blocked(service, transition(returned, "submit_part"), "part_review_required")
    blocked(
        service,
        save_command(service, mode, "NEXT", expected_revision=1, decision=first_decision),
        "part_review_changed",
    )
    review = service.review(request.model_copy(update=dict(part_number="NEXT")))
    decision = PartDecision(digest=review["digest"], distinction="Narrower teeth")
    current = service.run(save_command(service, mode, "NEXT", expected_revision=1, decision=decision))
    service.drafts.append(dict(part_number="UNSEEN", description="Fork", unit="PK", status="preliminary"))
    blocked(service, transition(current, "submit_part"), "part_review_changed")
    service.drafts.pop()
    service.run(transition(current, "submit_part"))
    service.drafts[0]["status"] = "approved"
    blocked(service, transition(current, "approve_part"), "part_review_changed")
    service.drafts[0]["status"] = "submitted"
    service.run(transition(current, "approve_part"))
    assert service.log[-1][1]["part_number"] == "NEXT"


def test_checked_rebase_retains_original_and_rechecks_master_and_quantities(service):
    fields = FIELDS | dict(unit="BOX")
    first = service.run(save_command(service, "edit", "WHEEL", fields=fields))
    original = deepcopy(service.log[0][1])
    service.reader.parts["WHEEL"]["LOCATE"] = "07"
    service.impacts = [part_impact._row("balance", "onhand", "Stores", 1, "EA")]
    blocked(service, transition(first, "submit_part"), "stale_bom")
    request = ReadPartReview(action="part_review", mode="edit", part_number="WHEEL", fields=fields)
    review = service.review(request)
    decision = PartDecision(digest=review["digest"], resolution="Counted boxes", confirmed=(service.impacts[0]["id"],))
    for basis, proposal, revision, acknowledged in product(
        ("current", "previous"), (first["proposal_id"], OTHER_ID, None), (0, 1, 2), (False, True)
    ):
        if (basis, proposal, revision, acknowledged) == ("current", first["proposal_id"], 1, True):
            continue
        command = save_command(
            service,
            "edit",
            "WHEEL",
            fields=fields,
            expected_revision=revision,
            rebase_from=proposal,
            decision=decision if acknowledged else None,
        )
        if basis == "previous":
            command = command.model_copy(update={"source_fingerprint": original["source_fingerprint"]})
        missing = basis == "current" and proposal == first["proposal_id"] and revision == 1
        blocked(service, command, "part_review_required" if missing else "stale_bom")
    command = save_command(
        service,
        "edit",
        "WHEEL",
        fields=fields,
        expected_revision=1,
        rebase_from=first["proposal_id"],
        decision=decision,
    )
    service.reader.parts["WHEEL"]["REV_LEVEL"] = "B"
    blocked(service, command, "stale_bom")
    rebound = save_command(
        service,
        "edit",
        "WHEEL",
        fields=fields,
        expected_revision=1,
        rebase_from=first["proposal_id"],
        decision=decision,
    )
    blocked(service, rebound, "part_review_changed")
    review = service.review(request)
    result = service.run(
        rebound.model_copy(update=dict(decision=decision.model_copy(update=dict(digest=review["digest"]))))
    )
    assert service.log[0][1] == original and service.log[1][1]["before"]["location"] == "07"
    assert service.log[1][1]["rebased_from"] == first["proposal_id"]
    service.run(transition(result, "submit_part"))
    service.impacts[0]["quantity"] = "2"
    blocked(service, transition(result, "approve_part"), "part_review_changed")
    service.impacts[0]["quantity"] = "1"
    service.run(transition(result, "approve_part"))


def test_review_cannot_confirm_unresolved_unknown_or_duplicate_quantities():
    ids = ("a" * 64, "b" * 64, "c" * 64)
    for gaps, reason in product(range(8), ("  ", "Compared stock")):
        impacts = [dict(id=key, unresolved="missing" if gaps & (1 << i) else "") for i, key in enumerate(ids)]
        review = part_review.review_result("WHEEL", [], impacts)
        keys = [*ids, "f" * 64]
        for count in range(4):
            for selected in product(keys, repeat=count):
                decision = PartDecision(digest=review["digest"], confirmed=selected, resolution=reason)
                valid = all(
                    selected.count(key) == 1 and key in ids and not gaps & (1 << ids.index(key)) for key in selected
                )
                if not valid:
                    with pytest.raises(BomProblem) as error:
                        part_review.record_decision(review, decision)
                    assert error.value.code == "part_review_changed"
                    continue
                saved = part_review.record_decision(review, decision)
                assert saved["complete"] == (len(selected) == 3 and bool(reason.strip()))
                assert saved["confirmed"] == list(selected)


def test_verified_part_merges_with_legacy_unit_spelling_without_losing_supplier_match(service, monkeypatch):
    monkeypatch.setattr(part_review, "_vendor_matches", lambda *_: set())
    key = part_review.reference_key("WD-07")
    draft = dict(part_number="WHEEL", description="Wheel", status="verified", unit="ea", supplier_match=key)
    for normalized, unit in product((False, True), ("EA", "ea", "FT")):
        base = service.reader.base
        base.normalized_master_units = {"WHEEL"} if normalized else set()
        base.master_units["WHEEL"] = unit
        matches = part_review.candidates(service.reader, "NEW", "Wheel", key, [draft])
        if unit == "ea" or normalized and unit == "EA":
            assert [(m["status"], m["match"]) for m in matches] == [("released", "reference")]
        else:
            assert [(m["status"], m["match"]) for m in matches] == [
                ("verified", "reference"),
                ("released", "description"),
            ]
        redacted = part_review.public_review(dict(matches=matches))
        assert redacted["matches"][0]["match"] == "candidate"
        assert key not in str(redacted)


def test_reference_and_description_variants_do_not_change_candidates_or_reuse_stale_evidence(service, monkeypatch):
    monkeypatch.setattr(part_review, "_vendor_matches", lambda *_: set())
    key = part_review.reference_key("XY-03")
    possible = [
        dict(part_number="VENDOR", description="Spare hub", unit="EA", status="submitted", supplier_match=key),
        dict(part_number="SAME", description="Fork 3 narrow", unit="EA", status="approved"),
        dict(part_number="SIZE", description="Fork 4 narrow", unit="EA", status="submitted"),
        dict(part_number="NEW", description="Fork 3 narrow", unit="EA", status="preliminary"),
    ]
    for order, words, ref in product(permutations(possible), permutations(["Narrow", "fork", "3"]), ("xy 03", "XY.03")):
        matches = part_review.candidates(service.reader, "NEW", "_".join(words), part_review.reference_key(ref), order)
        assert [m["part_number"] for m in matches] == ["VENDOR", "SAME"]
        assert [m["match"] for m in matches] == ["reference", "description"]
    service.drafts = [possible[1] | dict(part_number=f"P{i:02}") for i in range(14)]
    fields = FIELDS | dict(description="Narrow fork 3")
    review = service.review(ReadPartReview(action="part_review", mode="create", part_number="NEW", fields=fields))
    assert review["total_matches"] == 14 and len(review["matches"]) == 12
    decision = PartDecision(digest=review["digest"], distinction="Different model")
    command = save_command(service, "create", fields=fields, decision=decision)
    service.drafts[-1]["unit"] = "BX"
    blocked(service, command, "part_review_changed")
    service.drafts[-1]["unit"] = "EA"
    assert service.run(command)["status"] == "preliminary"


def test_balance_confirmation_distinguishes_missing_legacy_zero_and_real_stock():
    for source, value, unit in product(("legacy", "current", "missing"), (None, 0, -0.25, 4), ("EA", "")):
        replies = [[(0, "onhand")], SimpleNamespace(fetchone=lambda v=value: (v,))]
        tables = set()
        if source != "legacy":
            tables.add("source_missing_onhand")
            replies.append(SimpleNamespace(fetchone=lambda status=source: (1,) if status == "missing" else None))
        db = SimpleNamespace(execute=Mock(side_effect=replies))
        rows = list(part_impact._balances(db, tables, "WHEEL", unit))
        if source == "current" and value == 0:
            assert not rows
            continue
        (row,) = rows
        unknown = source == "missing" or value is None or source == "legacy" and value == 0
        assert row["quantity"] == (None if unknown else str(value))
        assert bool(row["unresolved"]) == (unknown or not unit)
        if row["unresolved"]:
            review = part_review.review_result("WHEEL", [], rows)
            with pytest.raises(BomProblem) as error:
                part_review.record_decision(review, PartDecision(digest=review["digest"], confirmed=(row["id"],)))
            assert error.value.code == "part_review_changed"


def test_supply_confirmation_conserves_purchase_quantity_and_restricts_document_visibility(monkeypatch):
    terms = SimpleNamespace(stock_unit="EA", purchase_unit="PK", unit_conflict=False, ratio=None)
    monkeypatch.setattr(part_impact.PartOrderTerms, "read_page", lambda *_: {"WHEEL": terms})
    for ratio, ordered, received, difference, unit in product(
        (None, -1, 0, 0.5, 6), (1, 3), (0, 0.25), (-1, 0, 1), ("PK", "BX")
    ):
        terms.ratio = ratio
        remaining = ordered - received
        stock = remaining * (ratio or 0) + difference
        line = ("PO7", "10", unit, "EA", ordered, received, stock, "")
        db = SimpleNamespace(execute=Mock(return_value=[line]))
        public, private = {}, {}
        args = db, {"source_purchase_history"}, "WHEEL", "EA"
        (row,) = part_impact._supply(*args, public, False)
        (allowed,) = part_impact._supply(*args, private, True)
        assert public == {} and private == {row["id"]: "PO PO7 · item 10"}
        assert row == allowed and "PO7" not in str(row)
        assert float(row["quantity"]) == remaining and row["unit"] == unit
        assert float(row["stock_quantity"]) == stock
        consistent = ratio in (0.5, 6) and difference == 0 and unit == "PK"
        assert bool(row["unresolved"]) != consistent
