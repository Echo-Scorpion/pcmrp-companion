"""Human BOM revisions, independent retained snapshots and readable Engineering audit history."""

from uuid import uuid4

import pytest

from book_builder.service import bom_revision_history as audit
from book_builder.service import bom_workspace
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_labels_follow_approvals_and_preserve_submitted_snapshots(engineering, workspace, policies, monkeypatch):  # noqa: F811
    publish(policies, quantity=2.75)
    number = "ROOT"
    bom = detail(engineering, number)
    identity = dict(parent_part_number=number, source_revision="R1")
    review = dict(
        **identity,
        source_fingerprint=bom["source_fingerprint"],
        effective_date="2026-12-22",
        reason="Weld fixture clearance",
        serial_scope="",
    )
    # Model a real pre-upgrade draft, before Companion wrote save annotations.
    key = str(uuid4())
    original = change(bom)
    original["lines"][0]["quantity"] = 4
    with monkeypatch.context() as patch:
        record = bom_workspace.event

        def old_event(db, actor, part, series, version, action, status, details):
            if action != "save_annotation":
                record(db, actor, part, series, version, action, status, details)

        patch.setattr(bom_workspace, "event", old_event)
        assert engineering("save", original, key=key)[1]["bom"]["draft"]["revision_label"] == "0.1"
    assert workspace("submit", write=True, expected_revision=1, **review)[1]["result"]["revision_label"] == "0.1"

    policies[3].execute(
        "UPDATE companion_service.principals SET account_name=%s WHERE sid=%s", ("ACME\\EngineeringOperator", ADMIN.sid)
    )
    monkeypatch.setattr(audit, "current_account_name", lambda *_a, **_k: "ACME\\EngineeringOperator")
    monkeypatch.setattr(audit.account_directory, "employee_display_name", lambda *_: "Casey Engineer")
    body = change(detail(engineering, number), save_description="Use the revised shop dimensions")
    body["lines"][1]["reference"] = "Mill after weld"
    body["lines"].pop(2)
    assert engineering("save", body)[1]["bom"]["draft"]["revision_label"] == "0.2"
    assert workspace("approve", write=True, expected_revision=1, **review)[1]["result"]["revision_label"] == "1"
    assert engineering("save", original, key=key)[1]["bom"]["draft"]["revision_label"] == "0.1"
    assert workspace("submit", write=True, expected_revision=2, **review)[1]["result"]["revision_label"] == "0.2"
    assert workspace("approve", write=True, expected_revision=2, **review)[1]["result"]["revision_label"] == "2"
    assert detail(engineering, number)["draft"]["revision_label"] == "2"
    for version in ["2.1", "2.2"]:
        assert engineering("save", change(detail(engineering, number)))[1]["bom"]["draft"]["revision_label"] == version

    page = workspace("history", **identity)[1]["result"]
    assert page["active_approval"]["revision_label"] == "2"
    saves = {row["revision"]: row for row in page["rows"] if row["action"] == "save"}
    assert [(n, saves[n]["revision_label"]) for n in sorted(saves)] == [(1, "0.1"), (2, "0.2"), (3, "2.1"), (4, "2.2")]
    assert saves[1]["actor_name"] == "Casey Engineer"
    assert saves[1]["change_summary"] == "1 modified" and "quantity 2.75 → 4" in saves[1]["change_details"][0]
    assert saves[2]["actor_name"] == "Casey Engineer" and saves[2]["reason"] == "Use the revised shop dimensions"
    assert saves[2]["change_summary"] == "1 removed, 1 modified"
    assert all(any(term in line for line in saves[2]["change_details"]) for term in ("Mill after weld", "LEAF"))
    assert all(row["change_summary"] for row in page["rows"])
    assert not any(row["action"] == "save_annotation" for row in page["rows"])
    assert workspace("discover", query=number)[1]["result"]["rows"][0]["revision_label"] == "2.2"
    # A new official source series can restart opaque storage indices while the parent's public sequence continues.
    publish(policies, quantity=3, revision="R2")
    new = engineering("save", change(detail(engineering, number)))[1]["bom"]["draft"]
    assert new["revision"] == 1 and new["revision_label"] == "2.3"


@pytest.mark.parametrize(("account", "name"), [("SHOP\\Pat", "Pat"), (ADMIN.sid, "Account name unavailable")])
def test_unknown_sid_uses_saved_employee_name_or_clear_fallback(account, name, monkeypatch):
    monkeypatch.setattr(audit, "current_account_name", lambda *a, **k: None)
    audit._account_label.cache_clear()
    assert audit.actor_display_name(ADMIN.sid, account) == name
