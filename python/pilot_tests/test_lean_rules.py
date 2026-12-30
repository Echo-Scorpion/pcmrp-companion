"""Public domain and wire rules for the three independently enabled Production pages."""

import json

import pytest

from book_builder.service.lean_kanban import RefillCommand, next_refill
from book_builder.service.lean_values import LeanConflict

CONTEXT = {"instance_id": "0335519e-9b12-4658-86ae-e02c466cdf45", "actor_sid": "S-1-5-21-1-2-3-1001"}


def refill(action, event="0", **values):
    return RefillCommand(
        expected_context=CONTEXT, card_id="CELL4", version="2", expected_event=event, action=action, **values
    )


def test_two_scans_one_pull_and_no_late_reopening_after_refill():
    first = next_refill(refill("request"), None)
    assert first.state == "requested" and first.request == "1"
    assert next_refill(refill("request"), first) == first
    active = next_refill(refill("reorder", "1", reference="PO 123 line 4"), first)
    assert active.request == "1" and active.state == "reordered"
    assert next_refill(refill("request", "1"), active) == active
    done = next_refill(refill("refill", "2"), active)
    assert done.state == "refilled" and done.reference == "PO 123 line 4"
    with pytest.raises(LeanConflict, match="stale_lean"):
        next_refill(refill("request"), done)
    second = next_refill(refill("request", "3"), done)
    assert second.request == "4" and second.reference is None


def test_bin_cards_keep_stock_and_purchase_units_separate_and_reject_bad_batches():
    from pydantic import ValidationError

    from book_builder.service.lean_kanban import SaveCards
    from book_builder.service.lean_values import scan_grid

    card = {
        "card_id": "CELL4",
        "part_number": "clip",
        "source_kind": "buy",
        "source": "Hardware supply",
        "area": "Stores",
        "bin": "Left",
        "second_bin": "Right",
        "stock_unit": "EA",
        "refill": "40",
        "trigger": "20",
        "order_unit": "BAG",
        "order_quantity": "2",
    }

    def batch(*cards):
        return SaveCards(
            expected_context=CONTEXT, rows=tuple({"expected_version": "0", "card": item} for item in cards)
        )

    value = batch(card).rows[0].card
    assert value.refill == "40" and value.order_quantity == "2" and value.part_number == "CLIP"
    for change in (
        {},
        {"card_id": "ALT", "second_bin": "LEFT"},
        {"order_unit": None},
        {"refill": "0.00"},
        {"trigger": "-1"},
        {"stock_unit": "  "},
        {"trigger": "NaN"},
        {"photo": "https://internal.invalid"},
    ):
        with pytest.raises(ValidationError):
            batch(card, card | change)
    codes = [scan_grid("KB/CELL4/1"), scan_grid("KB/CELL4/2")]
    assert codes[0] != codes[1]
    assert all(len(line) == len(codes[0]) for line in codes[0])
    assert codes[0][0].startswith("1111111") and codes[0][1].startswith("1000001")


def test_supply_updates_only_change_a_current_reorder_and_never_open_another_pull():
    from datetime import date

    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        refill("update_supply", "2")
    requested = next_refill(refill("request"), None)
    with pytest.raises(LeanConflict, match="lean_transition"):
        next_refill(refill("update_supply", "1", reference="PO 74"), requested)
    reordered = next_refill(refill("reorder", "1"), requested)
    with pytest.raises(LeanConflict, match="lean_transition"):
        next_refill(refill("reorder", "2", reference="PO 74"), reordered)
    linked = next_refill(refill("update_supply", "2", reference="PO 74"), reordered)
    assert linked.request == "1" and linked.state == "reordered" and linked.event == "3"
    assert linked.supply_updated and reordered.reference is None
    assert next_refill(refill("update_supply", "3", reference="PO 74"), linked) == linked
    assert next_refill(refill("request"), linked) == linked
    with pytest.raises(LeanConflict, match="stale_lean"):
        next_refill(refill("update_supply", "2", reference="PO 75"), linked)
    dated = next_refill(refill("update_supply", "3", expected_date=date(2027, 1, 10)), linked)
    corrected = next_refill(refill("update_supply", "4", reference="PO 74 line 3"), dated)
    assert dated.reference == "PO 74" and corrected.expected_date == date(2027, 1, 10)
    assert corrected.request == "1" and corrected.event == "5"
    for closed in (refill("refill", "5"), refill("cancel", "5", reason="No longer needed")):
        final = next_refill(closed, corrected)
        assert final.reference == "PO 74 line 3" and not final.supply_updated
        with pytest.raises(LeanConflict, match="lean_transition"):
            next_refill(refill("update_supply", "6", reference="PO 75"), final)
        fresh = next_refill(refill("request", "6"), final)
        assert fresh.request == "7" and fresh.reference is None and fresh.expected_date is None


