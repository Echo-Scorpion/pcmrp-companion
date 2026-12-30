"""The authenticated service, HTTP bridge and desktop all admit the same closed Production routes."""

from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, READ_ROUTES, WRITE_ROUTES, ServiceRequest
from book_builder.service.api import openapi

READ = {
    "cards",
    "kanban-desk",
    "kanban-reorder",
    "kanban-phone",
    "procedures",
    "procedure",
    "procedure-log",
    "skills",
    "skill-history",
    "task-board",
    "task-alerts",
    "task-detail",
    "task-options",
}
READ.update({"sop-media", "sop-reviewers", "sop-requests", "sop-word", "sop-insights"})
READ.update({"sop-copy", "sop-copies"})
READ.add("sop-approval-pdfs")
READ.add("sop-protected-pdf")
READ.add("sop-impact")
READ.add("sop-lifecycle")
READ.add("sop-access")
READ.add("sop-site-team")
READ.add("sop-posts")
READ.add("sop-feedback-policy")
READ.add("sop-brand")
READ.update({"sop-capture", "sop-phone"})
READ.update({"sop-mobile-route", "sop-mobile-source"})
READ.add("sop-staff-manual")
READ.add("sop-my-feedback")
READ.update(
    {
        "skills-roster",
        "skills-sessions",
        "skills-matrices",
        "skills-library",
        "skills-register",
        "skills-courses",
        "skills-plan",
        "skills-queue",
        "skills-mine",
        "skills-assignment",
        "skills-passes",
        "skills-boards",
        "skills-witness",
        "skills-witness-desk",
        "skills-witness-phone",
        "skills-class",
        "skills-page",
        "skills-illustration",
        "skills-file",
        "skills-report",
        "skills-slips",
    }
)
WRITE = {
    "kanban-bulk",
    "kanban-phone-save",
    "kanban-review",
    "kanban-settings",
    "kanban-reorder-send",
    "save-cards",
    "confirm-labels",
    "refill",
    "save-procedure",
    "sop-organize",
    "review-procedure",
    "record-procedure",
    "resolve-record",
    "sop-upload",
    "sop-start",
    "sop-request",
    "sop-decide",
    "sop-assign",
    "sop-set-access",
    "sop-set-site-team",
    "sop-set-archived",
    "sop-post",
    "sop-set-feedback",
    "sop-set-brand",
    "sop-pair",
    "sop-send",
    "sop-mobile-upload",
    "sop-mobile-save",
    "sop-issue",
    "sop-placement",
    "save-target",
    "assess",
    "task-assign",
    "task-set-alerts",
    "task-change",
    "task-start",
    "task-submit",
    "skills-people",
    "skills-course",
    "skills-assign",
    "skills-group",
    "skills-matrix",
    "skills-definition",
    "skills-record",
    "skills-pass",
    "skills-board",
    "skills-item",
    "skills-session",
    "skills-signoff",
    "skills-pair",
    "skills-sign",
    "skills-answer",
    "skills-upload",
    "skills-observation",
    "skills-submit",
    "skills-check",
    "skills-goal",
}


def test_only_commands_require_keys_and_every_request_includes_a_service_context():
    document = openapi()
    paths = {path for path in document["paths"] if path.startswith("/lean/")}
    assert paths == {"/lean/" + name for name in READ | WRITE}
    assert paths & WRITE_ROUTES == {"/lean/" + name for name in WRITE}
    assert paths & READ_ROUTES == {"/lean/" + name for name in READ}
    for path in paths:
        operation = document["paths"][path]["post"]
        write = path in WRITE_ROUTES
        schema = operation["requestBody"]["content"]["application/json"]["schema"]["$ref"].split("/")[-1]
        assert "expected_context" in document["components"]["schemas"][schema]["required"]
        assert any(p["name"] == "X-PCMRP-Command-Id" for p in operation["parameters"]) is write
        assert operation["responses"]["409"]["content"]["application/json"]["schema"] == {
            "$ref": "#/components/schemas/ErrorResponse"
        }
        args = ("POST", path, b"{}", "application/json", CONTRACT, "")
        ServiceRequest(*args, str(uuid4()) if write else "").validate()
        with pytest.raises(Rejected):
            ServiceRequest(*args, "" if write else str(uuid4())).validate()
    with pytest.raises(Rejected):
        ServiceRequest("POST", "/lean/post-inventory", b"{}", "application/json", CONTRACT, "", str(uuid4())).validate()


def test_gateway_and_companion_native_client_keep_observations_and_writes_separate():
    root = Path(__file__).resolve().parents[2]
    gateway = (root / "scripts/service/gateway/ServiceRequest.cs").read_text()
    client = (root / "crates/pilot-client/src/lib.rs").read_text()
    for desktop, read, write in (
        (
            False,
            gateway.split("Reads =")[1].split("Writes =")[0],
            gateway.split("Writes =")[1].split("internal ServiceRequest")[0],
        ),
        (
            True,
            client.split("let read = surface == Surface::Companion")[1].split("let write = match surface")[0],
            client.split("let write = match surface")[1].split("};")[0],
        ),
    ):
        for name in READ | WRITE:
            path = f'"/lean/{name}"'
            if desktop and name in (
                "sop-phone",
                "sop-send",
                "kanban-phone",
                "kanban-phone-save",
                "sop-mobile-route",
                "sop-mobile-source",
                "sop-staff-manual",
                "sop-mobile-upload",
                "sop-mobile-save",
                "skills-witness-phone",
                "skills-sign",
            ):
                assert path not in read and path not in write
                continue
            assert (path in read) == (name in READ)
            assert (path in write) == (name in WRITE)
