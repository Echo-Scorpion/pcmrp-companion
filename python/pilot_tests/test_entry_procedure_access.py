"""A synthetic mailbox, two managed sites and signed employee sessions in a detached service."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_account_entry import ACK, PERSON, WORK, desk  # noqa: F401
from pilot_tests.test_employee_accounts import PERSONAL, session
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_optional_systems import configure as configure_system
from pilot_tests.test_private_mail import mailbox  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import MANAGER, MANAGER_NAME, users  # noqa: F401
from pilot_tests.test_sop_sites import configure, release
from pilot_tests.test_source_publication import store  # noqa: F401

MILL = {"name": "Mill", "tags": ["Fixture", "Bench", "Night"]}
PACK = {"name": "Packaging", "tags": ["Day"]}
GROUPS = [
    dict(name="Gauge work", site="Mill", tags=["Fixture"], members=[]),
    dict(name="After hours", site="Mill", tags=["Night"], members=[]),
]


def select(inbox, sid=ADMIN.sid, site="Mill", tag="Fixture"):
    choice = next(v for v in inbox.read(sid)["procedure_options"] if v["site"] == site)
    return dict(site=site, tags=[tag], reviewed=choice["reviewed"])


def open_catalog(inbox, directory):
    login = inbox.login(PERSONAL)
    who = session(login)
    context = login[1]["context"]

    def read(route="procedures", **fields):
        return directory[0]("/lean/" + route, who, body=dict(expected_context=context, **fields))

    return context["actor_sid"], read


def populate(call):
    release(call, "FIXTURE", "Mill / Cell", tags=["Fixture"])
    release(call, "MIXED", "Mill / Bench", tags=["Fixture", "Bench"])
    release(call, "NIGHT", "Mill", tags=["Fixture", "Night"])
    release(call, "OTHER", "Mill", tags=["Bench"])
    release(call, "OPEN", "Mill")
    release(call, "PACK", "Packaging", tags=["Fixture"])


def test_admin_invites_limited_pilot_reader_replays_confirmation_and_corrects_their_scope(desk, lean, users):  # noqa: F811
    call, enable = lean
    enable("procedures")
    populate(call)
    configure(call, MILL, PACK, groups=GROUPS)
    assert desk.read()["procedure_options"][0]["pilot"] is True
    scope = select(desk)
    key = str(uuid4())

    def invite(grant):
        return desk.decide("invite", key=key, email=WORK, procedure_access=grant, **PERSON)

    result = invite(scope)
    assert result[1]["status"] == "invited"
    assert invite(scope) == result
    assert invite(select(desk, tag="Bench"))[1]["status"] == "changed_command"
    assert "reader_tags" not in call("sop-access")[1]["policy"]["sites"][0]
    proof = desk.code()
    with pytest.raises(Rejected):
        desk.prove("activate", proof, new_password=PERSONAL, procedure_access=scope)
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "ready"
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "invalid"
    sid, read = open_catalog(desk, users)
    result = read(directory=True, show="approved")[1]
    assert result["sites"] == ["Mill"]
    assert {i["procedure_id"] for i in result["items"]} == {"FIXTURE", "MIXED"}
    for target in ("NIGHT", "OTHER", "OPEN", "PACK"):
        assert read("procedure", procedure_id=target) == (409, {"error": "lean_missing"})
    with pytest.raises(Forbidden):
        read("sop-access")
    policy = call("sop-access")[1]["policy"]
    site = policy["sites"][0]
    assert site["reader_tags"] == [{"sid": sid, "tags": ["Fixture"]}]
    assert sid in site["members"] and sid not in site["supervisors"]
    assert policy["groups"][0]["members"] == [sid] and not policy["groups"][1]["members"]
    old = {k: v for k, v in site.items() if k != "reader_tags"}
    assert call("sop-access", proposed=policy | {"sites": [old, PACK]}) == (409, {"error": "sop_site"})
    change = site | {"reader_tags": [{"sid": sid, "tags": ["Bench"]}]}
    configure(call, change, PACK, groups=policy["groups"])
    assert {i["procedure_id"] for i in read(show="approved")[1]["items"]} == {"OTHER", "MIXED"}
    assert read("procedure", procedure_id="FIXTURE") == (409, {"error": "lean_missing"})


def managed(procedures, directory):
    call, enable = procedures
    save = directory[1]
    assert save(MANAGER_NAME, manage_users=True)[0] == 200
    enable("procedures", supervisors=[MANAGER])
    populate(call)
    local = MILL | {"supervisors": [MANAGER], "managers": [MANAGER]}
    configure(call, local, PACK, groups=GROUPS)
    return call, local


def all_readers(directory, client, supervisors=(MANAGER,)):
    send = directory[0]
    revision = send("/users/systems")[1]["revision"]
    assert (
        configure_system(
            send,
            client,
            system="procedures",
            mode="everyone",
            members=[],
            supervisors=list(supervisors),
            expected_revision=revision,
        )[0]
        == 200
    )


def test_only_a_current_manager_of_that_site_can_scope_an_approved_request(desk, lean, users, operations):  # noqa: F811
    managed(lean, users)
    assert not desk.read(MANAGER).get("procedure_options")  # May not change a pilot roster.
    all_readers(users, operations)
    assert desk.decide("domains", domains=["example.invalid"])[1]["status"] == "configured"
    assert desk.begin("join", display_name="Practice") == ACK
    assert desk.prove("join", desk.code())[1]["status"] == "waiting"
    data = desk.read(MANAGER)
    assert [v["site"] for v in data["procedure_options"]] == ["Mill"]
    request_id = data["requests"][0]["request_id"]

    def approve(grant):
        return desk.decide(
            "approve", sid=MANAGER, revision="2", request_id=request_id, procedure_access=grant, **PERSON
        )

    grant = select(desk, MANAGER)
    for bad in (select(desk, site="Packaging", tag="Day"), grant | {"tags": ["Day"]}, select(desk)):
        assert approve(bad)[1]["status"] == "stale_policy"
    assert approve(grant)[1]["status"] == "invited"
    assert desk.prove("activate", desk.code(), new_password=PERSONAL)[1]["status"] == "ready"
    _, read = open_catalog(desk, users)
    assert {i["procedure_id"] for i in read(show="approved")[1]["items"]} == {"FIXTURE", "MIXED"}


def test_revocation_before_account_creation(desk, lean, users, operations):  # noqa: F811
    call, local = managed(lean, users)
    all_readers(users, operations)

    def invite():
        access = select(desk, MANAGER)
        assert (
            desk.decide("invite", sid=MANAGER, email=WORK, procedure_access=access, **PERSON)[1]["status"] == "invited"
        )
        return desk.code()

    proof = invite()
    request = desk.read()["invitations"][0]["request_id"]
    assert desk.decide("withdraw", request_id=request)[1]["status"] == "withdrawn"
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "invalid"
    proof = invite()
    configure(call, local | {"managers": []}, PACK, groups=GROUPS)
    assert not desk.read(MANAGER).get("procedure_options")
    assert desk.prove("activate", proof, new_password=PERSONAL)[1]["status"] == "invalid"
    assert desk.login(PERSONAL)[0] == 401
    assert "reader_tags" not in call("sop-access")[1]["policy"]["sites"][0]


def test_unrelated_activations_keep_the_reviewed_scope_and_a_replaced_tag_is_refused(desk, lean, users):  # noqa: F811
    call, enable = lean
    enable("procedures")
    configure(call, MILL, PACK)
    choice = select(desk)
    other = "next@example.invalid"
    assert desk.decide("invite", email=WORK, procedure_access=choice, **PERSON)[1]["status"] == "invited"
    first = desk.code()
    assert (
        desk.decide("invite", email=other, procedure_access=choice, **(PERSON | {"username": "fellow"}))[1]["status"]
        == "invited"
    )
    second = desk.code(other)
    assert desk.prove("activate", first, new_password=PERSONAL)[1]["status"] == "ready"
    assert desk.prove("activate", second, email=other, new_password=PERSONAL)[1]["status"] == "ready"
    current = call("sop-access")[1]["policy"]["sites"][0]
    assert len(current["reader_tags"]) == 2
    configure(call, current | {"tags": ["Fixture", "Weekend"]}, PACK)
    assert (
        desk.decide(
            "invite", email="third@example.invalid", procedure_access=choice, **(PERSON | {"username": "third"})
        )[1]["status"]
        == "stale_policy"
    )
