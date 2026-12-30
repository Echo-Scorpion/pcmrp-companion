"""Verify durable, opt-in sending through the same checked ECN release used by the desktop."""

# Pytest injects the imported fixtures into test arguments.
# ruff: noqa: F811

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.service.bom_production_transport import parse_window
from book_builder.service.bom_routine_delivery import deliver_one
from pilot_tests.test_bom_direct_release import NativeDouble, stage
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import engineering, policies  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN
from pilot_tests.test_source_publication import store  # noqa: F401


class Routine:
    def __init__(self):
        self.session = NativeDouble()
        self.session.routine_company = self.session.target_id + ":12345678:0123456789ABCDEF"
        self.company = self.session.routine_company

    def for_parent(self, part):
        assert part == "ROOT"
        return self.session

    def routine_company(self, part=None):
        return self.company


def review(call):
    return call("review_detail", parent_part_number="ROOT", source_revision="R1", revision=1)[1]["result"]


def ready(editor):
    return deliver_one(editor, now=datetime.now(UTC) + timedelta(hours=1))


def test_company_enrollment_is_distinct_from_an_open_part_window():
    instance, source = str(uuid4()), str(uuid4())
    row = dict(
        schema="companion-bom-routine-production-1",
        instance_id=instance,
        source_instance_id=source,
        target_id=str(uuid4()),
        writer_sha256="A" * 64,
        data_path=r"D:\Sample",
        data_identity="12345678:0123456789ABCDEF",
        service_sid="S-1-5-18",
        company_label="Fixture",
        release_scope="existing_bom",
    )
    now = datetime.now(UTC)
    for part in ("FIRST", "SECOND"):
        assert parse_window(json.dumps(row), instance, source, part, now, routine=True)[0] == row
    for fields in (
        {"release_scope": "create_part"},
        {"allowed_parent": "*"},
        {"window_end_utc": "2100-01-01T00:00:00Z"},
        {"instance_id": str(uuid4())},
        {"schema": "companion-bom-release-production-1"},
    ):
        with pytest.raises(ValueError):
            parse_window(json.dumps(row | fields), instance, source, "FIRST", now, routine=True)
    with pytest.raises(ValueError):
        parse_window(json.dumps(row), instance, source, "FIRST", now)


def test_approval_survives_lost_client_busy_retry_and_lost_native_reply(operations, engineering, workspace, policies):  # noqa: F811
    editor = operations.bom_editor
    writer = editor.release_writer = Routine()
    q, _, _ = stage(engineering, workspace, policies, serial_scope="")
    pending = review(workspace)
    assert pending["routine_delivery"] == "waiting" and not pending["direct_release_available"]
    assert "automatically" in pending["direct_release_notice"]
    assert not deliver_one(editor)  # First chance belongs to the single-click desktop send.
    writer.session.outcome = "busy"
    assert ready(editor)
    assert review(workspace)["routine_delivery"] == "waiting"
    assert not deliver_one(editor)
    writer.session.outcome = "lost"
    assert ready(editor)
    assert review(workspace)["routine_delivery"] == "checking"
    assert writer.session.write_count == 1
    assert ready(editor)
    assert not ready(editor)
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "verified"
    assert writer.session.write_count == 1


def test_earlier_approval_requires_an_explicit_send_and_content_conflict_stops(
    operations, engineering, workspace, policies
):  # noqa: F811
    editor = operations.bom_editor
    q, _, _ = stage(engineering, workspace, policies, serial_scope="")
    writer = editor.release_writer = Routine()
    assert not review(workspace).get("routine_delivery") and not ready(editor)
    command = (
        policies[-1]
        .execute(
            "SELECT command_id FROM companion_service.bom_workspace_commands WHERE actor_sid=%s LIMIT 1", (ADMIN.sid,)
        )
        .fetchone()[0]
    )
    assert workspace("release", write=True, key=str(command), **q) == (409, {"error": "changed_command"})
    assert not review(workspace).get("routine_delivery") and not ready(editor)
    writer.session.outcome = "busy"
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "retryable"
    writer.session.observed["rows"][0]["STAGEBIN"] = "New shop location"
    assert ready(editor)
    stopped = review(workspace)
    assert stopped["routine_delivery"] == "attention" and not stopped["direct_release_available"]
    assert "review" in stopped["direct_release_notice"]
    assert not ready(editor)
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "conflict"
    assert writer.session.write_count == 0


def test_no_delivery_for_serial_or_unapproved_work(operations, engineering, workspace, policies):  # noqa: F811
    editor = operations.bom_editor
    writer = editor.release_writer = Routine()
    q, _, _ = stage(engineering, workspace, policies, serial_scope="AERIAL-1")
    assert not ready(editor)
    assert workspace("release", write=True, **q)[0] == 409
    assert not ready(editor)
    assert writer.session.calls == []


def test_pending_approval_requires_original_company_and_current_permission(
    operations, engineering, workspace, policies
):  # noqa: F811
    editor = operations.bom_editor
    writer = editor.release_writer = Routine()
    stage(engineering, workspace, policies, serial_scope="")
    original = writer.company
    writer.company = str(uuid4()) + ":12345678:0123456789ABCDEF"
    assert not ready(editor) and not writer.session.calls
    writer.company = original
    owner = policies[-1]
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
    assert ready(editor) and not writer.session.calls
    owner.execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (ADMIN.sid,))
    assert review(workspace)["routine_delivery"] == "attention"
    assert not ready(editor) and not writer.session.calls


def test_future_effective_approval_waits_for_the_shop_date(operations, engineering, workspace, policies, monkeypatch):
    from book_builder.service import bom_release_file, bom_review_queue, bom_routine_delivery
    from pcmrp import production_planning

    editor = operations.bom_editor
    writer = editor.release_writer = Routine()
    today = "2024-12-31"
    for module in (bom_release_file, bom_review_queue, bom_routine_delivery, production_planning):
        monkeypatch.setattr(module, "planning_as_of_date", lambda: today)
    q, _, _ = stage(engineering, workspace, policies, serial_scope="")
    assert not ready(editor) and not writer.session.calls
    assert q["effective_date"] in review(workspace)["direct_release_notice"]
    assert workspace("release", write=True, **q)[1]["result"]["status"] == "queued"
    assert not writer.session.calls
    today = q["effective_date"]
    assert ready(editor) and writer.session.write_count == 1
    assert not ready(editor)
