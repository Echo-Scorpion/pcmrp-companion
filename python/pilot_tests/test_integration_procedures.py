"""Reviewed procedure integration examples on a signed, detached service."""

import base64
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.bridge_assertions import Rejected
from book_builder.service.lean_procedures import ProceduresQuery
from book_builder.service.lean_task_values import TaskBoardQuery
from book_builder.service.sop_media import SopMediaQuery
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import CONTEXT
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_lean_tasks import link
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_sop_service import review, save, stage
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_trusted_integrations import sample, save_once


def test_exact_catalog_assignment_and_current_media_queries_are_closed_and_optional():
    def parse(model, **fields):
        return model.model_validate_json(json.dumps({"expected_context": CONTEXT, **fields}))

    criteria = {
        "exact_id": "INS-AD",
        "exact_title": "Box & *",
        "created_from": "2025-02-01",
        "created_to": "2025-02-28",
    }
    selected = parse(ProceduresQuery, **criteria)
    assert selected.exact_title == "Box & *"
    assert not set(criteria).intersection(parse(ProceduresQuery).model_dump())
    for change in (
        {"created_to": "2025-01-31"},
        {"created_to": "2025-02-30"},
        {"exact_id": "*"},
        {"exact_title": "  "},
    ):
        with pytest.raises(ValidationError):
            parse(ProceduresQuery, **(criteria | change))
    assert parse(TaskBoardQuery, procedure_id="INS-AD").procedure_id == "INS-AD"
    with pytest.raises(ValidationError):
        parse(TaskBoardQuery, procedure_id="a*")
    query = dict(procedure_id="INS-AD", revision="1", sha256="a" * 64)
    assert parse(SopMediaQuery, **query, approved_only=True).approved_only
    assert "approved_only" not in parse(SopMediaQuery, **query).model_dump()
    with pytest.raises(ValidationError):
        parse(SopMediaQuery, **query, approved_only=True, record_id="R-1")


def content(key, **fields):
    initial = sample("procedure")
    initial.pop("approvers")
    return {**initial, "procedure_id": key, "requires_reverification": False, **fields}


def release(call, key, previous="0", **fields):
    status, created = save(call, content(key, **fields), previous, approvers=[OTHER], expect_no_holds=True)
    assert status == 200, created
    version = created["revision"]
    approved = review(call, OTHER, version, procedure_id=key)
    assert approved[1]["outcome"] == "approved"
    return version


