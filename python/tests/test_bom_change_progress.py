"""Bulk review remains tied to the applied save when another revision replaces it."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

from book_builder.service.bom_change_progress import _lifecycles
from book_builder.service.bom_workspace_values import WorkspaceQuery


def test_queue_defaults_still_allow_the_original_unfiltered_inbox():
    queue = WorkspaceQuery.model_validate(dict(query=dict(action="ecn_queue"))).query
    assert queue.bom_target is None and not queue.include_dependencies


def test_returned_link_retains_the_exact_submission_after_a_new_approval():
    events = []

    def add(version, action, status, returned=None):
        key = uuid4()
        events.append(
            dict(
                parent_part_number="FRAME",
                source_revision="V1",
                revision=version,
                action=action,
                status=status,
                event_id=key,
                saved_at=datetime.now(UTC),
                returned=returned,
            )
        )
        return str(key)

    add(1, "submit", "submitted")
    key = add(2, "submit", "submitted")
    hold = dict(reason="Check the upper bracket", corrections=[dict(field="quantity", line_id="right")])
    add(2, "return_bom", "preliminary", returned=hold)
    add(3, "submit", "submitted")
    add(3, "approve", "approved")
    status = _lifecycles(SimpleNamespace(execute=lambda sql, params: events), ["FRAME"])
    assert status["FRAME", "V1", 1]["status"] == "superseded"
    assert status["FRAME", "V1", 2] == dict(status="returned", submission_id=key, returned=hold)
    assert status["FRAME", "V1", 3]["status"] == "approved"
