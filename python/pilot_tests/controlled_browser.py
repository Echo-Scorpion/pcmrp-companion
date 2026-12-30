"""Opt-in Playwright + signed, disposable PostgreSQL test.

Run pytest pilot_tests/controlled_browser.py -s from python with the app's
Playwright tools present. No installed app, operator data or Windows dialogs.
"""

import base64
import json
import os
import subprocess
from io import BytesIO
from pathlib import Path

import pytest
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas

from book_builder.service.store import Forbidden
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_controlled_service import crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

_APP = Path(__file__).resolve().parents[2] / "apps" / "aerial-book-builder"


@pytest.fixture(scope="session")
def local_postgres(tmp_path_factory):
    # Initialization competes with Chromium and other desktop QA on Windows.
    # Keep durability and per-request timeouts identical to the service tests.
    with _owned_postgres(tmp_path_factory, initialization_seconds=180) as database:
        yield database


def _drawing(holes):
    output = BytesIO()
    document = Canvas(output, pagesize=(460, 245))
    for title in ("Plate face", "Weld side"):
        document.setFont("Helvetica-Bold", 14)
        document.drawString(25, 210, f"{title} - {len(holes)} holes")
        document.setLineWidth(2)
        document.setStrokeColorRGB(0.13, 0.23, 0.34)
        document.rect(34, 65, 392, 115)
        for x in holes:
            document.circle(x, 120, 22)
        document.setFont("Helvetica", 11)
        document.drawString(25, 30, "Synthetic training sheet")
        document.showPage()
    document.save()
    return base64.b64encode(output.getvalue()).decode()


def _signed(params, send, service):
    path = params["path"]
    assert path.startswith(("/documents/", "/forms/"))
    body = json.loads(params["body"])
    sid = body["expected_context"]["actor_sid"]
    assert sid in (ADMIN.sid, OPERATOR.sid)
    assert context(service, sid=sid) == body["expected_context"]
    try:
        status, result = send(path, sid, body=body, command_id=params.get("commandId") or "")
    except Forbidden:
        status, result = 403, {"error": "forbidden"}
    if status != 200:
        print(f"{path} returned {status} {result['error']}")
    return {
        "status": status,
        "headers": {"content-type": "application/json"},
        "bodyBase64": base64.b64encode(json.dumps(result).encode()).decode(),
    }


@pytest.mark.timeout(300, func_only=True)
def test_signed_desktop_workflow(crew, users, operations, tmp_path):  # noqa: F811
    request, switch, _ = crew
    send, _, _ = users
    for system in ("documents", "forms"):
        switch(system)

    roles = {
        role: send("/users/access", actor.sid, body={"include_systems": True})[1]
        for role, actor in (("supervisor", ADMIN), ("member", OPERATOR))
    }
    # Only the Playwright process can send these commands. Keep service keys
    # and database details in the disposable fixture, outside the WebView.
    with subprocess.Popen(
        ["node", "tests/controlled-ui.mjs", "--signed"],
        cwd=_APP,
        env=os.environ | {"CONTROLLED_OUTPUT": str(tmp_path)},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    ) as test:
        try:
            data = {"roles": roles, "a": _drawing([140, 230, 320]), "b": _drawing([80, 180, 280, 380])}
            print(json.dumps(data), file=test.stdin, flush=True)
            for line in test.stdout:
                if not line.startswith("@controlled "):
                    print(line.rstrip())
                    continue
                params = json.loads(line.removeprefix("@controlled "))
                result = _signed(params, send, operations)
                print(json.dumps(result), file=test.stdin, flush=True)
            assert test.wait(timeout=20) == 0
        finally:
            if test.poll() is None:
                test.kill()
    documents = request("/documents/list", view="links")[1]["items"]
    assert sorted((item["publication"]["label"], item["publication"]["status"]) for item in documents) == [
        ("A", "withdrawn"),
        ("B", "superseded"),
    ]
    latest = request("/documents/detail", code="DW-24")[1]
    original = request("/documents/detail", code="DW-24", revision="1")[1]
    assert latest["publication"]["label"] == "C"
    assert latest["definition"]["file"] == original["definition"]["file"]
    assert latest["definition"]["source_version"] == "001.60"
    forms = request("/forms/list", view="links")[1]["items"]
    assert len(forms) == 2
    old = next(item for item in forms if item["publication"]["label"] == "A")
    assert old["link"]["stage"] == "correct" and old["link"]["version"] == "3"
    assert next(item for item in forms if item["publication"]["label"] == "B")["link"]["version"] == "0"
    signed = request("/forms/detail", link_id=old["link"]["link_id"], version="2")[1]["entry"]
    assert signed["recorded"]["sid"] == OPERATOR.sid and len(signed["exceptions"]) == 2
    assert {answer["value"] for answer in signed["answers"]} == {"Left", "2.900", "Fail", True}

    drawing = PdfReader(tmp_path / "drawing.pdf")
    assert len(drawing.pages) == 2
    for page in drawing.pages:
        content = " ".join(page.extract_text().split())
        assert "DW-24" in content and "001.60" in content and "WO-15" in content
        assert "Check the left bracket" in content and "Verify the left tab" in content
        assert len(page.images) > 0
    long_copy = PdfReader(tmp_path / "long.pdf")
    assert len(long_copy.pages) == 3
    notes = long_copy.pages[0].extract_text()
    assert "Step 1 " in notes and "Step 24 " in notes
    for page in long_copy.pages[1:]:
        content = page.extract_text()
        assert "DW-24" in content and "Rev C" in content and "Keep with" in content
        assert "Step 24 " not in content and len(page.images) > 0
    copy = " ".join(page.extract_text() for page in PdfReader(tmp_path / "evidence.pdf").pages)
    assert "2.900" in copy and "Fail" in copy and "3.500" not in copy
    assert "Historical evidence" in copy and "WO-15" in copy
    print("Checked approved bytes, both pins, signed answers, response versions and printed pages.")
