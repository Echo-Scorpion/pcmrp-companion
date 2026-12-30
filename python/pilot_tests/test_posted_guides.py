"""Synthetic viewer. No anonymous IIS deployment, live origin, privileged Windows account or actual files."""

import base64
import io
import secrets
from uuid import uuid4

import pytest
from pypdf import PdfReader

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_service import save
from pilot_tests.test_source_publication import store  # noqa: F401

ORIGIN = "https://manuals.example:8443"
TARGET = {"procedure_id": "INS-10"}
STALE = (409, {"error": "stale_lean"})
NO_ACCESS = (404, {"error": "not_found"})
BASE = {"action": "publish", "expected_version": "0", "revision": "1", "confirmed": True, "days": 30}


@pytest.fixture
def posted(lean, users, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    monkeypatch.setenv("PCMRP_POSTED_ORIGIN", ORIGIN)

    def view(code, mode="steps", sid=BOOTSTRAP_SUBJECT, **options):
        return users[0]("/posted/current", sid, body={"token": code, "view": mode, **options})

    return call, enable, view


def activate(call, target=TARGET, **fields):
    values = BASE | target | fields
    request = str(uuid4())
    result = call("sop-post", command=request, **values)
    assert result[0] == 200, result
    assert call("sop-post", command=request, **values) == result
    status = call("sop-posts", **target)[1]
    assert status["version"] == result[1]["revision"] and status["active"]
    assert not set(status).intersection({"salt", "verifier", "password"})
    return status["token"]


def test_no_route_opens_by_default_or_under_a_regular_user(posted, monkeypatch):
    call, enable, view = posted
    publish(call)
    with pytest.raises(Forbidden):
        call("sop-post", OPERATOR.sid, **(TARGET | BASE))
    with pytest.raises(Rejected):
        view("A" * 32, sid=ADMIN.sid)
    assert view("A" * 32) == NO_ACCESS
    monkeypatch.delenv("PCMRP_POSTED_ORIGIN")
    assert call("sop-post", **(BASE | TARGET)) == (409, {"error": "sop_post_disabled"})
    assert not call("sop-posts", **TARGET)[1].get("origin")


def test_latest_release_only_and_replacement_cut_off_old_addresses(posted):
    call, enable, view = posted
    publish(call)
    token = activate(call)
    info = call("sop-posts", **TARGET)[1]
    assert info["origin"] == ORIGIN and info["revision"] == "1"
    for key in ("steps", "pdf"):
        assert info["links"][key]["url"] == ORIGIN + "/posted/#" + key + "=" + token
        assert len(info["links"][key]["grid"]) >= 21
    first = view(token)
    assert first[0] == 200 and first[1]["revision"] == "1" and first[1]["steps"]
    assert all(
        word not in str(first[1])
        for word in ("actor_sid", "context", "instance_id", "document_source", "revision_note", "author_name")
    )
    assert view(token, "steps", revision="2") == NO_ACCESS
    assert view(token, "media", revision="1", sha256="a" * 64) == NO_ACCESS
    status, download = view(token, "pdf")
    assert status == 200
    original = PdfReader(io.BytesIO(base64.b64decode(download["data"], validate=True)))
    assert "INS-10" in original.pages[0].extract_text()
    confidential = procedure(title="New title for review")
    assert save(call, confidential.model_dump(mode="json"), "1")[0] == 200
    assert view(token)[1] == first[1]
    assert (
        call(
            "review-procedure",
            procedure_id="INS-10",
            revision="2",
            decision="approve",
            reviewed_languages=["en", "es"],
            note="Checked at the bench",
        )[0]
        == 200
    )
    assert view(token)[1]["revision"] == "2"
    assert view(token, revision="1") == NO_ACCESS
    pdf = view(token, "pdf")[1]
    assert pdf["data"] != download["data"] and pdf["revision"] == "2"
    assert call("sop-post", **(BASE | TARGET | {"expected_version": "1"})) == STALE
    replacement = activate(call, expected_version="1", revision="2")
    assert replacement != token and view(token) == NO_ACCESS
    assert call("sop-post", action="revoke", confirmed=True, expected_version="2", **TARGET)[0] == 200
    assert view(replacement) == NO_ACCESS
    assert not call("sop-posts", **TARGET)[1]["active"]


def test_password_validates_for_both_links_and_session_is_scoped_and_revocable(posted, policies):  # noqa: F811
    call, enable, view = posted
    publish(call)
    password = secrets.token_urlsafe(22)
    key = str(uuid4())
    change = BASE | TARGET | {"password": password}
    receipt = call("sop-post", command=key, **change)
    assert receipt[0] == 200
    assert call("sop-post", command=key, **change) == receipt
    assert call("sop-post", command=key, **(change | {"password": password + "x"}))[1]["error"] == "changed_command"
    info = call("sop-posts", **TARGET)[1]
    token = info["token"]
    assert info["protected"] and password not in str(info)
    for mode in ("steps", "pdf"):
        assert view(token, mode)[1]["status"] == "password"
        assert view(token, mode, password=password + "x")[1]["status"] == "password"
    ok = view(token, password=password)[1]
    assert ok["steps"] and ok["session"]
    assert view(token, "pdf", session=ok["session"])[1]["status"] == "pdf"
    assert view(token, "pdf", session=secrets.token_urlsafe(32))[1]["status"] == "password"
    assert password not in str(policies[3].execute("SELECT * FROM companion_service.sop_posts").fetchall())
    assert ok["session"] not in str(policies[3].execute("SELECT * FROM companion_service.sop_post_visitors").fetchall())
    policies[3].execute("UPDATE companion_service.sop_post_visitors SET expires_at=now()-interval '1 second'")
    assert view(token, "steps", session=ok["session"])[1]["status"] == "password"
    second = view(token, password=password)[1]["session"]
    assert call("sop-post", action="revoke", expected_version="1", confirmed=True, **TARGET)[0] == 200
    assert view(token, session=second) == NO_ACCESS


def test_visitor_links_stop_when_a_new_approval_requires_a_child_guide(posted):
    from pilot_tests.test_sop_rules import picture, visual_content
    from pilot_tests.test_sop_service import review, stage

    call, _, view = posted
    folder = "Bay 4"
    publish(call, folder=folder)
    token = activate(call)
    listing = activate(call, {"folder": folder}, revision=None)
    assert view(token)[1]["revision"] == "1"
    assert view(token, "pdf")[0] == 200
    assert [item["token"] for item in view(listing, "folder")[1]["items"]] == [token]

    child = {"procedure_id": "PRIVATE-SETUP", "revision": "1"}
    child_text = procedure(procedure_id=child["procedure_id"], translations=[])
    assert save(call, child_text.model_dump(mode="json"))[0] == 200
    assert review(call, **child)[1]["outcome"] == "approved"
    photo, raw = picture()
    stage(call, photo, raw)
    steps = [visual_content(media=[]), visual_content(media=[photo], link=child)]
    parent = procedure(folder=folder, steps=steps, translations=[]).model_dump(mode="json")
    assert save(call, parent, "1")[0] == 200
    assert view(token)[1]["revision"] == "1"  # A draft does not change an active guide.
    assert review(call, revision="2")[1]["outcome"] == "approved"

    # Staff may follow the link. A visitor must never receive the parent
    # with a silently missing operation, even via an older printed address.
    staff = call("procedure", OTHER, **TARGET)[1]
    assert staff["content"]["steps"][1]["link"] == child
    for mode in ("status", "steps", "pdf", "media"):
        options = {"revision": "2", "sha256": photo["sha256"]} if mode == "media" else {}
        assert view(token, mode, **options) == NO_ACCESS, mode
    assert view(listing, "folder")[1]["items"] == []
    status = call("sop-posts", **TARGET)[1]
    assert not status["available"] and not status["active"] and not status["links"]
    assert "linked steps" in status["reason"] and child["procedure_id"] not in str(status)
    assert call("sop-post", **(BASE | TARGET | {"revision": "2", "expected_version": "1"})) == (
        409,
        {"error": "sop_post_disabled"},
    )
    assert call("sop-post", action="revoke", confirmed=True, expected_version="1", **TARGET)[0] == 200
    publish(call, "2", folder=folder)
    assert view(token) == NO_ACCESS
    assert view(activate(call, expected_version="2", revision="3"))[1]["revision"] == "3"


def test_folder_never_adds_private_or_moved_content_and_reader_rules_win(posted):
    call, enable, view = posted
    publish(call, folder="Bay 4 / Checks", tags=["Metrology"])
    folder = {"folder": "Bay 4"}
    token = activate(call)
    listing = activate(call, folder, revision=None)
    assert view(listing, "folder")[1]["items"][0]["token"] == token
    assert view(listing, "steps") == NO_ACCESS
    assert view(token, "folder") == NO_ACCESS
    publish(call, "1", folder="Bay 6", tags=["Metrology"])
    assert view(listing, "folder")[1]["items"] == []
    assert view(token)[1]["revision"] == "2"
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert view(token) == NO_ACCESS
    assert call("sop-post", **(TARGET | BASE | {"revision": "2", "expected_version": "1"}))[0] == 409


def test_hold_expiry_and_disabling_procedures_end_both_views(posted, policies):  # noqa: F811
    call, enable, view = posted
    publish(call)
    token = activate(call)
    enable("procedures", off=True)
    assert view(token) == NO_ACCESS
    enable("procedures")
    assert view(token)[0] == 200
    policies[3].execute("UPDATE companion_service.sop_posts SET expires_at=now()-interval '1 day'")
    assert view(token) == NO_ACCESS
    assert view(token, "pdf") == NO_ACCESS


def test_illustrations_and_translations_are_bound_to_one_approval_and_print_rule(posted):
    from pilot_tests.test_sop_rules import picture, visual_content
    from pilot_tests.test_sop_service import stage

    call, _, view = posted
    photo, raw = picture()
    bad, other = picture("orange", role="bad", alt="Overhang")
    stage(call, photo, raw)
    stage(call, bad, other)
    words = [
        {
            "language": "es",
            "title": "Ajustar el equipo",
            "steps": [
                {
                    "title": "Verificar",
                    "instruction": "Lea el borde.",
                    "expected": "Coincide con el plano.",
                    "captions": ["Correcta", "Incorrecta"],
                    "fields": [{"label": "Marca", "text": "Azul"}, {"label": "Por qué", "text": "Evitar errores."}],
                }
            ],
        }
    ]
    publish(call, steps=[visual_content()], translations=words, paper={"watermark": "Bench release"})
    token = activate(call)
    spanish = view(token, language="es")[1]
    assert spanish["title"] == "Ajustar el equipo" and spanish["steps"][0]["media"][1]["alt"] == "Incorrecta"
    assert "Overhang" not in str(spanish)
    assert view(token, language="fr") == NO_ACCESS
    status, image = view(token, "media", revision="1", sha256=photo["sha256"])
    assert status == 200 and base64.b64decode(image["data"]) == raw and image["mime"] == photo["mime"]
    pdf = view(token, "pdf", language="es")[1]
    reader = PdfReader(io.BytesIO(base64.b64decode(pdf["data"], validate=True)))
    pages = "\n".join(page.extract_text() for page in reader.pages)
    assert all(text in pages for text in ("Por qué", "Bench release", "Azul", "Incorrecta", "Ajustar el equipo"))
    assert sum(len(page.images) for page in reader.pages) >= 2
    assert call("sop-set-access", **proposal(call, dict(reader_print=False, groups=[])))[0] == 200
    assert view(token, "pdf") == NO_ACCESS
    assert not view(token)[1]["printable"]
    assert set(call("sop-posts", **TARGET)[1]["links"]) == {"steps"}
    publish(call, "1")
    assert view(token, "media", revision="2", sha256=photo["sha256"]) == NO_ACCESS
    assert view(token, "media", revision="1", sha256=photo["sha256"]) == NO_ACCESS


def test_during_render_a_replaced_or_revoked_release_cannot_leave_the_service(posted, monkeypatch):
    from book_builder.service import sop_post_pdf

    call, _, view = posted
    publish(call)
    token = activate(call)
    old = sop_post_pdf.render

    def intercept(*args):
        raw = old(*args)
        publish(call, "1", title="Replacement while rendering")
        return raw

    monkeypatch.setattr(sop_post_pdf, "render", intercept)
    assert view(token, "pdf") == NO_ACCESS
    assert view(token)[1]["revision"] == "2"


def test_repeated_failures_and_recovery_are_limited_to_a_single_link(posted, monkeypatch):
    from book_builder.service import sop_post_reader

    call, _, view = posted
    publish(call)
    password = secrets.token_urlsafe(25)
    key = activate(call, password=password)
    now = sop_post_reader.monotonic()
    monkeypatch.setattr(sop_post_reader, "monotonic", lambda: now)
    for _ in range(5):
        assert view(key, password=password + "wrong")[1]["status"] == "password"
    assert view(key, password=password)[1]["status"] == "busy"
    now += 61
    assert view(key, password=password)[1]["status"] == "steps"
    assert view(key, "status")[1]["status"] == "password"
    assert view(key, "status", password=password)[1]["status"] == "status"
    assert view(key, "folder", password=password) == NO_ACCESS
