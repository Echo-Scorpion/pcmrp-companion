"""Signed requests against the detached test cluster, including receipt retries and visitor codes."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_posted_guides import NO_ACCESS, activate, posted  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_groups import GROUP, SCHEDULE, _observation
from pilot_tests.test_skills_station import COURSE, GAUGE, TRAINEE, prepare
from pilot_tests.test_skills_training import PLAN, assign, enroll
from pilot_tests.test_sop_access import ID, WORD, proposal
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import review, save, stage
from pilot_tests.test_source_publication import store  # noqa: F401

NORTH = dict(name="North", members=[OPERATOR.sid], supervisors=[OTHER], tags=["Fixture"])
SOUTH = dict(name="South", tags=["Gage"])
DENIED = (409, {"error": "lean_missing"})
REQUEST = dict(title="Inspect the slot", station="Bay 5", reason="Show both ends")


def configure(call, *sites, **settings):
    proposed = {"sites": list(sites), **settings}
    change = proposal(call, proposed)
    assert call("sop-set-access", **change, reviewed_sites=True, reviewed_approval=True)[0] == 200


def draft(key, folder, **changes):
    return procedure(procedure_id=key, folder=folder, translations=[], **changes).model_dump(mode="json")


def release(call, key, folder, **changes):
    assert save(call, draft(key, folder, **changes))[0] == 200
    assert review(call, procedure_id=key)[1]["outcome"] == "approved"


def test_local_history_tags_links_and_direct_reads_cannot_cross_sites(lean, users):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="South / Mill")
    release(call, "PIN", "North / Bench", tags=["Fixture"])
    release(call, "PARENT", "North", steps=[visual_content(media=[], link=ID)])
    release(call, "UNFILED", None)
    release(call, "MOVED", "South")
    assert save(call, draft("MOVED", "North"), "1")[0] == 200
    assert review(call, procedure_id="MOVED", revision="2")[0] == 200
    initial = proposal(call, {"sites": [NORTH, SOUTH]})
    assert call("sop-set-access", **initial) == (409, {"error": "sop_access_changed"})
    group = {"name": "Fixture training", "site": "North", "tags": ["Fixture"], "members": []}
    configure(call, NORTH, SOUTH, groups=[group])
    info = call("sop-access")[1]
    assert set(info["site_inventory"]["central_examples"]) == {"UNFILED", "MOVED"}
    assert info["site_admins"] == [ADMIN.sid]
    with pytest.raises(Forbidden):
        call("sop-access", OTHER)
    local = call("procedures", OTHER, directory=True, show="approved")[1]
    assert local["sites"] == ["North"] and [row["procedure_id"] for row in local["items"]] == ["PIN"]
    assert "South" not in str(local)
    folders = dict(show="approved", suggest="folder")
    assert call("procedures", OTHER, **folders)[1]["suggestions"] == [{"value": "North / Bench", "source": "procedure"}]
    assert call("procedures", OTHER, search="South", **folders)[1]["suggestions"] == []
    assert call("procedures", OTHER, site="South", **folders) == DENIED
    assert call("procedures", OTHER, site="South") == DENIED
    assert len(call("procedures", site="South")[1]["items"]) == 1
    assert call("procedures", OPERATOR.sid)[1]["items"] == []
    assert call("procedure", OTHER, procedure_id="MOVED", revision="2") == DENIED
    assert call("procedure", OTHER, procedure_id="UNFILED") == DENIED
    assert call("procedure", OTHER, procedure_id="PARENT") == DENIED
    assert call("sop-word", OTHER, **WORD) == DENIED
    assert call("procedure-log", OTHER, procedure_id="INS-10") == DENIED
    assert call("sop-feedback-policy", OTHER) == DENIED
    assert call("sop-feedback-policy", OTHER, procedure_id="PIN")[1]["existing_total"] == 1
    assert call("sop-reviewers", OTHER)[1]["restricted_tags"] == ["Fixture"]
    assert save(call, draft("PIN", "South"), "1") == (409, {"error": "sop_transfer"})
    assert save(call, draft("WRONG", "North", steps=[visual_content(media=[], link=ID)])) == (
        409,
        {"error": "sop_link"},
    )
    assert call(
        "save-procedure", OTHER, content=draft("GUEST", "South"), expected_revision="0", expected_status=None
    ) == (409, {"error": "sop_site"})

    def refresh():
        return users[0]("/users/access", OTHER, body={"include_systems": True})[1].get("instruction_visibility")

    stamp = refresh()
    configure(call, NORTH | {"supervisors": []}, SOUTH, groups=[group | {"members": [OPERATOR.sid]}])
    assert stamp and refresh() != stamp
    assert call("procedures", OTHER, **folders)[1]["suggestions"] == []
    assert call("procedure", OTHER, procedure_id="PIN") == DENIED
    assert call("procedure", OPERATOR.sid, procedure_id="PIN")[0] == 200


def test_requests_have_fixed_sites_and_legacy_requests_stay_central(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    assert call("sop-request", OPERATOR.sid, **REQUEST)[0] == 200
    configure(call, NORTH, SOUTH)
    assert call("sop-requests", OTHER)[1]["items"] == []
    assert call("sop-requests", OPERATOR.sid)[1]["items"] == []
    assert call("sop-request", OPERATOR.sid, site="South", **REQUEST) == (409, {"error": "sop_site"})
    assert call("sop-request", OPERATOR.sid, **REQUEST) == (409, {"error": "sop_site"})
    body = dict(site="North", command=str(uuid4()), **REQUEST)
    key = call("sop-request", OPERATOR.sid, **body)[1]["reference"]
    assert call("sop-requests", OTHER)[1]["items"][0]["site"] == "North"
    response = dict(request_id=key, decision="assigned", expected_version="1", assignee=OTHER, command=str(uuid4()))
    assert call("sop-decide", OTHER, **response)[0] == 200
    configure(call, NORTH | {"members": [], "supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert call("sop-decide", OTHER, **response) == DENIED
    assert call("sop-request", OPERATOR.sid, **body) == (409, {"error": "sop_site"})
    assert call("sop-requests", OPERATOR.sid)[1]["items"] == []
    assert call("sop-requests", OTHER)[1]["items"] == []
    assert len(call("sop-requests")[1]["items"]) == 2


def test_lost_media_feedback_task_and_alert_access_after_a_site_change(lean, monkeypatch):  # noqa: F811
    from book_builder.service import lean_task_store, lean_tasks

    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    photo, raw = picture()
    stage(call, photo, raw)
    release(call, "INS-10", "North", steps=[visual_content(media=[photo])])
    configure(call, NORTH, SOUTH)
    feedback = dict(
        **ID,
        command=str(uuid4()),
        expected_current="1",
        job="J4",
        operation="Check",
        language="en",
        action="feedback",
        step=1,
        note="Show the edge.",
    )
    assert call("record-procedure", OPERATOR.sid, **feedback)[0] == 200
    assert len(call("sop-insights", OTHER)[1]["records"]) == 1
    now = datetime.now(UTC).replace(hour=12)
    monkeypatch.setattr(lean_tasks, "clock", lambda db: now)
    monkeypatch.setattr(lean_task_store, "clock", lambda db: now)
    today = now.date().isoformat()
    task = dict(
        **ID,
        command=str(uuid4()),
        worker_sid=OPERATOR.sid,
        station="Bench",
        instruction="Verify this clip.",
        schedule={"first_on": today, "zone": "UTC", "due_time": "09:00"},
    )
    status, receipt = call("task-assign", OTHER, **task)
    assert status == 200, receipt
    key = receipt["reference"]
    assert call("task-alerts", OTHER, preview="team")[1]["missed"] == 1
    assert call("sop-media", OTHER, **ID, sha256=photo["sha256"])[0] == 200
    configure(call, NORTH | {"members": []}, SOUTH)
    assert call("task-assign", OTHER, **task) == (409, {"error": "task_employee"})
    assert call("task-alerts", OPERATOR.sid)[1]["missed"] == 0
    assert call("record-procedure", OPERATOR.sid, **feedback) == DENIED
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert call("sop-media", OTHER, **ID, sha256=photo["sha256"]) == DENIED
    assert call("sop-insights", OTHER)[1]["records"] == []
    assert call("task-alerts", OTHER, preview="team")[1]["missed"] == 0
    assert call("task-detail", OTHER, task_id=key, due_on=today) == DENIED
    assert call("task-options", OTHER)[1]["procedures"] == []
    assert call("task-assign", OTHER, **task) == DENIED


def test_destination_review_is_independent_and_bound_to_source_and_authority(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    photo, raw = picture()
    stage(call, photo, raw)
    release(call, "INS-10", "North", steps=[visual_content(media=[photo])], tags=["Fixture"])
    configure(call, NORTH, SOUTH | {"supervisors": [OTHER]})
    scope = dict(procedure_id="GAGE-B", copy_from=ID, folder="South / Bench", tags=["Fixture"])
    result = call("sop-reviewers", OTHER, scope=scope)[1]
    preview = result["copy_preview"]
    assert result["route"]["independent"] and preview["attachments"] == 1 and preview["supervisors"] == 2
    source = call("procedure", OTHER, **ID)[1]["content"]
    content = source | dict(
        procedure_id="GAGE-B",
        folder=scope["folder"],
        revision_note="Check at the south bench",
        requires_reverification=True,
    )
    body = dict(
        expected_revision="0",
        expected_status=None,
        content=content,
        approvers=[ADMIN.sid],
        site_copy=dict(source=ID, reviewed=preview["digest"]),
    )
    assert call("save-procedure", OTHER, **(body | {"approvers": [OTHER]})) == (409, {"error": "sop_author"})
    assert call("save-procedure", OTHER, **(body | {"content": content | {"title": "Unknown"}})) == (
        409,
        {"error": "sop_transfer"},
    )
    configure(call, NORTH, SOUTH | {"supervisors": [OTHER], "tags": ["Inspect"]})
    assert call("save-procedure", OTHER, **body) == (409, {"error": "sop_transfer"})
    body["site_copy"]["reviewed"] = call("sop-reviewers", OTHER, scope=scope)[1]["copy_preview"]["digest"]
    body["command"] = str(uuid4())
    receipt = call("save-procedure", OTHER, **body)
    assert receipt[0] == 200 and receipt[1]["outcome"] == "draft"
    assert call("save-procedure", OTHER, **body) == receipt
    target = {"procedure_id": "GAGE-B", "revision": "1"}
    detail = call("procedure", OTHER, **target)[1]
    assert not detail["current"] and detail["site_copy"]["source"] == ID
    assert call("sop-media", OTHER, **target, sha256=photo["sha256"])[0] == 200
    assert review(call, OTHER, procedure_id="GAGE-B") == (409, {"error": "sop_approver"})
    assert call(
        "save-procedure", OTHER, content=content, expected_revision="1", expected_status="draft", approvers=[OTHER]
    ) == (409, {"error": "sop_author"})
    assert review(call, procedure_id="GAGE-B")[1]["outcome"] == "approved"
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert call("save-procedure", OTHER, **body) == (409, {"error": "sop_transfer"})
    assert "site_copy" not in call("procedure", OTHER, **target)[1]
    assert call("procedure", OTHER, **ID) == DENIED
    assert call("procedure", **ID)[1]["current"]["revision"] == "1"


def test_sites_retire_visitor_and_linked_training_passes_without_reactivating(posted):  # noqa: F811
    call, enable, view = posted
    publish(call, folder="North")
    token = activate(call)
    assert view(token)[0] == 200
    linked = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    code, keys = prepare(call, enable, COURSE | {"sections": [dict(title="Inspect", items=[linked])]})
    assert call("skills-page", TRAINEE, skill_id="GAUGE", **keys)[0] == 200
    north = NORTH | {"supervisors": []}
    inventory = call("sop-access", proposed={"sites": [north]})[1]["preview"]["site_inventory"]
    assert inventory["linked_passes"] == inventory["visitor_links"] == 1
    configure(call, north)
    assert view(token) == NO_ACCESS
    assert call("skills-page", TRAINEE, skill_id="GAUGE", **keys) == DENIED
    assert call("skills-slips", codes=[code]) == DENIED
    configure(call)
    assert view(token) == NO_ACCESS
    assert call("skills-class", TRAINEE, **keys) == DENIED


def test_sop_revocation_closes_personal_and_team_slips_and_workbook(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North")
    linked = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    enroll(call, enable, COURSE | {"sections": [dict(title="Inspect", items=[linked])]})
    code = assign(call, PLAN | {"employees": ["E-18"]})["E-18"]
    enable("skills", supervisors=[OTHER])
    configure(call, NORTH, SOUTH)
    assert call("skills-slips", OTHER, codes=[code])[0] == 200
    assert call("skills-assignment", TRAINEE, code=code)[0] == 200
    configure(call, NORTH | {"supervisors": [], "members": []}, SOUTH | {"supervisors": [OTHER]})
    assert call("skills-slips", OTHER, codes=[code]) == DENIED
    assert call("skills-slips", codes=[code]) == DENIED
    assert call("skills-assignment", TRAINEE, code=code) == DENIED
    assert call("skills-assignment", OTHER, code=code, review=True) == DENIED
    assert call("skills-queue", OTHER)[1]["assignments"] == []
    assert call("skills-courses", OTHER)[1]["catalog"] == []
    assert call("skills-courses", OTHER, course_id=COURSE["course_id"]) == DENIED
    assert call("skills-mine", TRAINEE)[1]["assignments"] == []
    assert "INS-10" not in str(call("skills-report", OTHER)[1])
    assert call("skills", OTHER)[1]["items"] == []
    assert call("skills-matrices", OTHER, edit=True)[1]["choices"] == []


def test_site_groups_and_reviewers_are_local_and_active_sessions_follow_new_restrictions(lean, users):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    release(call, "V1", "North")
    release(call, "V2", "South", tags=["Micrometer"])
    group = dict(name="North inspection", site="North", tags=["Micrometer"], members=[])
    configure(call, NORTH, SOUTH | {"members": [OPERATOR.sid]}, groups=[group])

    def stamp():
        return users[0]("/users/access", OPERATOR.sid, body={"include_systems": True})[1]["instruction_visibility"]

    before = stamp()
    assert save(call, draft("V1", "North", tags=["Micrometer"]), "1")[0] == 200
    assert stamp() == before and call("procedure", OPERATOR.sid, procedure_id="V1")[0] == 200
    assert review(call, procedure_id="V1", revision="2")[0] == 200
    assert stamp() != before
    assert call("procedure", OPERATOR.sid, procedure_id="V1", revision="1") == DENIED
    assert call("procedure", OPERATOR.sid, procedure_id="V2")[0] == 200
    # A new global role must not convert the old reader membership into a site supervisor.
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    assert call("procedure", OPERATOR.sid, procedure_id="V2") == DENIED
    assert OPERATOR.sid not in str(call("sop-reviewers", OTHER)[1])
    assert OPERATOR.sid not in str(call("task-options", OTHER)[1])
    north = NORTH | {"members": []}
    south = SOUTH | {"supervisors": [OPERATOR.sid]}
    route = dict(name="South gauges", tags=["Micrometer"], site="South", required=[OPERATOR.sid])
    configure(call, north, south, routes=[route])
    assert call("sop-reviewers", OTHER, scope={"folder": "South", "tags": ["Micrometer"]}) == (
        409,
        {"error": "sop_site"},
    )
    assert "South gauges" not in str(call("sop-reviewers", OTHER, scope={"folder": "North", "tags": ["Micrometer"]})[1])
    assert save(call, draft("V3", "South", tags=["Micrometer"])) == (409, {"error": "sop_route"})
    assert save(call, draft("V3", "South", tags=["Micrometer"]), approvers=[OPERATOR.sid])[0] == 200
    assert not call("procedures", OTHER)[1].get("awaiting_me")
    assert call("procedures", OPERATOR.sid)[1]["awaiting_me"] == 1
    assert review(call, OTHER, procedure_id="V3") == DENIED
    assert review(call, OPERATOR.sid, procedure_id="V3")[1]["outcome"] == "approved"


@pytest.mark.parametrize("observed", [True, False])
def test_site_rules_also_cover_archived_group_sessions_and_pinned_evidence(lean, observed):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North")
    linked = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    enroll(call, enable, COURSE | {"sections": [dict(title="Inspect", items=[linked])]})
    assert call("skills-group", **GROUP)[0] == 200
    # Practical sessions assign requirements only. The observation supplies their actual date.
    assign(call, SCHEDULE | {"targets_only": True, "planned_on": None} if observed else SCHEDULE)
    if observed:
        body = _observation("E-18", "Read both gauge faces in North")
        body["assessment"].update(procedure_id="INS-10", procedure_revision="1")
        assert call("skills-observation", **body)[0] == 200
    assert call("skills-group", **(GROUP | {"expected_version": "1", "archived": True}))[0] == 200
    enable("skills", supervisors=[OTHER])
    configure(call, NORTH, SOUTH)
    assert len(call("skills-sessions", OTHER, group_id="GAUGES")[1]["sessions"]) == 1
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    result = call("skills-sessions", OTHER, group_id="GAUGES")[1]
    assert result["sessions"] == result["targets"] == []
    assert result["next_offset"] is None
    assert len(call("skills-sessions", group_id="GAUGES")[1]["sessions"]) == 1
