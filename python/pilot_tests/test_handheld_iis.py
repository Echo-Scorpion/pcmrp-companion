"""Keep static site dispatch and the service adapter in step without installing IIS."""

import re
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]


def _check_site(site, expected):
    # Browser mocks and the ASP.NET fixture both bypass the site's IIS handler table.
    bridge = (ROOT / "scripts/probes/service-bridge/IisBridge.cs").read_text(encoding="utf-8")
    aliases = set(re.findall(rf'"/{site}/(api/[a-z-]+)"', bridge))
    assert aliases == {"api/" + action for action in expected}
    config = ROOT / "apps/aerial-book-builder" / site / "public/web.config"
    server = ElementTree.parse(config).find("system.webServer")
    handlers = server.find("handlers")
    assert handlers[0].tag == "clear"
    api = [row for row in handlers.findall("add") if row.get("verb") == "POST"]
    targets = {row.get("path") for row in api}
    assert targets == (aliases if site == "posted" else {"api/*"})
    assert len(api) == len(targets)
    for row in api:
        assert row.get("type") == f"Pcmrp.CompanionBridge.{site.title()}Handler, Pcmrp.BridgeProof"
        assert row.get("resourceType") == "Unspecified"
        assert row.get("preCondition") == "integratedMode"
    [static] = [row for row in handlers.findall("add") if row not in api]
    assert static.get("path") == "*" and static.get("verb") == "GET,HEAD"
    assert static.get("modules") == "StaticFileModule,DefaultDocumentModule"
    assert static.get("requireAccess") == "Read"
    csp = server.find("httpProtocol/customHeaders/add[@name='Content-Security-Policy']")
    assert "connect-src 'self'" in {policy.strip() for policy in csp.get("value").split(";")}


def test_visitor_guides_and_public_skills_boards_have_only_their_two_read_handlers():
    _check_site("posted", {"view", "matrix"})


def test_staff_capture_exposes_the_matching_draft_capture_and_kanban_handler():
    _check_site(
        "capture",
        {
            "session",
            "check",
            "send",
            "card",
            "save-card",
            "edit-source",
            "draft-route",
            "draft-media",
            "save-draft",
            "witness",
            "sign",
        },
    )


def test_staff_station_exposes_the_matching_training_and_manual_handler():
    _check_site("training", {"session", "lesson", "manual", "page", "media", "answer", "witness", "signoff"})
