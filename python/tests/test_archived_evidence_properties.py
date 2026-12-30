"""The prototype audit screens used example data. Only their pinned transformations run here."""

from datetime import UTC, datetime, timedelta, timezone
from itertools import product

from tests.retired_function import retired_functions, retired_model

RECOVERY = "27352fe3bcb3d0d9e0822dfd304838a98ac9c32d"
EXPORT = "968dc34b98fe5476f456937441c69ca1ab732c4a"
HANDLER = "4fc46a73a4ba6a4716dd1936867e8be41c3ba88c"
TIMELINE = "1715f6883f4211764fec77a4310618c713facc50"


def test_every_missing_recovery_condition_is_named_and_a_complete_plan_keeps_the_original_scope():
    api = retired_model(RECOVERY, "governed_recovery")
    checks = ("containment_confirmed", "trust_state_verified", "affected_scope_identified")
    reasons = (
        "Containment has not been confirmed.",
        "Trust state has not been verified.",
        "Affected scope has not been identified.",
    )
    actor = {"actor": "Observer", "correlation_id": "exercise"}
    for enabled in product((False, True), repeat=3):
        proposal = api.initiate_recovery(actor | dict(zip(checks, enabled, strict=True)))
        if not all(enabled):
            assert proposal["error"]["code"] == "PREREQUISITES_NOT_MET"
            assert proposal["error"]["blocking_reasons"] == [
                reason for reason, ok in zip(reasons, enabled, strict=True) if not ok
            ]
            assert not api._recovery_store
            continue
        review = {"actor": "Observer", "recovery_id": proposal["recovery_id"]}
        restored = api.execute_recovery(review)
        assert restored["phase"] == "validation"
        checks_done = (
            "restored-state-verified",
            "trust-state-acceptable",
            "no-unresolved-conflicts",
            "approvals-revalidated",
        )
        for selected in product((False, True), repeat=4):
            complete = [k for k, ok in zip(checks_done, selected, strict=True) if ok]
            result = api.confirm_recovery_completion(dict(review, confirmed_criteria=complete))
            if not all(selected):
                assert result["error"]["code"] == "INCOMPLETE_CRITERIA"
                assert result["error"]["remaining"] == sorted(set(checks_done) - set(complete))
                continue
            assert result["phase"] == "completed"
            audit = result["audit_record"]
            assert audit["correlation_id"] == actor["correlation_id"]
            assert audit["completion_evidence"]["confirmed_criteria"] == sorted(checks_done)
            assert audit["restored_scope"] == {
                key: api._DEFAULT_STATE_SNAPSHOT[key]
                for key in ("active_filters", "selected_candidates", "open_exceptions", "pending_approvals")
            }


def _bounds(offset):
    # The first three historical sample events are at 08:15:00, :30 and 08:16:00 UTC.
    first = datetime(2026, 2, 24, 8, 15, tzinfo=UTC)
    return {
        name: (first + timedelta(seconds=sec))
        .astimezone(timezone(timedelta(hours=offset)))
        .isoformat()
        .replace("+00:00", "Z")
        for name, sec in (("time_window_start", 0), ("time_window_end", 60))
    }


def test_retired_incident_timeline_converted_offsets_before_applying_the_cap():
    api = retired_model(TIMELINE, "incident_correlation")
    ids = ["evt-int-001", "evt-dec-001", "evt-aud-001"]
    for offset, limit in product((-8, -1, 0, 1, 8), (1, 2, 3, 100)):
        result = api.get_incident_timeline(dict(_bounds(offset), max_events=limit))
        assert [event["id"] for event in result["events"]] == ids[:limit]
        assert result["event_count"] == min(limit, 3)
    for limit in (0, -1, "3", 2.7):
        result = api.get_incident_timeline(dict(_bounds(0), max_events=limit))
        assert result["error"]["code"] == "INVALID_PARAMS"


def _export(commit):
    incident = retired_model(commit, "incident_correlation")
    return retired_model(commit, "diagnostic_export", imports={"book_builder.incident_correlation": incident})


def test_bundle_scope_and_snapshot_reach_the_original_handler_and_match_the_manifest():
    bundle = _export(HANDLER)
    dispatcher = retired_functions(
        HANDLER,
        "python/book_builder/main.py",
        "handle_export_incident_bundle",
        imports={"book_builder.diagnostic_export": bundle},
    )
    for identifier, include in product(("corr-001", "unused"), (True, False)):
        request = dict(_bounds(0), correlation_scope=[identifier], include_state_snapshot=include)
        result = dispatcher.handle_export_incident_bundle(None, request)
        events = result["correlated_events"]
        assert len(events) == result["manifest"]["event_count"] == (3 if identifier == "corr-001" else 0)
        assert all(item["correlation_id"] == identifier and item["actor"] for item in events)
        assert (result["state_snapshot"] is not None) == include


def test_the_patched_export_rejected_strings_but_still_disagreed_on_equivalent_clock_offsets():
    model = _export(EXPORT)
    for invalid in ("corr-001", 1, {"id": "corr-001"}, False):
        error = model.export_incident_bundle(dict(_bounds(0), correlation_scope=invalid))
        assert error["error"]["code"] == "INVALID_PARAMS"
    first = model.export_incident_bundle(_bounds(0))
    local = model.export_incident_bundle(_bounds(-6))
    assert all(
        datetime.fromisoformat(value) == datetime.fromisoformat(_bounds(-6)[key]) for key, value in _bounds(0).items()
    )
    assert len(first["correlated_events"]) == 3
    # Old export compared timestamp text. These two windows denote precisely the same minute.
    assert local["correlated_events"] == []
