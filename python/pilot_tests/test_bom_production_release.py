"""Check production-only scope, allowed window and durable retry boundaries."""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.service.bom_production_transport import (
    MANIFEST,
    ReleaseUnavailable,
    SharedReleaseWriter,
    parse_window,
    production_request,
)
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_direct_release import NativeDouble, stage
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


class Window:
    def __init__(self):
        self.session = NativeDouble()

    def for_parent(self, number):
        if number != "ROOT":
            raise ReleaseUnavailable("Wrong BOM")
        return self.session


def test_time_bounds_identity_parent_and_manifest_shape():
    now = datetime.now(UTC).replace(microsecond=0)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    row = dict(
        schema="companion-bom-release-production-1",
        instance_id=str(uuid4()),
        source_instance_id=str(uuid4()),
        target_id=str(uuid4()),
        writer_sha256="A" * 64,
        data_path=r"D:\Test",
        data_identity="12345678:0123456789ABCDEF",
        service_sid="S-1-5-18",
        window_start_utc=now.strftime(fmt),
        window_end_utc=(now + timedelta(hours=1)).strftime(fmt),
        allowed_parent="ROOT",
        company_label="Sample",
    )

    def read(time=now, parent="ROOT", **changes):
        return parse_window(json.dumps(row | changes), row["instance_id"], row["source_instance_id"], parent, time)

    assert read()[0] == row
    with pytest.raises(ReleaseUnavailable, match="closed"):
        read(time=now + timedelta(hours=1))
    with pytest.raises(ReleaseUnavailable, match="different BOM"):
        read(parent="ANOTHER")
    for invalid in (
        {"instance_id": str(uuid4())},
        {"source_instance_id": str(uuid4())},
        {"window_end_utc": (now + timedelta(hours=5)).strftime(fmt)},
        {"injected": "path"},
        {"company_label": "Foo\u202e"},
        {"writer_sha256": "deadbeef"},
    ):
        with pytest.raises(ValueError):
            read(**invalid)


def test_shared_service_cannot_fall_back_to_practice_or_ambiguous_transports(tmp_path):
    shared = SharedReleaseWriter(tmp_path, uuid4(), uuid4())
    with pytest.raises(ReleaseUnavailable, match="closed"):
        shared.for_parent("ROOT")
    (tmp_path / "bom-release-practice.json").write_text("{}")
    with pytest.raises(ReleaseUnavailable, match="enrollment"):
        shared.for_parent("ROOT")
    for name in (MANIFEST, "bom-release-remote.json"):
        (tmp_path / name).write_text("{}")
    with pytest.raises(ReleaseUnavailable, match="enrollment"):
        shared.for_parent("ROOT")


def test_envelope_has_no_create_master_or_unselected_parent():
    def envelope(*, op="inspect", part="ROOT", **params):
        return production_request("ROOT", "A" * 64, op, uuid4(), part, **params)

    assert set(envelope()) == {"parent", "enrollment_sha256", "operation", "operation_id"}
    for fields in (
        dict(op="create_design"),
        dict(new_master={}),
        dict(part="OTHER"),
        dict(op="apply", expected={"rows": []}, desired={"rows": [{}]}),
    ):
        with pytest.raises(ReleaseUnavailable):
            envelope(**fields)


def test_serial_proposal_can_be_reviewed_but_never_dispatched(operations, engineering, workspace, policies):  # noqa: F811
    q, _, _ = stage(engineering, workspace, policies)
    window = operations.bom_editor.release_writer = Window()
    page = workspace("review_detail", parent_part_number="ROOT", source_revision="R1", revision=1)[1]["result"]
    assert not page["direct_release_available"] and "Serial-specific" in page["direct_release_notice"]
    assert workspace("release", write=True, **q) == (409, {"error": "bom_release_unavailable"})
    assert window.session.calls == []


def test_only_enrolled_existing_parent_with_permission_can_retry(operations, engineering, workspace, policies):  # noqa: F811
    q, _, _ = stage(engineering, workspace, policies, serial_scope="")
    window = operations.bom_editor.release_writer = Window()
    detail = dict(parent_part_number="ROOT", source_revision="R1", revision=1)
    assert workspace("review_detail", **detail)[1]["result"]["direct_release_available"]
    assert not workspace("review_detail", sid=OPERATOR.sid, **detail)[1]["result"]["direct_release_available"]
    with pytest.raises(Forbidden):
        workspace("release", sid=OPERATOR.sid, write=True, **q)
    window.session.outcome = "lost"
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "not_confirmed"
    original_target = window.session.target_id
    window.session.target_id = str(uuid4())
    assert workspace("release", write=True, **q) == (409, {"error": "invalid_bom_transition"})
    window.session.target_id = original_target
    window.session.outcome = "pass"
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "verified"
    assert window.session.write_count == 1


def test_prior_blank_revision_submission_is_preserved_but_needs_new_review(engineering, workspace, policies):  # noqa: F811
    publish(policies, quantity=2.75, revision="")
    previous = detail(engineering, "ROOT")
    edit = change(previous, header_comment="Saved before the native revision was projected")
    edit["lines"][0]["quantity"] = 3.75
    assert engineering("save", edit)[0] == 200
    q = dict(
        parent_part_number="ROOT",
        source_revision="",
        expected_revision=1,
        source_fingerprint=previous["source_fingerprint"],
        effective_date="2025-01-01",
        serial_scope="",
        reason="Original pending proposal",
    )
    assert workspace("submit", write=True, **q)[0] == 200
    publish(policies, quantity=2.75, revision="A")
    assert detail(engineering, "ROOT")["source_revision"] == "A"
    retained = workspace("review_detail", parent_part_number="ROOT", source_revision="", revision=1)[1]["result"]
    assert retained["source_changed"] and retained["comparison"]["after_comment"] == edit["header_comment"]
    assert any(r["after"]["quantity"] == 3.75 for r in retained["comparison"]["rows"])
    assert workspace("approve", write=True, **q)[0] == 409
    history = workspace("history", parent_part_number="ROOT", source_revision="A", all_revisions=True)[1]["result"]
    assert {r["action"] for r in history["rows"]} >= {"save", "submit"}


def test_clear_entire_bom_cannot_offer_approve_and_send(operations, engineering, workspace, policies):  # noqa: F811
    q, _, _ = stage(engineering, workspace, policies, empty=True, serial_scope="")
    window = operations.bom_editor.release_writer = Window()
    page = workspace("review_detail", parent_part_number="ROOT", source_revision="R1", revision=1)[1]["result"]
    assert not page["direct_release_available"] and "every component" in page["direct_release_notice"]
    assert workspace("release", write=True, **q) == (409, {"error": "bom_release_unavailable"})
    assert window.session.calls == []
