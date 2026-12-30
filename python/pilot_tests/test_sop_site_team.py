"""Signed site changes against the detached synthetic service cluster."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import MANAGER, MANAGER_NAME, OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import ID
from pilot_tests.test_sop_rules import visual_content
from pilot_tests.test_sop_sites import DENIED, configure, release
from pilot_tests.test_source_publication import store  # noqa: F401

READ = "sop-site-team"
WRITE = "sop-set-site-team"
CHANGED = (409, {"error": "sop_access_changed"})
INVALID = (409, {"error": "sop_site"})
NORTH = dict(name="North", supervisors=[OTHER], managers=[OTHER], eligible_readers=[OPERATOR.sid], tags=["Original"])
SOUTH = dict(name="South", supervisors=[OTHER], managers=[OTHER], tags=["Local"])
EAST = dict(name="East", tags=["Confidential"])
JOIN = dict(members=[OPERATOR.sid], tags=["Updated"])
LEAVE = dict(members=[], tags=["Updated"])


def prepare(call, proposed=JOIN, site="North"):
    status, info = call(READ, OTHER, site=site, proposed=proposed)
    assert status == 200, info
    return info, dict(
        site=site,
        expected_revision=info["revision"],
        proposed=proposed,
        reviewed=info["preview"]["digest"],
        confirmed=True,
        reason="Review the local reader roster and the labels used here.",
    )


def test_local_manager_maintains_only_selected_sites_and_nominated_readers(lean, users):  # noqa: F811
    call, enable = lean
    assert users[1](MANAGER_NAME)[0] == 200
    enable("procedures", members=[MANAGER], supervisors=[OTHER])
    publish(call, folder="North / Bay 2")
    release(call, "EAST-1", "East")
    configure(call, {**NORTH, "members": [MANAGER]}, SOUTH, EAST, reader_print=False)
    assert call("procedures", OTHER)[1]["managed_sites"] == ["North", "South"]
    assert "managed_sites" not in call("procedures", OPERATOR.sid)[1]
    assert call("procedure", OPERATOR.sid, **ID) == DENIED
    with pytest.raises(Forbidden):
        call(READ, OPERATOR.sid, site="North")
    with pytest.raises(Forbidden):
        call("sop-access", OTHER)
    assert call(READ, OTHER, site="East") == call(READ, OTHER, site="Unknown") == DENIED
    assert call(READ, OTHER, site="South")[1]["current"] == dict(members=[], tags=["Local"])
    info, change = prepare(call)
    assert [p["sid"] for p in info["candidates"]] == [OPERATOR.sid]
    assert info["fixed_readers"] == 1
    assert info["current"] == dict(members=[], tags=["Original"])
    assert info["preview"]["added"] == info["preview"]["instructions"] == 1
    assert info["preview"]["removed"] == info["preview"]["outstanding"] == 0
    assert all(word not in str(info) for word in ("East", "Confidential", "South", MANAGER, ADMIN.sid))
    key = str(uuid4())
    saved = call(WRITE, OTHER, command=key, **change)
    assert saved[0] == 200 and saved[1]["reference"] == "Site team"
    assert call(WRITE, OTHER, command=key, **change) == saved
    assert call(WRITE, OTHER, **change) == CHANGED
    assert call("procedure", OPERATOR.sid, **ID)[0] == 200
    assert call("procedure", OPERATOR.sid, procedure_id="EAST-1") == DENIED
    central = call("sop-access")[1]
    north, south, east = central["policy"]["sites"]
    assert central["reason"] == change["reason"]
    assert central["policy"]["reader_print"] is False
    assert north["members"] == [MANAGER, OPERATOR.sid] and north["tags"] == ["Updated"]
    assert south["members"] == [] and south["tags"] == ["Local"] and east["tags"] == ["Confidential"]
    assert "Updated" in call("sop-reviewers", OTHER)[1]["restricted_tags"]
    configure(call, {**north, "managers": []}, south, east, reader_print=False)
    assert call(READ, OTHER, site="North") == DENIED
    assert call(WRITE, OTHER, command=key, **change) == DENIED
    assert call("procedures", OTHER)[1]["managed_sites"] == ["South"]


def test_site_commands_cannot_select_a_role_grant_global_tags_or_bypass_a_tag_gate(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North", tags=["Original"])
    group = dict(name="Read-controlled", site="North", tags=["Original"], members=[])
    configure(call, NORTH, EAST, groups=[group])
    for sid in (OTHER, ADMIN.sid, MANAGER):
        proposal = dict(members=[sid], tags=[])
        assert call(READ, OTHER, site="North", proposed=proposal) == INVALID
    for invalid in (dict(groups=[]), dict(supervisors=[OTHER]), dict(managers=[]), dict(eligible_readers=[])):
        with pytest.raises(Rejected):
            call(READ, OTHER, site="North", proposed={**JOIN, **invalid})
    with pytest.raises(Rejected):
        call(READ, OTHER, site="North", proposed=dict(members=[], tags=["West", "WEST"]))
    info, change = prepare(call)
    assert info["preview"]["instructions"] == 0
    assert call(WRITE, OTHER, **{**change, "site": "East"}) == DENIED
    assert call(WRITE, OTHER, **{**change, "reviewed": "b" * 64}) == CHANGED
    assert call(WRITE, OTHER, **{**change, "proposed": {**JOIN, "tags": ["Swapped"]}}) == CHANGED
    assert call(WRITE, OTHER, **change)[0] == 200
    assert call("procedure", OPERATOR.sid, **ID) == DENIED
    assert call("sop-access")[1]["policy"]["groups"][0]["tags"] == ["Original"]
    assert "Original" in call("sop-reviewers", OTHER)[1]["restricted_tags"]
    configure(call, {**NORTH, "members": [OPERATOR.sid]}, EAST, groups=[{**group, "members": [OPERATOR.sid]}])
    assert call(READ, OTHER, site="North")[1]["protected"] == [OPERATOR.sid]
    assert call(READ, OTHER, site="North", proposed=LEAVE) == INVALID


def test_a_new_assignment_invalidates_preview_and_restoring_a_reader_requires_a_current_grant(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North")
    configure(call, {**NORTH, "members": [OPERATOR.sid]})
    _, change = prepare(call, LEAVE)
    task = dict(
        **ID,
        command=str(uuid4()),
        worker_sid=OPERATOR.sid,
        station="Bench",
        instruction="Verify this clip.",
        schedule={"first_on": datetime.now(UTC).date().isoformat(), "zone": "UTC", "due_time": "09:00"},
    )
    assert call("task-assign", OTHER, **task)[0] == 200
    assert call(WRITE, OTHER, **change) == CHANGED
    info, latest = prepare(call, LEAVE)
    assert info["preview"]["outstanding"] == info["preview"]["removed"] == 1
    assert call(WRITE, OTHER, **latest)[0] == 200
    assert call("procedure", OPERATOR.sid, **ID) == DENIED
    _, restore = prepare(call)
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    assert call(READ, OTHER, site="North") == INVALID
    assert call(WRITE, OTHER, **restore) == INVALID
    assert call("procedure", OPERATOR.sid, **ID) == DENIED


def test_central_review_is_required_if_membership_would_uncover_a_linked_parent_in_another_site(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North")
    release(call, "EAST-PARENT", "East", steps=[visual_content(media=[], link=ID)])
    configure(call, NORTH, {**EAST, "members": [OPERATOR.sid]})
    assert call("procedure", OPERATOR.sid, procedure_id="EAST-PARENT") == DENIED
    assert call(READ, OTHER, site="North", proposed=JOIN) == INVALID
    # The same delegate can still maintain the local vocabulary without changing another site's access.
    _, change = prepare(call, LEAVE)
    assert call(WRITE, OTHER, **change)[0] == 200
    assert call("procedure", OPERATOR.sid, procedure_id="EAST-PARENT") == DENIED