def test_title_is_literal_and_multiple_matches_stay_distinct_from_one_release_and_its_open_tasks(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    keys = ("DEMO-A", "DEMO-AA")
    day = datetime.now(UTC).date() + timedelta(days=1)
    title = "Box & * 10%"
    for key in keys:
        release(call, key, title=title, tags=["Line B"], review_on="2030-01-01")
        link(
            call,
            dict(
                procedure_id=key,
                revision="1",
                worker_sid=OPERATOR.sid,
                station="Training bench",
                schedule={"first_on": day.isoformat(), "due_time": "09:00", "zone": "UTC"},
            ),
        )
    release(call, "DEMO-Z", title="Box & * 10% (other)")
    query = dict(show="approved", finder=True, include_created=True, exact_title="  box & * 10% ", tag="line b")
    matches = call("procedures", **query)[1]["items"]
    assert [r["procedure_id"] for r in matches] == list(keys)
    created = matches[0]["raised_on"]
    exact = dict(**query, exact_id=keys[0], created_from=created, created_to=created)
    assert call("procedures", **exact)[1]["items"] == matches[:1]
    for missing in (
        {"exact_title": "Box*"},
        {"exact_id": "DEMO"},
        {"created_from": None, "created_to": "1900-01-01"},
        {"date_field": "review", "date_from": "2030-01-02"},
    ):
        assert not call("procedures", **(exact | missing))[1]["items"]
    with pytest.raises(Rejected):
        call("procedures", **(exact | {"created_from": "2030-02-01", "created_to": "2030-01-31"}))
    assert save(call, content(keys[0], title="Unapproved title"), "1", approvers=[OTHER])[0] == 200
    assert not call("procedures", OPERATOR.sid, exact_title="Unapproved title")[1]["items"]
    assert call("procedures", OPERATOR.sid, **exact)[1]["items"][0]["revision"] == "1"
    board = call("task-board", view="all", procedure_id=keys[0])[1]
    assert board["counts"]["all"] == 1
    (row,) = board["items"]
    assert row["worker"]["sid"] == OPERATOR.sid and row["status"] == "planned"
    assert row["procedure_id"] == keys[0] and row["due_on"] == day.isoformat()
    assert not call("task-board", view="all", procedure_id=keys[1], mine=True)[1]["items"]


def test_current_attachment_cannot_be_taken_from_evidence_a_draft_or_a_replaced_revision(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    key = "DEMO-CHECK"
    photo, raw = picture("blue")
    stage(call, photo, raw)
    step = sample("procedure")["steps"][0] | {"media": [photo]}
    query = dict(procedure_id=key, sha256=photo["sha256"], revision="1", approved_only=True)
    assert save(call, content(key, steps=[step]), approvers=[OTHER])[0] == 200
    assert call("sop-media", **query)[0] == 409
    assert review(call, OTHER, procedure_id=key)[1]["outcome"] == "approved"
    with pytest.raises(Forbidden):
        call("sop-media", OPERATOR.sid, **query)
    assert base64.b64decode(call("sop-media", **query)[1]["data"]) == raw
    with pytest.raises(Rejected):
        call("sop-media", **query, record_id="R1")
    release(call, key, previous="1")
    assert call("sop-media", **query)[0] == 409
    assert call("sop-media", **(query | {"revision": "2"}))[0] == 409
    # Historical records in the signed desktop retain their original references.
    query.pop("approved_only")
    assert base64.b64decode(call("sop-media", OPERATOR.sid, **query)[1]["data"]) == raw


def test_metadata_and_step_detail_proposals_keep_release_and_assignments_unchanged_until_approval(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    folder = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations"
    examples = json.loads((folder / "procedureExamples.json").read_text(encoding="utf-8"))
    prior_paper = {"colour": "teal", "watermark": "Practice fixture", "cards": {"pending_label": "Check"}}
    for name, example in examples.items():
        fields = example["fields"].copy()
        key = fields.pop("procedure_id")
        previous = fields.pop("expected_revision")
        version = "0"
        while int(version) < int(previous):
            version = release(call, key, previous=version, paper=prior_paper)
        approved = call("procedure", procedure_id=key, revision=version, check_library_holds=True)[1]
        original = approved["content"]
        proposed = original | {"requires_reverification": True, "revision_note": fields.pop("revision_note")}
        if name == "metadata":
            proposed["paper"] = original["paper"] | fields.pop("paper")
            proposed.update(fields)
        else:
            assert name == "details"
            assert fields.pop("step") == 1
            proposed["steps"] = [original["steps"][0] | fields]
        request = dict(
            expected_revision=version,
            expected_status="approved",
            expect_no_holds=True,
            content=proposed,
            approvers=[approver["sid"] for approver in approved["approvers"]],
        )
        command = str(uuid4())
        draft = save_once(call, "save-procedure", command, "draft", key, **request)
        assert call("save-procedure", **request)[0] == 409
        assert call("save-procedure", command=command, **(request | {"content": original}))[0] == 409
        assert call("procedure", OPERATOR.sid, procedure_id=key)[1]["content"] == original
        current = call("procedure", procedure_id=key, revision=draft, check_library_holds=True)[1]
        assert current["selected"]["status"] == "draft"
        assert current["content"]["steps"][0]["warning"] == original["steps"][0]["warning"]
        assert current["content"]["paper"]["cards"] == original["paper"]["cards"]
        assert current["content"]["paper"]["watermark"] == prior_paper["watermark"]
        assert current["content"]["requires_reverification"]
        assert [p["sid"] for p in current["approvers"]] == [OTHER]
        assert review(call, OTHER, draft, procedure_id=key)[1]["outcome"] == "approved"
        assert call("procedure", OPERATOR.sid, procedure_id=key)[1]["content"] == current["content"]
