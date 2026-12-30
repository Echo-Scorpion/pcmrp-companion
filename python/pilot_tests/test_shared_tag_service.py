"""Signed application paths with synthetic card and instruction histories."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import CARD, lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import ID, proposal
from pilot_tests.test_source_publication import store  # noqa: F401


def card(key, *tags, version="0"):
    return {"expected_version": version, "card": CARD | {"card_id": key, "design": {"tags": list(tags)}}}


def rules(*kanban_members, tags=("Metrology",), members=()):
    return {
        "groups": [
            {
                "name": "Inspection",
                "tags": list(tags),
                "members": list(members),
                "kanban": True,
                "kanban_members": list(kanban_members),
            }
        ]
    }


def apply(call, policy):
    status, result = call("sop-set-access", reviewed_kanban=True, **proposal(call, policy))
    assert status == 200, result
    return result


def test_turning_either_area_off_never_erases_the_other_areas_restrictions(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    enable("kanban", members=[OTHER])
    publish(call, tags=["Metrology"])
    assert call("save-cards", rows=[card("K", "Metrology")])[0] == 200
    current = rules(OTHER)
    apply(call, current)
    enable("kanban", off=True)
    info = call("sop-access")[1]
    assert "kanban_people" not in info and "kanban_tags" not in info
    assert call("procedure", OPERATOR.sid, **ID)[0] == 409
    assert call("sop-access", proposed={"groups": []}) == (409, {"error": "sop_access_changed"})
    assert call("sop-set-access", **proposal(call, current | {"reader_print": False}))[0] == 200
    enable("kanban", members=[OTHER])
    enable("procedures", off=True)
    assert not call("cards", OPERATOR.sid, card_ids=["K"])[1]["items"]
    assert call("cards", OTHER, card_ids=["K"])[1]["items"]
    with pytest.raises(Forbidden):
        call("sop-access")


def test_new_link_change_revival_qr_and_recovery_recheck_the_original_card_version(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    enable("kanban", supervisors=[OTHER])
    publish(call, tags=["Metrology"])

    def linked(key, version="0", **changes):
        return {"expected_version": version, "card": CARD | {"card_id": key, "procedure_id": "INS-10"} | changes}

    initial = dict(rows=[linked("A")], command=str(uuid4()))
    assert call("save-cards", OTHER, **initial)[0] == 200
    assert call("save-cards", rows=[card("B"), linked("C"), linked("D")])[0] == 200
    introduced = dict(rows=[linked("B", "1")], command=str(uuid4()))
    assert call("save-cards", OTHER, **introduced)[0] == 200
    bulk = dict(
        cards=[{"key": "D", "version": "1"}], patch={"qr_target": "procedure"}, note="SOP code", command=str(uuid4())
    )
    assert call("kanban-bulk", OTHER, **bulk)[0] == 200
    # The newer approved procedure no longer carries the label. The original still does.
    publish(call, previous="1", tags=["Open"])
    apply(call, rules())
    denied = (409, {"error": "lean_not_approved"})
    assert call("save-cards", OTHER, **initial) == denied
    assert call("save-cards", OTHER, **introduced) == denied
    assert call("kanban-bulk", OTHER, **bulk) == denied
    assert call("save-cards", OTHER, rows=[linked("NEW")]) == denied
    assert call("save-cards", OTHER, rows=[linked("C", "1", design={"qr_target": "procedure"})]) == denied
    assert call("kanban-bulk", OTHER, **(bulk | {"command": None, "cards": [{"key": "C", "version": "1"}]})) == denied
    assert call("save-cards", OTHER, rows=[linked("A", "1", bin="Next shelf")])[0] == 200
    assert call("save-cards", OTHER, rows=[linked("A", "2", retired=True)])[0] == 200
    assert call("save-cards", OTHER, rows=[linked("A", "3")]) == denied
    apply(call, rules(members=[OTHER]))
    assert call("save-cards", OTHER, **initial)[0] == 200
    assert call("save-cards", OTHER, rows=[linked("A", "3")])[0] == 200


def test_reviewing_and_retrying_a_proposal_requires_the_reviewer_to_still_read_the_link(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    enable("kanban", supervisors=[OTHER])
    publish(call, tags=["Metrology"])
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200

    def submit(key):
        row = {"expected_version": "0", "card": CARD | {"card_id": key, "procedure_id": "INS-10"}}
        status, receipt = call("save-cards", rows=[row], expected_policy="1", note="Show procedure")
        assert status == 200
        return dict(submission=receipt["revision"], decision="approve", note="Reviewed", command=str(uuid4()))

    first = submit("A")
    assert call("kanban-review", OTHER, **first)[0] == 200
    second = submit("B")
    apply(call, rules())
    for item in (first, second):
        assert call("kanban-review", OTHER, **item) == (409, {"error": "lean_not_approved"})
    assert not call("cards", card_ids=["B"])[1]["items"]
    apply(call, rules(members=[OTHER]))
    assert call("kanban-review", OTHER, **second)[0] == 200


def test_shared_members_apply_before_scans_refill_history_counts_replay_and_filtering(lean, users):  # noqa: F811
    call, enable = lean
    send, _, _ = users
    enable("procedures")
    enable("kanban", members=[OTHER])
    publish(call, tags=["Metrology"])
    assert call("save-cards", rows=[card("BIN-A", "Metrology"), card("PUBLIC", "Tools")])[0] == 200
    pull = dict(card_id="BIN-A", version="1", action="request", expected_event="0", command=str(uuid4()))
    assert call("refill", OPERATOR.sid, **pull)[0] == 200

    def token():
        return send("/users/access", OPERATOR.sid, body={"include_systems": True})[1].get("kanban_visibility")

    def check_clip_pages(*expected):
        # Both bins use CLIP. Scrolling past the last visible bin changes the rows, never the count.
        for offset in (0, 20):
            status, page = call("cards", OPERATOR.sid, part_number="CLIP", offset=offset)
            assert status == 200
            rows = [item["card"]["card_id"] for item in page["items"]]
            assert sorted(rows) == (sorted(expected) if offset == 0 else [])
            assert page["total"] == len(expected) and page["next_offset"] is None
            assert not page["history"]
            if "BIN-A" not in expected:
                assert "Metrology" not in str(page) and "BIN-A" not in str(page)

    assert token() is None
    proposed = rules(OTHER, members=[OPERATOR.sid])
    info = call("sop-access", proposed=proposed)[1]
    assert {p["sid"] for p in info["kanban_people"]} == {OPERATOR.sid, OTHER}
    assert "Metrology" in info["kanban_tags"]
    assert info["preview"]["kanban_cards"] == info["preview"]["kanban_open"] == 1
    assert info["preview"]["kanban_examples"] == ["BIN-A"]
    assert info["preview"]["kanban_changed"]
    assert call("sop-set-access", **proposal(call, proposed)) == (409, {"error": "sop_access_changed"})
    apply(call, proposed)
    assert call("procedure", OPERATOR.sid, **ID)[0] == 200
    with pytest.raises(Forbidden):
        call("procedure", OTHER, **ID)
    restricted = token()
    assert restricted and len(restricted) == 64
    check_clip_pages("PUBLIC")
    for query in (
        {"card_ids": ["BIN-A"]},
        {"search": "Metrology"},
        {"tag": "METROLOGY"},
        {"show": "open"},
        {"signal": "requested"},
        {"tag": "METROLOGY", "offset": 20},
        {"part_number": "NO-SUCH-PART", "offset": 20},
    ):
        status, page = call("cards", OPERATOR.sid, **query)
        assert status == 200
        assert not page["items"] and not page["history"] and not page["total"] and page["next_offset"] is None
        assert "Metrology" not in str(page) and "BIN-A" not in str(page)
    assert "restricted_tags" not in call("cards", OPERATOR.sid)[1]["access"]
    assert call("cards")[1]["access"]["restricted_tags"] == ["Metrology"]
    assert call("sop-reviewers")[1]["restricted_tags"] == ["Metrology"]
    assert call("cards", OTHER, card_ids=["BIN-A"])[1]["history"][0]["refill"]["state"] == "requested"
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **pull)
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, card_id="BIN-A", version="1", action="refill", expected_event="1")
    apply(call, rules(OPERATOR.sid, members=[OPERATOR.sid]))
    assert token() is None
    check_clip_pages("BIN-A", "PUBLIC")
    assert call("refill", OPERATOR.sid, **pull)[1]["revision"] == "1"
    assert not call("cards", OTHER, card_ids=["BIN-A"])[1]["items"]
    assert call("kanban-settings", expected_revision="0", policy={"private_tags": ["METROLOGY"]})[0] == 200
    overlap = call("sop-access", proposed=rules(OPERATOR.sid, members=[OPERATOR.sid]))[1]["preview"]
    assert overlap["kanban_private_tags"] == ["METROLOGY"]
    assert overlap["kanban_supervisor_only"] == 1
    assert not call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1]["items"]
    check_clip_pages("PUBLIC")
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **pull)


def test_recheck_card_publication_pull_and_area_members_before_committing_review(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    enable("kanban", members=[OTHER])
    initial = rules(OTHER)

    def stale(command):
        assert call("sop-set-access", reviewed_kanban=True, **command) == (409, {"error": "sop_access_changed"})

    first = proposal(call, initial)
    assert call("save-cards", rows=[card("A", "Metrology")])[0] == 200
    stale(first)
    second = proposal(call, initial)
    assert call("refill", card_id="A", version="1", expected_event="0", action="request")[0] == 200
    stale(second)
    third = proposal(call, initial)
    enable("kanban")
    assert call("sop-set-access", reviewed_kanban=True, **third) == (409, {"error": "sop_members"})
    assert call("sop-access", proposed=initial) == (409, {"error": "sop_members"})
    enable("kanban", supervisors=[OTHER])
    with pytest.raises(Forbidden):
        call("sop-access", OTHER)
    with pytest.raises(Forbidden):
        call("sop-reviewers", OTHER)
    # Supervisor status in Kanban never includes Procedures, or vice versa.
    apply(call, rules())
    assert call("cards", OTHER, card_ids=["A"])[1]["items"]
    enable("kanban", members=[OTHER])
    enable("procedures", supervisors=[OTHER])
    assert not call("cards", OTHER, card_ids=["A"])[1]["items"]
    with pytest.raises(Forbidden):
        call("sop-access", OTHER)
    remove = {"groups": []}
    preview = call("sop-access", proposed=remove)[1]["preview"]
    assert preview["kanban_changed"] and preview["kanban_removed"] == 1
    assert preview["kanban_removed_examples"] == ["A"]
    assert call("sop-set-access", **proposal(call, remove)) == (409, {"error": "sop_access_changed"})
    apply(call, remove)
    assert call("cards", OTHER, card_ids=["A"])[1]["items"]


def test_canonical_overlap_prior_versions_and_replacement_inside_same_size_scope(lean, users):  # noqa: F811
    call, enable = lean
    send, _, _ = users
    enable("procedures")
    enable("kanban")
    assert call("save-cards", rows=[card("A", "Cafe\u0301", "Left"), card("B", "Right")])[0] == 200
    assert call("cards", tag="CAFÉ")[1]["total"] == 1
    assert call("save-cards", rows=[card("A", "Other", version="1")])[0] == 200
    combined = rules(OPERATOR.sid, tags=("Left",))
    combined["groups"].append(dict(name="Café group", tags=["CAFÉ"], kanban=True))
    apply(call, combined)

    def snapshot():
        access = send("/users/access", OPERATOR.sid, body={"include_systems": True})[1]
        page = call("cards", OPERATOR.sid, summary_only=True)[1]
        assert page["total"] == 1
        return access["kanban_visibility"], page["items"][0]["card"]["card_id"]

    previous, key = snapshot()
    assert key == "B"
    apply(call, rules(tags=("Right",)))
    updated, key = snapshot()
    assert key == "A" and updated != previous
    # Removing a tag on an edited version cannot make a restricted older edition or receipt visible.
    assert call("save-cards", rows=[card("B", "Other", version="1")])[0] == 200
    assert not call("cards", OPERATOR.sid, card_ids=["B"])[1]["items"]
