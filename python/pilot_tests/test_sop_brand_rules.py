"""Company marks are revision defaults. This fixture never reads company data."""

import base64
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from PIL import Image
from pydantic import ValidationError

from book_builder.service import sop_brand
from book_builder.service.lean_values import LeanConflict, stored
from book_builder.service.store import Forbidden
from pilot_tests.test_sop_cover import approved, editable_copy

CONTEXT = {"instance_id": "48bcde33-59d9-4829-8d7a-34d95d3801c6", "actor_sid": "S-1-5-21-1-2-3-9"}
CHANGE = dict(expected_context=CONTEXT, expected_revision="0", note="Practice", brand={"name": "Sample"})


def test_only_administrators_may_set_a_default_and_the_choice_is_explicit():
    query = stored(sop_brand.SopBrandQuery, {"expected_context": CONTEXT})
    sop_brand.authorize("Employee", query)
    for choice in (None, {}, {"name": "Sample"}):
        body = stored(sop_brand.SopBrandChange, CHANGE | {"brand": choice})
        sop_brand.authorize("Administrator", body)
        with pytest.raises(Forbidden):
            sop_brand.authorize("Employee", body)
    for change in [
        {"brand": {"name": "x" * 49}},
        {"brand": {"logo": {"mime": "image/png", "data": "AAAA", "alt": "Company"}}},
        {"brand": {"url": "https://example.invalid/logo"}},
        {"note": " "},
        {"expected_revision": "01"},
        {"actor_sid": "untrusted"},
    ]:
        with pytest.raises(ValidationError):
            stored(sop_brand.SopBrandChange, CHANGE | change)
    with pytest.raises(ValidationError):
        stored(sop_brand.SopBrandChange, {k: v for k, v in CHANGE.items() if k != "brand"})


def test_older_installations_preserve_the_installed_mark_without_claiming_a_write(monkeypatch):
    monkeypatch.setattr(sop_brand, "has_sop_brand", lambda _: False)
    db = Mock()
    assert sop_brand.report(db, None, None, None) == {"available": False, "revision": "0", "brand": None}
    with pytest.raises(LeanConflict):
        sop_brand.configure(db, None, stored(sop_brand.SopBrandChange, CHANGE))
    db.execute.assert_not_called()


def test_stale_writes_are_rejected_and_the_log_preserves_removal_as_distinct_from_reset(monkeypatch):
    monkeypatch.setattr(sop_brand, "has_sop_brand", lambda _: True)
    actor = SimpleNamespace(sid=CONTEXT["actor_sid"])
    db = Mock()
    db.execute.return_value.fetchone.return_value = {"revision": "1", "brand": {}}
    assert sop_brand.report(db, actor, None, None)["brand"] == {}
    with pytest.raises(LeanConflict, match="stale_lean"):
        sop_brand.configure(db, actor, stored(sop_brand.SopBrandChange, CHANGE))
    assert all("INSERT" not in call.args[0] for call in db.execute.call_args_list)
    command = stored(sop_brand.SopBrandChange, CHANGE | {"expected_revision": "1", "brand": None})
    assert sop_brand.configure(db, actor, command) == ("sop_configured", 2, "Brand")
    assert db.execute.call_args.args[1] == (2, None, "Practice", actor.sid)


def test_word_header_uses_only_the_approved_brand_even_with_a_print_override():
    info = approved()
    output = BytesIO()
    Image.new("RGB", (50, 18), color="green").save(output, format="PNG")
    logo = {"alt": "Practice badge", "data": base64.b64encode(output.getvalue()).decode(), "mime": "image/png"}
    mark = {"name": "Practice Works", "logo": logo}
    override = {"orientation": "landscape", "brand": {"name": "Unapproved"}}
    paper = info["content"].paper
    for choice in (mark, {}, None):
        reviewed = stored(sop_brand.SopBrand, choice) if choice is not None else None
        info["content"] = info["content"].model_copy(update={"paper": paper.model_copy(update={"brand": reviewed})})
        doc = editable_copy(info, paper=override)
        header = doc.sections[0].header.paragraphs[0]
        assert "Unapproved" not in header.text and "INS-10" in header.text and "Hold" in header.text
        assert ("Practice Works" in header.text) == bool(choice)
        assert ("UTEM" in header.text) == (choice is None)
        assert ("Practice badge" in header._p.xml) == bool(choice)
