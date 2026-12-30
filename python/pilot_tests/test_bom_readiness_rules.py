"""Synthetic, database-free rules behind the two signed Engineering workspace reads."""

import json
from datetime import date

import pytest
from pydantic import ValidationError

from book_builder.service.bom_workspace_values import WorkspaceQuery, WorkspaceReadResponse

DAY = date(2026, 12, 25)
PARENT = dict(parent_part_number="ROOT", source_revision="R1")
BLOCKERS = dict(action="component_blockers", **PARENT, expected_revision=2, source_fingerprint="a" * 64)
BUILD = dict(action="build_date", **PARENT, as_of=DAY.isoformat())


def query(fields):
    return WorkspaceQuery.model_validate_json(json.dumps({"query": fields})).query


def response(fields):
    context = dict(instance_id="11111111-1111-4111-8111-111111111111", actor_sid="S-1-5-21-1-2-3-1001")
    return WorkspaceReadResponse.model_validate_json(
        json.dumps(dict(contract="companion-v1", context=context, result=fields))
    ).result


def test_workspace_read_contracts_need_an_exact_identity_and_accept_no_command_fields():
    assert query(BUILD).as_of == DAY
    assert query(BLOCKERS).expected_revision == 2
    for invalid in (
        BUILD | dict(as_of="2026-02-29"),
        BLOCKERS | dict(expected_revision=0),
        BLOCKERS | dict(source_fingerprint=""),
        BLOCKERS | dict(approve=True),
    ):
        with pytest.raises(ValidationError):
            query(invalid)


def test_build_day_shows_pending_but_never_promotes_it_and_preserves_inclusive_line_dates():
    from book_builder.service.bom_build_date import dated_lines, resolve_date

    source = dict(
        line_id="one",
        item_number="22",
        part_number="HINGE",
        reference="L",
        quantity=-0.25,
        effective_from="12/25/2026",
        effective_to="2026-12-25",
        unit="EA",
        description="Hinge",
    )
    lines = dated_lines(
        [
            source,
            source | dict(line_id="two", effective_to="2026-02-30"),
            source | dict(line_id="three", effective_from="2026-12-28", effective_to=None),
            source | dict(line_id="four", effective_from=None, effective_to="2026-12-24"),
            source | dict(line_id="five", effective_from="2026-12-26"),
        ],
        DAY,
    )
    assert [line["effect"] for line in lines] == ["included", "unknown", "upcoming", "expired", "unknown"]
    captured = dict(
        revision=0,
        revision_label="R1",
        status="source",
        serial_scope="",
        effective_date=None,
        source_changed=False,
        lines=lines[:1],
    )
    pending = captured | dict(status="submitted", revision=1, revision_label="0.1", effective_date="2026-12-24")
    result = response(BUILD | resolve_date(DAY, captured, None, pending, []))
    assert result.effective == "captured" and result.warnings == ("pending_due",)
    assert result.pending.lines[0].quantity == -0.25
    assert resolve_date(DAY, None, None, pending, [])["effective"] == "none"
    approval = pending | dict(status="approved")
    assert resolve_date(DAY, captured, approval, None, [])["effective"] == "approval"
    assert resolve_date(DAY, captured, approval, None, [DAY])["effective"] == "unresolved"
    assert resolve_date(DAY, captured, approval | dict(lines=lines), None, [])["effective"] == "unresolved"
    assert resolve_date(DAY, captured, approval | dict(serial_scope="ROOT"), None, [])["effective"] == "unresolved"
    assert resolve_date(DAY, captured, approval | dict(source_changed=True), None, [])["effective"] == "unresolved"
    future = approval | dict(effective_date="2026-12-26")
    assert resolve_date(DAY, captured, future, None, [])["effective"] == "captured"
    historical = resolve_date(DAY, captured, future, None, [DAY])
    assert historical["effective"] == "unresolved" and "prior_approval" in historical["warnings"]


def test_trace_preserves_both_paths_and_never_claims_complete_results_for_a_cycle_or_size_limit():
    from book_builder.service.bom_component_trace import Dependency, trace

    frame = Dependency("FRAME", {"kind": "bom"}, "preliminary")
    hinge = Dependency("HINGE", {"kind": "part", "proposal_id": "11111111-1111-4111-8111-111111111111"}, "submitted")
    children = {"ROOT": [(1, "left", frame), (3, "right", frame)], "FRAME": [(2, "shared", hinge)]}
    report = response(BLOCKERS | trace("ROOT", children.__getitem__))
    assert report.complete
    assert [(r.part_number, r.next_step) for r in report.rows] == [("HINGE", "review"), ("FRAME", "dependencies")]
    assert [p.line_ids for p in report.rows[0].paths] == [("left", "shared"), ("right", "shared")]
    assert [p.positions for p in report.rows[0].paths] == [(1, 2), (3, 2)]
    limited = trace("ROOT", children.__getitem__, path_limit=2)
    assert not limited["complete"]
    children["FRAME"] = [(2, "circular", frame)]
    assert not trace("ROOT", children.__getitem__)["complete"]