def procedure(**changes):
    from book_builder.service.lean_procedures import ProcedureContent

    return ProcedureContent.model_validate_json(
        json.dumps(
            {
                "procedure_id": "INS-10",
                "title": "Check left hole",
                "station": "Inspection",
                "part_number": "clip",
                "language": "en",
                "revision_note": "Clarify left side",
                "requires_reverification": True,
                "steps": [
                    {
                        "title": "Locate",
                        "instruction": "Face the label.",
                        "expected": "Left edge visible",
                        "warning": "Check the fixture.",
                        "check": {"kind": "pass"},
                    },
                    {
                        "title": "Measure",
                        "instruction": "Read the gauge.",
                        "expected": "12 to 14 mm",
                        "check": {"kind": "measure", "unit": "mm", "minimum": "12", "maximum": "14"},
                    },
                ],
                "translations": [
                    {
                        "language": "es",
                        "title": "Control",
                        "steps": [
                            {
                                "title": "Ubique",
                                "instruction": "Mire la etiqueta.",
                                "expected": "Borde visible",
                                "warning": "Revise el soporte.",
                            },
                            {"title": "Mida", "instruction": "Lea el medidor.", "expected": "12 a 14 mm"},
                        ],
                    }
                ],
            }
            | changes
        )
    )


def test_released_step_number_name_and_assignment_must_agree_even_with_duplicate_labels():
    from book_builder.service.lean_instructions import _matches_step

    release = {
        "plans": [{"name": "Finish "}],
        "progress": [{"operation_id": 1, "worker_sids": ["A"]}],
    }
    assert _matches_step(release, " finish", 1, "A")
    assert _matches_step(release, "FINISH ", None, "A")
    assert not _matches_step(release, "Finish", 2, "A")
    assert not _matches_step(release, "Polish", 1, "A")
    assert not _matches_step(release, "Finish", 1, "B")
    release["plans"].append({"name": "Finish"})
    release["progress"].append({"operation_id": 2, "worker_sids": ["B"]})
    assert _matches_step(release, "Finish ", 2, "B")
    assert not _matches_step(release, "Finish", 2, "A")
    assert _matches_step(release, "Finish", 2, None)
    release["progress"][1]["operation_id"] = 3
    assert not _matches_step(release, "Finish", 2, "B")


def test_numbered_operation_preserves_source_name_and_rejects_incomplete_or_invalid_links():
    from book_builder.service.lean_procedures import ProcedureQuery, ProcedureRecord, ProceduresQuery

    name = "Finish " + "x" * 249
    link = dict(expected_context=CONTEXT, procedure_id="INS-10", job="WO-0123456789ABCDEF", operation=name)
    reading = dict(revision="1", expected_current="1", language="en", action="read")
    assert procedure(operation=name).operation == name
    assert ProceduresQuery(expected_context=CONTEXT, operation=name).operation == name
    assert "operation_id" not in ProcedureRecord(**link, **reading).model_dump()
    for model, extra in ((ProcedureQuery, {}), (ProcedureRecord, reading)):
        body = link | extra | {"operation_id": 40}
        assert model(**body).model_dump()["operation"] == name
        assert model(**body).model_dump()["operation_id"] == 40
        for change in (
            {"operation_id": 0},
            {"operation_id": 41},
            {"operation_id": "1"},
            {"operation_id": True},
            {"job": None},
            {"operation": None},
            {"operation": name + "x"},
        ):
            with pytest.raises(ValueError):
                model(**(body | change))


def test_checks_require_the_exact_approved_steps_language_and_exception_reason():
    from book_builder.service.lean_procedures import ProcedureRecord, evaluate_record

    def run(**overrides):
        return ProcedureRecord.model_validate_json(
            json.dumps(
                {
                    "expected_context": CONTEXT,
                    "procedure_id": "INS-10",
                    "revision": "3",
                    "expected_current": "4",
                    "action": "run",
                    "job": "J55",
                    "operation": "Inspect",
                    "language": "es",
                    "answers": [{"step": 1, "value": "pass"}, {"step": 2, "value": "14"}],
                }
                | overrides
            )
        )

    content = procedure()
    assert not evaluate_record(content, run(), "4")
    answers = [{"step": 1, "value": "fail"}, {"step": 2, "value": "14.001"}]
    assert evaluate_record(content, run(answers=answers, note="Replace fixture"), "4") == (1, 2)
    with pytest.raises(LeanConflict, match="stale_lean"):
        evaluate_record(content, run(), "5")
    for change in (
        {"answers": answers},
        {"answers": answers[:1]},
        {"language": "fr"},
        {"answers": [{"step": 1, "value": "pass"}, {"step": 2, "value": "nan"}]},
    ):
        with pytest.raises(LeanConflict, match="lean_check"):
            evaluate_record(content, run(**change), "4")


def test_every_translated_warning_is_required_and_release_counts_distinct_reviews_of_this_revision():
    from pydantic import ValidationError

    from book_builder.service.lean_procedures import ProcedureReview, review_outcome

    content = procedure(signoffs=2)
    translations = content.model_dump(mode="json")["translations"]
    translations[0]["steps"][0]["warning"] = None
    with pytest.raises(ValidationError):
        procedure(translations=translations)

    def approval(**changes):
        return ProcedureReview(
            **(
                {
                    "expected_context": CONTEXT,
                    "procedure_id": "INS-10",
                    "revision": "5",
                    "decision": "approve",
                    "reviewed_languages": ("en", "es"),
                    "note": "Verified gauge limits",
                }
                | changes
            )
        )

    assert review_outcome(content, approval(), (), "person-1") == "reviewing"
    assert review_outcome(content, approval(), ("person-1",), "person-2") == "approved"
    with pytest.raises(LeanConflict, match="lean_reviewed"):
        review_outcome(content, approval(), ("person-1",), "person-1")
    with pytest.raises(LeanConflict, match="lean_check"):
        review_outcome(content, approval(reviewed_languages=("en",)), (), "person-1")
    assert review_outcome(content, approval(decision="return", reviewed_languages=()), (), "person-1") == "returned"


