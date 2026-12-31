"""Shared choices must be visible, replayable and enforced on every signed save, including imports."""

# ruff: noqa: F811
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_service import TEMPLATE, crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import CARD, lean  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def configure(users, operations, *, key=None, sid=ADMIN.sid, **fields):
    body = (
        dict(
            expected_context=context(operations, sid=sid),
            expected_revision="0",
            catalog="tags",
            choices=["Weld", "Café"],
            allow_new=False,
        )
        | fields
    )
    return users[0]("/users/configure-catalog", sid, command_id=key or str(uuid4()), body=body)


def test_company_tags_are_admin_controlled_and_do_not_replace_private_grants(users, operations):
    send = users[0]

    def tags():
        return send("/users/access", OPERATOR.sid, body={"include_systems": True})[1]["company_catalog"]["tags"]

    assert tags() == dict(choices=[], allow_new=True, revision="0")
    assert "company_catalog" not in send("/users/access", OPERATOR.sid)[1]
    with pytest.raises(Forbidden):
        configure(users, operations, sid=OPERATOR.sid)
    with pytest.raises(ContextChanged):
        configure(users, operations, expected_context=context(operations, sid=OPERATOR.sid))
    for choices in [
        ["WELD", "Weld"],
        ["Café", "Cafe\u0301"],
        ["   "],
        ["a,b"],
        ["a/b"],
        ["a|b"],
        ["A" * 29],
        [r"Area\Bin"],
        ["www.example.invalid"],
        ["password=example"],
    ]:
        with pytest.raises(Rejected):
            configure(users, operations, choices=choices)
    key = str(uuid4())
    result = configure(users, operations, key=key)
    assert result[0] == 200 and configure(users, operations, key=key) == result
    assert configure(users, operations, key=key, allow_new=True) == (409, {"error": "changed_command"})
    assert configure(users, operations) == (409, {"error": "stale_catalog"})
    assert tags() == dict(choices=["Weld", "Café"], allow_new=False, revision="1")
    assert configure(users, operations, expected_revision="1", allow_new=True)[0] == 200
    assert configure(users, operations, key=key) == result
    assert tags()["allow_new"] is True and tags()["revision"] == "2"


def test_strict_tags_apply_to_cards_procedures_and_forms_and_grandfather_only_this_record(
    lean, crew, users, operations
):
    call, enable = lean
    request, switch, _ = crew
    enable("kanban")
    enable("procedures")
    switch("forms")

    def card(name, tag, version="0"):
        return dict(expected_version=version, card=CARD | dict(card_id=name, design=dict(tags=[tag])))

    assert call("save-cards", rows=[card("A", "Vintage")])[0] == 200
    assert request("/forms/approve", **TEMPLATE, organization={"tags": ["Archive"]})[0] == 200
    assert configure(users, operations)[0] == 200
    refused = (409, {"error": "unlisted_tag"})
    assert call("save-cards", rows=[card("B", "Weld"), card("C", "Vintage")]) == refused
    assert call("save-cards", rows=[card("B", "Cafe\u0301"), card("A", "Vintage", "1")])[0] == 200
    assert call("save-cards", rows=[card("A", "Unlisted", "2")]) == refused
    next_form = TEMPLATE | dict(expected_revision="1", label="B")
    assert request("/forms/approve", **next_form, organization={"tags": ["Vintage"]}) == refused
    assert request("/forms/approve", **next_form, organization={"tags": ["Archive", "Weld"]})[0] == 200
    content = procedure(signoffs=2, operation="Inspect").model_dump(mode="json")

    def save(tag):
        return call("save-procedure", expected_revision="0", expected_status=None, content=content | dict(tags=[tag]))

    assert save("Archive") == refused
    assert save("Weld")[0] == 200
    assert configure(users, operations, allow_new=True, expected_revision="1")[0] == 200
    assert call("save-cards", rows=[card("C", "Vintage")])[0] == 200


def test_shared_choices_never_expose_restricted_labels_or_replace_read_checks(lean, users, operations, monkeypatch):
    from pilot_tests.test_kanban_phone import NEW, ORIGIN
    from pilot_tests.test_shared_tag_service import apply, card, rules

    call, enable = lean
    enable("procedures")
    enable("kanban", members=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    apply(call, rules(OTHER))
    assert configure(users, operations)[0] == 200
    access = users[0]("/users/access", OPERATOR.sid, body={"include_systems": True})[1]
    tags = access["company_catalog"]["tags"]
    assert tags["choices"] == ["Weld", "Café"] and "Metrology" not in str(tags)
    assert call("kanban-phone", **NEW)[1]["tag_settings"] == tags
    assert call("sop-reviewers")[1]["tag_settings"] == tags
    assert call("save-cards", rows=[card("K", "Metrology", "Weld")])[0] == 200
    assert not call("cards", OPERATOR.sid, card_ids=["K"])[1]["items"]
    assert call("cards", OTHER, card_ids=["K"])[1]["items"]


def test_imported_employee_tags_obey_the_same_list(lean, users, operations):
    call, enable = lean
    enable("skills")
    assert configure(users, operations)[0] == 200

    def employee(code, tag):
        return dict(
            employee_id=code,
            employee="Jordan Example",
            station="Bay 4",
            shift="Day",
            expected_version="0",
            details={"tags": [tag]},
        )

    assert call("skills-people", people=[employee("A", "Weld"), employee("B", "New")]) == (
        409,
        {"error": "unlisted_tag"},
    )
    assert call("skills-people", people=[employee("A", "Weld"), employee("B", "Café")])[0] == 200


def test_catalog_command_is_classified_as_a_write_by_the_bridge_and_gateway():
    from pathlib import Path

    from book_builder.service.admission import READ_ROUTES, WRITE_ROUTES

    root = Path(__file__).resolve().parents[2]
    gateway = (root / "scripts/service/gateway/ServiceRequest.cs").read_text()
    companion = (root / "crates/pilot-client/src/lib.rs").read_text()
    name = "/users/configure-catalog"
    assert name in WRITE_ROUTES and name not in READ_ROUTES
    assert name in gateway.split("Writes =")[1].split("internal ServiceRequest")[0]
    assert name in companion.split("let write = match surface")[1].split("};")[0]


def test_site_choices_remain_scoped_to_the_current_procedure_folder(lean, users, operations):
    from pilot_tests.test_sop_service import save
    from pilot_tests.test_sop_sites import NORTH, SOUTH, draft
    from pilot_tests.test_sop_sites import configure as configure_sites

    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    configure_sites(call, NORTH, SOUTH)
    assert configure(users, operations)[0] == 200
    assert call("sop-reviewers", OTHER)[1]["restricted_tags"] == ["Fixture"]
    assert save(call, draft("SAMPLE", "North / Bench", tags=["Fixture"]))[0] == 200
    assert save(call, draft("OTHER", "North", tags=["Gage"])) == (409, {"error": "unlisted_tag"})
