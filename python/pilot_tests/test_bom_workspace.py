"""Exercise the Engineering contract through authenticated requests to an isolated, migrated PostgreSQL database."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture
def workspace(operations, signing_key):  # noqa: F811
    def execute(action, *, write=False, key=None, sid=ADMIN.sid, **fields):
        body = {("command" if write else "query"): {"action": action, **fields}}
        if write:
            body["expected_context"] = context(operations, sid=sid)
        return call(
            operations,
            signing_key,
            "/engineering/bom/" + ("command" if write else "workspace"),
            body,
            sid=sid,
            command_id=key or (str(uuid4()) if write else ""),
        )

    return execute


def test_assembly_catalog_includes_empty_assemblies_and_excludes_parts_with_boms(policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75, assemblies=("SUB", "LEAF"))
    assemblies = workspace("discover", filter="assemblies", sort="part_number")[1]["result"]
    assert [(r["part_number"], r["part_kind"]) for r in assemblies["rows"]] == [("LEAF", "A"), ("SUB", "A")]


def test_discovery_comments_occurrence_diff_merge_and_reopen(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    root = detail(engineering, "ROOT")
    assert root["unit"] == "FT" and root["part_kind"] == "P" and root["part_category"] == "PURCHASED"
    assert all(line["part_category"] == "PURCHASED" for line in root["source_lines"])
    body = change(root, header_comment="weld after fitting")
    body["lines"][1]["quantity"] = -2
    status, saved = engineering("save", body)
    assert status == 200 and saved["bom"]["draft"]["header_comment"] == "weld after fitting"
    # An old .041 workstation that does not include the new field preserves the master comment.
    old = change(saved["bom"])
    old["lines"][0]["reference"] = "Changed cut"
    assert engineering("save", old)[1]["bom"]["draft"]["header_comment"] == "weld after fitting"
    query = dict(parent_part_number="ROOT", source_revision="R1")
    diff = workspace("compare", **query, before_revision=0, after_revision=2)[1]["result"]
    assert [(r["line_id"], r["fields"]) for r in diff["rows"]] == [
        (old["lines"][0]["line_id"], ["reference"]),
        (old["lines"][1]["line_id"], ["quantity"]),
    ]
    assert diff["after_comment"] == "weld after fitting"
    mine = body["lines"]
    mine[0]["reference"] = "My conflicting cut"
    mine[1]["item_number"] = "123"
    merged = workspace("merge", **query, base_revision=1, lines=mine, header_comment="weld after fitting")[1]["result"]
    assert merged["lines"][1]["item_number"] == "123" and merged["expected_revision"] == 2
    assert [(c["line_id"], c["field"]) for c in merged["conflicts"]] == [(mine[0]["line_id"], "reference")]
    assert workspace("discover", query="roo", filter="drafts")[1]["result"]["rows"][0]["draft_revision"] == 2
    assert workspace("discover", query="roo", filter="assemblies")[1]["result"]["rows"][0]["draft_revision"] == 2
    filtered = workspace("discover", query="roo", category="purchased", status="preliminary", limit=1)[1]["result"]
    assert filtered["total"] == 1 and filtered["rows"][0]["part_number"] == "ROOT"
    assert workspace("discover", query="roo", status="retired")[1]["result"]["total"] == 0
    assert workspace("discover", query="roo", category="MACHINE")[1]["result"]["total"] == 0
    assert [r["revision"] for r in workspace("history", **query)[1]["result"]["rows"]] == [2, 1]
    assert workspace("history", **query, offset=3)[1]["result"] == {
        "action": "history",
        "total": 2,
        "rows": [],
        "active_approval": None,
        "direct_release_available": False,
        "direct_release_target": None,
    }
    assert workspace("proposals")[1]["result"] == {"action": "proposals", "total": 0, "rows": []}


def test_staged_changes_replay_reversal_and_cross_parent_atomic_failure(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    a, b = detail(engineering, "SUB"), detail(engineering, "LEAF")

    def addition(doc, child):
        return {**change(doc), "lines": [component(child)]}

    key = str(uuid4())
    body = dict(
        kind="import",
        effective_date="2026-12-22",
        reason="review supplier list",
        parents=[addition(a, "COMP"), addition(b, "MISSING")],
    )
    stage = workspace("stage", write=True, key=key, **body)
    assert stage[0] == 200 and "unknown part" in stage[1]["result"]["warnings"][0]
    assert workspace("stage", write=True, key=key, **body) == stage
    assert workspace("stage", write=True, key=key, **(body | {"reason": "changed"}))[0] == 409
    proposal = stage[1]["result"]["proposal_id"]
    assert workspace("apply", write=True, proposal_id=proposal, reason="reviewed")[0] == 409
    assert workspace("apply", write=True, proposal_id=proposal, reason="reviewed", accept_warnings=True)[0] == 400
    assert detail(engineering, "SUB")["draft"] is None
    ok = workspace("stage", write=True, **(body | {"parents": [addition(a, "COMP"), addition(b, "COMP")]}))[1]["result"]
    assert (
        workspace("apply", write=True, proposal_id=ok["proposal_id"], reason="checked")[1]["result"]["status"]
        == "applied"
    )
    assert detail(engineering, "SUB")["draft"]["lines"][0]["part_number"] == "COMP"
    assert (
        workspace("reverse", write=True, proposal_id=ok["proposal_id"], reason="undo trial")[1]["result"]["status"]
        == "reversed"
    )
    assert detail(engineering, "SUB")["draft"]["revision"] == 2 and not detail(engineering, "SUB")["draft"]["lines"]


def test_clone_requires_variant_unused_by_source_preliminary_or_still_approved_bom(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    root, child = detail(engineering, "ROOT"), detail(engineering, "SUB")
    parent = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=0,
        source_fingerprint=root["source_fingerprint"],
        line_id=root["source_lines"][0]["line_id"],
        component_fingerprint=child["source_fingerprint"],
        component_revision=0,
        reason="One aerial",
    )

    def blocked(part):
        assert workspace("clone", write=True, variant_part_number=part, **parent) == (409, {"error": "bom_in_use"})
        assert detail(engineering, part)["draft"] is None
        assert detail(engineering, "ROOT")["draft"] is None

    blocked("LEAF")  # Expired source occurrence still belongs to another BOM.
    assert engineering("save", change(child, lines=[component("COMP")]))[0] == 200
    blocked("COMP")
    review = dict(
        parent_part_number="SUB",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=child["source_fingerprint"],
        reason="Approved for one model",
        effective_date="2026-12-07",
        serial_scope="",
    )
    assert workspace("submit", write=True, **review)[0] == 200
    assert workspace("approve", write=True, **review)[0] == 200
    assert engineering("save", change(detail(engineering, "SUB"), lines=[]))[0] == 200
    blocked("COMP")  # The newer draft is empty; revision one can still be released.


def test_clone_by_occurrence_identity_request_three_stage_review(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    root, child = detail(engineering, "ROOT"), detail(engineering, "SUB")
    child_body = change(child)
    child_body["lines"] = [component("COMP", 0.5)]
    assert engineering("save", child_body)[0] == 200
    scope = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=0,
        source_fingerprint=root["source_fingerprint"],
    )
    fields = dict(
        **scope,
        line_id=root["source_lines"][0]["line_id"],
        component_fingerprint=child["source_fingerprint"],
        component_revision=1,
        variant_part_number="UTLN-TEST",
        reason="Serial only",
    )
    assert workspace("clone", write=True, **fields)[0] == 200
    saved = detail(engineering, "ROOT")
    assert [line["part_number"] for line in saved["draft"]["lines"]] == ["UTLN-TEST", "SUB", "LEAF"]
    assert detail(engineering, "UTLN-TEST")["draft"]["lines"][0]["quantity"] == 0.5
    assert detail(engineering, "SUB")["draft"]["revision"] == 1
    assert (
        workspace(
            "request_part", write=True, part_number="NEW-SERIAL", description="Requested identity", reason="variant"
        )[0]
        == 200
    )
    assert workspace("discover", query="new-serial")[1]["result"]["rows"][0]["status"] == "requested"
    assert workspace("retire_part", write=True, part_number="SUB", reason="check uses")[1]["error"] == "bom_in_use"
    review = scope | dict(
        expected_revision=1, effective_date="2026-12-22", serial_scope="ROOT", reason="engineering review"
    )
    assert workspace("approve", write=True, **review)[0] == 409
    assert workspace("submit", write=True, **review)[1]["result"]["status"] == "submitted"
    with pytest.raises(Forbidden):
        workspace("approve", write=True, sid=OPERATOR.sid, **review)
    assert workspace("approve", write=True, **review)[1]["result"]["status"] == "approved"
    assert workspace("verify", write=True, **review)[1]["error"] == "bom_readback_pending"
    publish(policies, quantity=2.75, stock=16, captured_now=True)
    assert workspace("verify", write=True, **review)[1]["result"]["status"] == "readback_mismatch"
    assert detail(engineering, "ROOT")["part_kind"] == "P"


def test_verified_readback_uses_only_fresh_official_rows_and_retirement_is_enforced(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    root = detail(engineering, "ROOT")
    body = change(root)
    body["lines"][0]["quantity"] = 3.5
    assert engineering("save", body)[0] == 200
    settings = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        source_fingerprint=root["source_fingerprint"],
        expected_revision=1,
        effective_date="2026-12-22",
        serial_scope="",
        reason="official observation",
    )
    assert workspace("submit", write=True, **settings)[0] == 200
    policies[3].execute("UPDATE companion_service.principals SET release_boms=true WHERE sid=%s", (OPERATOR.sid,))
    assert workspace("approve", write=True, sid=OPERATOR.sid, **settings)[0] == 200
    # An independently published new generation whose capture predates approval cannot verify this release.
    publish(policies, quantity=3.5, stock=5)
    settings["source_fingerprint"] = detail(engineering, "ROOT")["source_fingerprint"]
    assert workspace("verify", write=True, **settings)[1]["error"] == "bom_readback_pending"
    publish(policies, quantity=3.5, stock=6, captured_now=True)
    result = workspace("verify", write=True, **settings)
    assert result[0] == 200 and result[1]["result"]["status"] == "verified"
    assert workspace("retire_bom", write=True, **settings)[0] == 200
    current = detail(engineering, "ROOT")
    assert engineering("save", change(current))[1]["error"] == "invalid_bom_transition"
    assert workspace("recall_bom", write=True, **settings)[0] == 200
    assert engineering("save", change(current))[0] == 200
    assert workspace("retire_part", write=True, part_number="COMP", reason="retire empty component")[0] == 200
    sub = detail(engineering, "SUB")
    assert engineering("save", change(sub, lines=[component("COMP")]))[1]["error"] == "invalid_bom_transition"
    assert workspace("recall_part", write=True, part_number="COMP", reason="reactivate")[0] == 200
    assert engineering("save", change(sub, lines=[component("COMP")]))[0] == 200


def test_cross_unit_substitution_requires_confirmed_master_units_and_quantity(engineering, policies):  # noqa: F811
    publish(policies, quantity=2.75)
    root = detail(engineering, "ROOT")
    body = change(root)
    first = body["lines"][0]
    first.update(part_number="COMP", quantity=33)
    assert engineering("save", body)[1]["error"] == "bom_unit_confirmation"
    body["unit_confirmations"] = {first["line_id"]: dict(from_unit="FT", to_unit="EA", quantity=34, ratio=12)}
    assert engineering("save", body)[1]["error"] == "bom_unit_confirmation"
    body["unit_confirmations"][first["line_id"]]["quantity"] = 33
    assert engineering("save", body)[0] == 200
    # An older client recorded a factor. Editing the saved usage must not apply it.
    reopened = detail(engineering, "ROOT")
    assert reopened["draft"]["lines"][0]["quantity"] == 33
    edited = change(reopened)
    edited["lines"][0]["quantity"] = 0.095
    assert engineering("save", edited)[1]["bom"]["draft"]["lines"][0]["quantity"] == 0.095


def test_approved_export_checked_from_independent_new_native_capture(engineering, policies, workspace):  # noqa: F811
    import base64
    import csv
    import io
    from datetime import date, datetime
    from hashlib import sha256

    def stock_rows():
        first = dict(
            BOMNO="ROOT",
            BOMDESCRI="Released shop header",
            PARTNO="SUB",
            ITEMNO=10,
            QTY=2.75,
            PART_ASSY="P",
            REFDESMEMO="Cut and tack",
            SDATE=date(2026, 1, 1),
            EDATE=None,
            ALTPART1="ALT-A",
            STAGEBIN="WEST",
        )
        return [first, first | dict(QTY=-1.5, REFDESMEMO="Cancel one option", ALTPART1="ALT-B", STAGEBIN="EAST")]

    publish(policies, quantity=2.75, native_rows=stock_rows())
    root = detail(engineering, "ROOT")
    body = change(root)
    body["lines"][0]["quantity"] = 4.5
    for line in body["lines"]:
        line["item_number"] = "0020"
    assert engineering("save", body)[0] == 200
    coordinates = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=root["source_fingerprint"],
    )
    review = coordinates | dict(
        reason="Engineering signs exact occurrences", effective_date="2020-01-01", serial_scope=""
    )
    with pytest.raises(Forbidden):
        workspace("release_file", sid=OPERATOR.sid, **coordinates)
    assert workspace("release_file", **coordinates)[1]["error"] == "invalid_bom_transition"
    assert workspace("submit", write=True, **review)[0] == 200
    assert workspace("approve", write=True, **review)[0] == 200
    newer = detail(engineering, "ROOT")
    new_body = change(newer, header_comment="Unapproved further development")
    assert engineering("save", new_body)[1]["bom"]["draft"]["revision"] == 2
    audit = workspace("history", parent_part_number="ROOT", source_revision="R1", offset=99)[1]["result"]
    assert audit["rows"] == [] and audit["active_approval"]["revision"] == 1
    result = workspace("release_file", **coordinates)
    assert result[0] == 200
    file = result[1]["result"]
    export = base64.b64decode(file["file_base64"], validate=True)
    assert file["line_count"] == 2 and sha256(export).hexdigest() == file["sha256"]
    rows = list(csv.DictReader(io.StringIO(export.decode("cp1252"))))
    assert [r["ALTPART1"] for r in rows] == ["ALT-A", "ALT-B"]
    assert [r["STAGEBIN"] for r in rows] == ["WEST", "EAST"]
    assert [float(r["QTY"]) for r in rows] == [4.5, -1.5]
    assert [r["ITEMNO"] for r in rows] == ["20", "20"]
    assert [r["item_number"] for r in detail(engineering, "ROOT")["draft"]["lines"]] == ["0020", "0020"]
    for row in rows:
        row["ITEMNO"] = int(row["ITEMNO"])
        row["QTY"] = float(row["QTY"])
        for field in ("SDATE", "EDATE"):
            row[field] = datetime.strptime(row[field], "%m/%d/%Y").date() if row[field] else None
    drift = [rows[0] | {"ALTPART1": "WRONG"}, rows[1]]
    publish(policies, quantity=4.5, native_rows=drift, captured_now=True)
    review["source_fingerprint"] = detail(engineering, "ROOT")["source_fingerprint"]
    bad = workspace("verify", write=True, **review)
    assert (
        bad[0] == 200
        and bad[1]["result"]["status"] == "readback_mismatch"
        and bad[1]["result"]["warnings"] == ("native_metadata",)
    )
    publish(policies, quantity=4.5, native_rows=rows, captured_now=True)
    good = workspace("verify", write=True, **review)
    assert good[0] == 200 and good[1]["result"]["status"] == "verified"
    assert detail(engineering, "ROOT")["part_kind"] == "P"


def test_numeric_source_positions_keep_physical_ties_and_pre041_draft_fingerprint(engineering, policies):  # noqa: F811
    from psycopg.types.json import Jsonb

    from book_builder.service.bom_compare import raw
    from book_builder.service.bom_editor import _digest

    def row(item, part, memo):
        return dict(
            BOMNO="ROOT",
            BOMDESCRI="Reference",
            PARTNO=part,
            ITEMNO=item,
            QTY=1,
            PART_ASSY="P",
            REFDESMEMO=memo,
            SDATE=None,
            EDATE=None,
            ALTPART1="",
            STAGEBIN="",
        )

    physical = [
        row(2, "SUB", "First physically"),
        row(10, "LEAF", "Last numerically"),
        row(2, "SUB", "Second physically"),
        row(1, "COMP", "First numerically"),
    ]
    publish(policies, quantity=1, native_rows=physical)
    current = detail(engineering, "ROOT")
    source = current["source_lines"]
    assert [r["item_number"] for r in source] == ["1", "2", "2", "10"]
    assert [r["reference"] for r in source[1:3]] == ["First physically", "Second physically"]
    # 0.1.41 stored SQLite's text order and the digest of only the authored fields.
    historic = sorted(source, key=lambda r: r["item_number"])
    digest = _digest(["ROOT", "R1", [raw(r) for r in historic]])
    assert digest == current["source_fingerprint"]
    stored = [{k: v for k, v in r.items() if k not in ("part_kind", "part_category")} for r in historic]
    header = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        description="ROOT",
        source_fingerprint=digest,
        source_lines=stored,
    )
    policies[3].execute(
        "INSERT INTO companion_service.preliminary_bom_revisions "
        "(parent_part_number,source_revision,revision,source_fingerprint,source,lines,actor_sid,command_id,input_sha256) "
        "VALUES('ROOT','R1',1,%s,%s,%s,%s,%s,%s)",
        (digest, Jsonb(header), Jsonb(stored), ADMIN.sid, uuid4(), "0" * 64),
    )
    reopened = detail(engineering, "ROOT")
    assert reopened["draft"]["source_fingerprint"] == reopened["source_fingerprint"]
    assert [r["line_id"] for r in reopened["draft"]["lines"]] == [r["line_id"] for r in historic]
    assert [r["item_number"] for r in reopened["source_lines"]] == ["1", "2", "2", "10"]


def test_copy_provenance_is_exact_and_recorded_only_on_actual_destination_save(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=2.75)
    source = detail(engineering, "ROOT")
    target = detail(engineering, "UTLN-TEST")
    original = source["source_lines"][0]
    copied = component(original["part_number"], 4)
    origin = dict(
        source_part_number="ROOT",
        source_revision="R1",
        source_fingerprint=source["source_fingerprint"],
        preliminary_revision=0,
        selected_line_ids=[original["line_id"]],
        target_line_ids=[copied["line_id"]],
        mode="replace",
    )
    request = change(target, lines=[copied], copy_origins=[origin])
    key = str(uuid4())
    saved = engineering("save", request, key=key)
    assert saved[0] == 200 and engineering("save", request, key=key) == saved
    request["copy_origins"] = [origin | {"selected_line_ids": ["absent"]}]
    request["expected_revision"] = 1
    assert engineering("save", request)[0] == 409
    assert engineering("save", change(saved[1]["bom"], header_comment="Independent change"))[0] == 200
    events = workspace("history", parent_part_number="UTLN-TEST", source_revision="R1")[1]["result"]["rows"]
    assert [(r["revision"], r["copy_origin"]) for r in events if r["action"] == "copy"] == [(1, origin)]
