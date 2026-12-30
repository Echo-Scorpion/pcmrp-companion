"""Reviewed Skills conversions. All sign-ins and files belong to the service fixture."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import sample_pdf
from pilot_tests.test_controlled_service import crew, upload  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_training import COURSE, PEOPLE, PLAN, TODAY, TRAINEE, assign, enroll, submit
from pilot_tests.test_source_publication import store  # noqa: F401

ITEM = {"skill_id": "CARD", "skill": "Find a job card"}
TARGET = (
    {k: PEOPLE[0][k] for k in ("employee_id", "employee", "shift", "station")}
    | ITEM
    | {"level": 1, "planned_on": TODAY.isoformat()}
)
PERSON = {"employee_id": "E-18", "skill_id": "CARD"}
EVIDENCE = dict(kind="observed", assessed_on=TODAY.isoformat(), evidence="Matched the card number", level=1)
LINK = ITEM | dict(procedure={"procedure_id": "INS-10", "revision": "1"})
REVISION = (409, {"error": "skills_revision"})
STALE = (409, {"error": "skills_preview"})


def _view(call, sid=ADMIN.sid, **filters):
    status, view = call("skills-matrices", sid, training_items=True, **filters)
    assert status == 200, view
    return view["training_items"]


def _preview(call, link, sid=ADMIN.sid):
    status, view = call("skills-matrices", sid, link_preview=link)
    assert status == 200, view
    return view["link_preview"]


def _apply(call, link, sid=ADMIN.sid):
    proposal = _preview(call, link, sid)
    body = {"link": link, "preview": proposal["preview"]}
    key = str(uuid4())
    response = call("skills-item", sid, command=key, **body)
    assert response[0] == 200 and response[1]["reference"] == link["skill_id"], response
    assert call("skills-item", sid, command=key, **body) == response
    return key, body


def _manual(request):
    file = upload(request, sample_pdf())
    assert request("/documents/approve", **file)[0] == 200
    return {"code": "WELD", "revision": "1", "sha256": file["sha256"]}


def _course(call):
    return call("skills-courses", course_id="BAY-4")[1]["selected"]


def test_reviewed_conversion_changes_the_active_requirement_and_never_the_prior_result(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    enable("procedures")
    publish(call)
    with pytest.raises(Forbidden):
        call("skills-matrices", TRAINEE, link_preview=LINK)
    with pytest.raises(Rejected):
        call("skills-item", link=LINK | {"assessment": EVIDENCE}, preview="a" * 64)
    assert call("skills-course", course=COURSE | {"course_id": "OTHER"}, expected_version="0")[0] == 200
    assert call("save-target", target=TARGET, expected_version="0")[0] == 200
    old = _preview(call, LINK)
    assert old["targets"] == 1 and old["assessed"] == 0 and len(old["courses"]) == 2
    assert call("assess", **PERSON, assessment=EVIDENCE, expected_version="1")[0] == 200
    before = call("skill-history", **PERSON)[1]["events"]
    assert call("skills-item", link=LINK, preview=old["preview"]) == STALE
    assert _course(call)["revision"] == "1"
    reviewed = _preview(call, LINK)
    assert reviewed["assessed"] == 1 and "Jules" not in str(reviewed) and "E-18" not in str(reviewed)
    _apply(call, LINK)
    current = _course(call)
    assert current["revision"] == "2"
    assert current["course"]["sections"][0]["items"][0]["procedure_revision"] == "1"
    assert _view(call, item_kind="linked")[0]["active_targets"] == 1
    assert [row["skill_id"] for row in _view(call, item_kind="other")] == ["GAUGE", "GAUGE"]
    assert call("skill-history", **PERSON)[1]["events"][1:] == before
    (row,) = call("skills")[1]["items"]
    assert row["level"] == 1 and row["gaps"] == ["reverify"] and row["target"]["procedure_id"] == "INS-10"
    assert call("skills-queue")[1]["assignments"] == []
    assert call("skills-matrices", link_preview=LINK)[0] == 409
    publish(call, "1", requires_reverification=True)
    assert call("skills-matrices", link_preview=LINK | {"previous_procedure_id": "INS-10"}) == REVISION
    update = LINK | {"previous_procedure_id": "INS-10", "procedure": {"procedure_id": "INS-10", "revision": "2"}}
    assert _preview(call, update)["targets"] == 0
    _apply(call, update)
    assert _course(call)["revision"] == "3" and call("skills")[1]["items"][0]["version"] == "3"


def test_open_attempt_prevents_partial_relink_and_completed_assignment_keeps_its_edition(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    enable("procedures")
    publish(call)
    code = assign(call, PLAN | {"employees": ["E-18"]})["E-18"]
    preview = _preview(call, LINK)
    assert preview["open_assignments"] == 1
    assert call("skills-item", link=LINK, preview=preview["preview"]) == (409, {"error": "skills_open_course"})
    assert _course(call)["revision"] == "1"
    assert submit(call, code, 1)[0] == 200
    prior = call("skills-assignment", TRAINEE, code=code)[1]
    _apply(call, LINK)
    after = call("skills-assignment", TRAINEE, code=code)[1]
    assert prior["course"] == after["course"] and prior["events"] == after["events"]
    assert after["assignment"]["revision"] == "1"
    assert call("skills-assignment", OTHER, code=code)[0] == 409


def test_managed_document_keeps_original_and_requires_current_files_and_sign_ins(lean, crew):  # noqa: F811
    call, enable = lean
    request, _, _ = crew
    enroll(call, enable)
    enable("documents")
    manual = _manual(request)
    link = ITEM | {"manual": manual}
    assert call("skills-matrices", link_preview=ITEM | {"manual": manual | {"sha256": "e" * 64}}) == REVISION
    assert call("save-target", target=TARGET, expected_version="0")[0] == 200
    _apply(call, link)
    assert _view(call, item_kind="manual", search="WELD")[0]["manual"] == manual
    assert _course(call)["course"]["sections"][0]["items"][0]["manual"] == manual
    assert call("skills")[1]["items"][0]["target"]["planned_on"] == TODAY.isoformat()
    assert call("assess", **PERSON, assessment=EVIDENCE, expected_version="2")[0] == 409
    assert call("assess", **PERSON, assessment=EVIDENCE | {"manual": manual}, expected_version="2")[0] == 200
    assert call("skills")[1]["items"][0]["gaps"] == []
    assert call("save-target", target=TARGET, expected_version="3")[0] == 409
    plan = PLAN | {"revision": "2"}
    assert any("Documents" in issue for issue in call("skills-plan", **plan)[1]["problems"])
    guest = plan | {"station_pass": True, "employees": ["E-20"]}
    assert any("sign-in" in issue for issue in call("skills-plan", **guest)[1]["problems"])
    code = assign(call, plan | {"employees": ["E-18"]})["E-18"]
    assert call("skills-assignment", TRAINEE, code=code)[1]["course"]["sections"][0]["items"][0]["manual"] == manual
    assert request("/documents/withdraw", code="WELD", revision="1", reason="Page being replaced")[0] == 200
    assert call("skills-plan", **plan) == REVISION
    assert "CARD" in call("skills-assignment", TRAINEE, code=code)[1]["blocked"]
    assert submit(call, code, 1) == (409, {"error": "skills_changed"})
    assert "unavailable" in call("skills", search="CARD")[1]["items"][0]["gaps"]
    assert "manual" in call("skill-history", **PERSON)[1]["events"][1]["assessment"]


def test_document_revocation_hides_graded_material_before_reads_and_replay(lean, crew):  # noqa: F811
    call, enable = lean
    request, _, _ = crew
    enroll(call, enable)
    enable("skills", supervisors=[OTHER])
    enable("documents", members=[OTHER])
    manual = _manual(request)
    key, body = _apply(call, ITEM | {"manual": manual}, OTHER)
    code = assign(call, PLAN | {"revision": "2", "employees": ["E-18"]})["E-18"]
    assert submit(call, code, 1)[0] == 200
    assert call("skills")[1]["items"][0]["gaps"] == []
    enable("documents")
    with pytest.raises(Forbidden):
        call("skills-item", OTHER, command=key, **body)
    for route, values in (
        ("skills", {}),
        ("skills-report", {}),
        ("skill-history", PERSON),
        ("skills-matrices", {"training_items": True}),
        ("skills-courses", {}),
    ):
        status, view = call(route, OTHER, **values)
        assert status == 200 and "WELD" not in str(view) and manual["sha256"] not in str(view)
    assert call("skills-slips", OTHER, codes=[code])[0] == 409
    enable("documents", off=True)
    assert call("skills-mine", TRAINEE)[1]["assignments"] == []
    with pytest.raises(Forbidden):
        call("skills-assignment", TRAINEE, code=code)