def test_trace_workspace_binds_the_saved_root_and_stops_at_a_changed_or_uncaptured_child(monkeypatch):
    from book_builder.service import bom_component_trace as service
    from book_builder.service.bom_workspace import BomProblem, read_workspace

    link = dict(kind="bom")
    request = dict(kind="part", proposal_id="11111111-1111-4111-8111-111111111111")
    root = dict(
        revision=2,
        source_revision="R1",
        source_fingerprint="a" * 64,
        lines=[
            dict(part_number="FRAME", line_id="left", component_request=link),
            dict(part_number="SPACER", line_id="unlinked"),
            dict(part_number="FRAME", line_id="right", component_request=link),
        ],
    )
    frame = dict(
        revision=1,
        source_revision="",
        source_fingerprint="b" * 64,
        lines=[dict(part_number="HINGE", line_id="pin", component_request=request)],
    )
    saved = {"ROOT": root, "FRAME": frame}
    visits = []

    def structure(_reader, number, *, analysis_only):
        assert analysis_only is True
        visits.append(number)
        return saved[number], []

    stages = {"FRAME": "approval", "HINGE": "approval"}

    def requirements(_db, _reader, lines):
        return {line["part_number"]: stages.get(line["part_number"]) for line in lines}

    monkeypatch.setattr(service, "source_structure", structure)
    monkeypatch.setattr(service, "revision", lambda _db, number, _series: saved[number])
    monkeypatch.setattr(service, "current_requirements", requirements)
    monkeypatch.setattr(service, "last_event", lambda *_: None)
    monkeypatch.setattr(
        service, "_part_requests", lambda *_: {"HINGE": dict(status="submitted", proposal_id=request["proposal_id"])}
    )

    def check():
        return response(read_workspace(None, None, query(BLOCKERS)))

    report = check()
    assert visits == ["ROOT", "FRAME"]
    assert report.rows[0].part_number == "HINGE" and report.rows[0].next_step == "review"
    assert [path.positions for path in report.rows[0].paths] == [(1, 1), (3, 1)]
    with pytest.raises(BomProblem):
        read_workspace(None, None, query(BLOCKERS | {"expected_revision": 1}))
    for requirement in ("changed", "capture"):
        stages["FRAME"] = requirement
        visits.clear()
        current = check()
        assert visits == ["ROOT"]
        assert len(current.rows) == 1 and current.rows[0].stage == requirement
    stages["FRAME"] = "approval"
    monkeypatch.setattr(service, "MAX_BOMS", 1)
    assert check().complete is False


def test_register_workspace_uses_the_approved_item_assignment_and_newer_proposal_separately(monkeypatch):
    from types import SimpleNamespace

    from book_builder.service import bom_build_date as service
    from book_builder.service.bom_workspace import BomProblem, read_workspace

    line = dict(
        line_id="one",
        item_number="",
        part_number="HINGE",
        reference="Mount",
        quantity=-0.25,
        effective_from=None,
        effective_to=None,
        unit="EA",
        description="Hinge",
    )
    header = dict(source_revision="R1", source_fingerprint="a" * 64, source_lines=[line])
    approved = dict(revision=1, lines=[line], source_fingerprint=header["source_fingerprint"])
    latest = approved | dict(revision=2, lines=[line | dict(quantity=1)])
    active = dict(revision=1, revision_label="1", status="approved", serial_scope="", effective_date="2026-12-23")
    monkeypatch.setattr(service, "structure", lambda *_: (header, [], latest))
    monkeypatch.setattr(service, "active_approval", lambda *_: active)
    monkeypatch.setattr(service, "revision", lambda *_: approved)
    monkeypatch.setattr(service, "RevisionLabels", lambda *_: SimpleNamespace(current=lambda *_: "1.1"))
    monkeypatch.setattr(service, "_prior_dates", lambda *_: [])

    def last(_db, _number, _series, version, _actions):
        if version == 1:
            return dict(details=dict(assigned_item_numbers={"one": "20"}))
        return dict(status="submitted", details=dict(effective_date="2026-12-24"))

    monkeypatch.setattr(service, "last_event", last)
    view = response(read_workspace(None, None, query(BUILD)))
    assert view.effective == "approval" and view.warnings == ("pending_due",)
    assert view.captured.lines[0].item_number == "" and view.approval.lines[0].item_number == "20"
    assert view.pending.revision_label == "1.1" and view.pending.lines[0].quantity == 1
    assert line["quantity"] == -0.25 and line["item_number"] == ""
    with pytest.raises(BomProblem):
        read_workspace(None, None, query(BUILD | {"source_revision": "different"}))