def test_coverage_keeps_original_evidence_and_an_intervening_retraining_requirement():
    from datetime import date

    from book_builder.service.lean_skills import Assessment, SkillTarget, skill_gaps

    today = date(2026, 12, 24)
    target = SkillTarget(
        employee_id="E4",
        employee="Employee Four",
        shift="First",
        station="Bay 3",
        skill_id="INSPECT",
        skill="Inspection",
        level=3,
        procedure_id="INS-10",
    )
    evidence = Assessment(
        level=2,
        assessed_on=date(2026, 1, 5),
        expires_on=today,
        evidence="Observed on rig A",
        kind="observed",
        procedure_id="INS-10",
        procedure_revision="3",
    )
    assert skill_gaps(target, None, today, "5", "4") == ("unassessed",)
    assert skill_gaps(target, evidence, today, "5", "4") == ("below_target", "reverify")
    assert skill_gaps(target, evidence, today, "5", "3") == ("below_target",)
    assert skill_gaps(target, evidence, today, None, None) == ("below_target", "unavailable")
    assert skill_gaps(target, evidence, date(2026, 12, 25), "5", "4") == ("below_target", "expired", "reverify")
    assert evidence.procedure_revision == "3" and evidence.evidence == "Observed on rig A"


def test_reverification_checks_the_effective_approval_day_even_for_existing_backdated_evidence():
    from datetime import date

    from book_builder.service.lean_skills import Assessment, SkillTarget, skill_gaps

    target = SkillTarget(
        employee_id="E4",
        employee="Employee Four",
        shift="Day",
        station="Bay 3",
        skill_id="GAUGE",
        skill="Inspection",
        level=3,
        procedure_id="INS-10",
    )
    evidence = Assessment(
        kind="observed",
        evidence="Demonstration",
        level=3,
        assessed_on=date(2026, 12, 22),
        procedure_id="INS-10",
        procedure_revision="5",
    )
    today = date(2026, 12, 24)
    effective = date(2026, 12, 23)
    assert skill_gaps(target, evidence, today, "5", "4", effective) == ("reverify",)
    on_time = evidence.model_copy(update={"assessed_on": effective})
    assert skill_gaps(target, on_time, today, "5", "4", effective) == ()
    assert skill_gaps(target, evidence, today, "5", None, None) == ()


def test_reverification_uses_the_service_local_approval_day_across_database_midnight():
    from datetime import datetime, timedelta, timezone
    from unittest.mock import Mock

    from book_builder.service.lean_instructions import approved_versions

    connection = Mock()
    # The DB can return a date on either side of the host calendar day.
    for hour, offset in ((0, -12), (23, 14)):
        local = datetime(2026, 12, 23, hour, 30)
        stamp = local.astimezone(timezone(timedelta(hours=offset)))
        connection.execute.return_value.fetchall.return_value = [
            {"procedure_id": "INS-10", "current_revision": 5, "training_revision": 4, "training_approved_at": stamp},
        ]
        approved = approved_versions(connection, ["INS-10"])["INS-10"]
        assert approved.reverify_on == local.date()


def test_embedded_photos_must_match_their_actual_format_and_retain_the_original():
    from base64 import b64encode
    from io import BytesIO

    from PIL import Image
    from pydantic import ValidationError

    from book_builder.service.lean_values import LeanPhoto

    file = BytesIO()
    Image.new("RGB", (2, 2), "black").save(file, format="PNG")
    data = b64encode(file.getvalue()).decode()
    photo = LeanPhoto(mime="image/png", data=data, alt="Reference mark")
    assert photo.data == data and photo.alt == "Reference mark"
    for invalid in ({"mime": "image/jpeg"}, {"data": "PGh0bWw+"}, {"data": "not base64"}, {"alt": " "}):
        with pytest.raises(ValidationError):
            LeanPhoto(**(photo.model_dump() | invalid))


def test_closed_or_cancelled_requests_cannot_be_reordered_and_bad_states_do_not_mutate_a_pull():
    from pydantic import ValidationError

    first = next_refill(refill("request"), None)
    with pytest.raises(LeanConflict, match="stale_lean"):
        next_refill(refill("refill", "0"), first)
    with pytest.raises(ValidationError):
        refill("cancel", "1")
    cancelled = next_refill(refill("cancel", "1", reason="Wrong bin"), first)
    with pytest.raises(LeanConflict, match="lean_transition"):
        next_refill(refill("reorder", "2"), cancelled)
    assert first.state == "requested" and cancelled.reason == "Wrong bin"
