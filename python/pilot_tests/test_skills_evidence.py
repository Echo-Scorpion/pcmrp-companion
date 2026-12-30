"""Signed supervisor evidence, profiles and matrix coverage with disposable training records only."""

import base64
import io
from datetime import timedelta
from uuid import uuid4

import pytest
from PIL import Image

from book_builder.bridge_assertions import Rejected
from book_builder.service.controlled_values import CHUNK_BYTES
from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import file_for, sample_image, sample_pdf
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_matrix import GAUGE, MATRIX, REF
from pilot_tests.test_skills_training import COURSE, PEOPLE, PLAN, TODAY, TRAINEE, enroll, linked_course, review, submit
from pilot_tests.test_source_publication import store  # noqa: F401

LABEL = {"employee_id": "E-18", "skill_id": "GAUGE"}
TARGET = {k: PEOPLE[0][k] for k in ("employee_id", "employee", "station", "shift")} | GAUGE
KEY = dict(**LABEL, expected_version="1")
SIGNED = dict(trainer=dict(name="Taylor", ink=[[[10, 20], [80, 30]]]), operator=dict(name="Jules Vale"))
RECORD = dict(assessed_on=TODAY.isoformat(), kind="certificate", level=3, evidence="Inspection permit")
FILE = (409, {"error": "skills_file"})
HIDDEN = (409, {"error": "lean_missing"})


def _prepare(fixture):
    call, enable = fixture
    enroll(call, enable)
    assert call("save-target", target=TARGET, expected_version="0")[0] == 200
    return call, enable


def _parts(data, mime="application/pdf"):
    file = file_for(data, mime).model_dump(mode="json")
    key = str(uuid4())
    return [
        dict(
            **KEY, upload_id=key, file=file, offset=i, data_base64=base64.b64encode(data[i : i + CHUNK_BYTES]).decode()
        )
        for i in range(0, len(data), CHUNK_BYTES)
    ]


def test_certificate_is_verified_then_committed_once_with_two_signatures_and_downloaded_by_record(lean):  # noqa: F811
    call, enable = _prepare(lean)
    data = sample_pdf()
    (part,) = _parts(data)
    key = str(uuid4())
    with pytest.raises(Forbidden):
        call("skills-upload", TRAINEE, command=key, **part)
    uploaded = call("skills-upload", command=key, **part)
    assert uploaded[0] == 200 and uploaded[1]["revision"] == str(len(data))
    assert call("skills-upload", command=key, **part) == uploaded
    assert call("skills-file", **LABEL, version="2") == HIDDEN
    body = dict(
        **KEY, assessment=RECORD | dict(certificate=part["file"], signatures=SIGNED), upload_id=part["upload_id"]
    )
    assert call("assess", **(body | dict(upload_id=str(uuid4())))) == FILE
    assert call("skill-history", **LABEL)[1]["events"][0]["version"] == "1"
    enable("skills", supervisors=[OTHER])
    assert call("assess", OTHER, **body) == FILE
    command = str(uuid4())
    saved = call("assess", command=command, **body)
    assert saved[0] == 200 and saved[1]["revision"] == "2"
    assert call("assess", command=command, **body) == saved
    event = call("skill-history", **LABEL)[1]["events"][0]
    assert event["has_signatures"] and event["assessment"]["signatures"]["trainer"] == SIGNED["trainer"]
    assert event["assessment"]["signatures"]["operator"]["name"] == "Jules Vale"
    report = call("skills-report", **LABEL)[1]
    assert report["history"][0]["has_signatures"] and "signatures" not in report["history"][0]["assessment"]
    assert part["data_base64"] not in str(report)
    assert "certificate" not in str(call("skills-mine", TRAINEE)[1])
    assert call("skills-file", **LABEL, version="1") == HIDDEN
    assert call("skills-file", employee_id="E-19", skill_id="GAUGE", version="2") == HIDDEN
    read = call("skills-file", OTHER, **LABEL, version="2")[1]
    assert read["file"] == part["file"] and base64.b64decode(read["data_base64"]) == data
    enable("skills", members=[OTHER])
    for sid in (TRAINEE, OTHER):
        with pytest.raises(Forbidden):
            call("skills-file", sid, **LABEL, version="2")


def test_chunks_cannot_change_identity_skip_a_part_or_disguise_a_different_original(lean):  # noqa: F811
    call, _ = _prepare(lean)
    for data, mime in ((sample_pdf() + b"extra", "application/pdf"), (sample_image(), "image/jpeg")):
        assert call("skills-upload", **_parts(data, mime)[0]) == FILE
    stream = io.BytesIO()
    Image.new("RGB", (320, 240), "blue").save(stream, format="PNG", compress_level=0)
    data = stream.getvalue()
    first, last = _parts(data, "image/png")
    assert call("skills-upload", **last) == FILE
    assert call("skills-upload", **first)[0] == 200
    assert call("skills-upload", **(last | {"file": last["file"] | {"sha256": "f" * 64}})) == FILE
    assert call("skills-upload", **last)[0] == 200
    assert call("save-target", target=TARGET, expected_version="1")[0] == 200
    wrong = dict(
        **LABEL, expected_version="2", upload_id=first["upload_id"], assessment=RECORD | dict(certificate=first["file"])
    )
    assert call("assess", **wrong) == FILE
    assert call("skills-file", **LABEL, version="3") == HIDDEN
    first, last = [part | {"expected_version": "2"} for part in _parts(data, "image/png")]
    for part in (first, last):
        assert call("skills-upload", **part)[0] == 200
    assert call("assess", **(wrong | dict(upload_id=first["upload_id"])))[0] == 200
    downloaded = [call("skills-file", **LABEL, version="3", offset=offset)[1] for offset in (0, CHUNK_BYTES)]
    assert b"".join(base64.b64decode(row["data_base64"]) for row in downloaded) == data


def test_namesakes_have_separate_clock_numbers_portraits_and_matrix_attendance(lean):  # noqa: F811
    call, _ = _prepare(lean)
    photo = dict(data=base64.b64encode(sample_image()).decode(), mime="image/png", alt="Private portrait")
    changes = [
        PEOPLE[0] | dict(expected_version="1", details=dict(clock_number="0011", department="Assembly"), photo=photo),
        PEOPLE[2]
        | dict(
            expected_version="1",
            employee=PEOPLE[0]["employee"],
            details=dict(clock_number="0012", department="Inspection"),
        ),
    ]
    assert call("skills-people", people=changes)[0] == 200
    assert call("skills-matrix", **MATRIX)[0] == 200
    view = call("skills-matrices", matrix_id=MATRIX["matrix_id"])[1]
    people = {p["employee_id"]: p for p in view["people"]}
    assert people["E-18"]["employee"] == people["E-20"]["employee"]
    assert people["E-18"]["details"]["clock_number"] == "0011"
    assert people["E-20"]["details"]["clock_number"] == "0012"
    assert people["E-20"]["details"]["department"] == "Inspection"
    assert photo["data"] not in str(view)
    assert call("skills-file", employee_id="E-18", version="2")[1]["photo"] == photo
    assert call("skills-file", employee_id="E-20", version="2") == HIDDEN
    assert call("skills-people", people=[changes[1] | dict(expected_version="2", archived=True)])[0] == 200
    remaining = call("skills-matrices", matrix_id=MATRIX["matrix_id"])[1]["people"]
    assert [p["employee_id"] for p in remaining] == ["E-18"]


def test_portrait_import_matches_exact_ids_once_and_rolls_back_every_record_on_conflict(lean):  # noqa: F811
    call, enable = lean
    enable("skills", members=[OTHER], supervisors=[OTHER])

    def record(code, color=None):
        row = dict(
            employee_id=code,
            employee="Casey Example",
            station="Bay 4",
            shift="Day",
            expected_version="0",
            details=dict(clock_number=f"00{code}", department="Assembly"),
        )
        if color:
            data = io.BytesIO()
            Image.new("RGB", (24, 20), color).save(data, "PNG")
            row["photo"] = dict(
                mime="image/png", alt="Portrait " + code, data=base64.b64encode(data.getvalue()).decode()
            )
        return row

    def roster():
        status, result = call("skills-roster")
        assert status == 200
        return {item["employee_id"]: item for item in result["people"]}

    people = [record("001", "red"), record("1", "blue"), record("100")]
    command = str(uuid4())
    first = call("skills-people", command=command, people=people)
    assert first[0] == 200
    assert call("skills-people", command=command, people=people) == first
    saved = roster()
    assert set(saved) == {"001", "1", "100"}
    assert all(row["version"] == "1" for row in saved.values())
    for item in people:
        code = item["employee_id"]
        assert saved[code]["details"]["clock_number"] == item["details"]["clock_number"]
        assert bool(saved[code].get("has_photo")) == ("photo" in item)
        if "photo" in item:
            assert item["photo"]["data"] not in str(saved)
            assert call("skills-file", OTHER, employee_id=code, version="1")[1]["photo"] == item["photo"]
    assert call("skills-file", employee_id="100", version="1") == HIDDEN
    assert call("skills-file", employee_id="001", version="2") == HIDDEN
    with pytest.raises(Forbidden):
        call("skills-file", TRAINEE, employee_id="001", version="1")
    new = record("002", "yellow")
    assert call("skills-people", people=[new, people[0]]) == (409, {"error": "stale_lean"})
    broken = record("003", "green")
    broken["photo"]["data"] = base64.b64encode(b"broken picture").decode()
    with pytest.raises(Rejected):
        call("skills-people", people=[new, broken])
    assert roster() == saved
    assert call("skills-file", employee_id="002", version="1") == HIDDEN
    enable("skills", members=[OTHER])
    with pytest.raises(Forbidden):
        call("skills-file", OTHER, employee_id="001", version="1")


def test_archiving_and_restoring_a_record_keeps_private_details_without_reissuing_removed_photos(lean):  # noqa: F811
    call, _ = _prepare(lean)
    person = PEOPLE[0]
    data = sample_image()
    photo = dict(data=base64.b64encode(data).decode(), mime="image/png", alt="Training portrait")
    details = dict(department="Quality", clock_number="0021", tags=["Relief"])
    profile = dict(**(person | {"expected_version": "1"}), details=details, photo=photo)
    with pytest.raises(Rejected):
        call(
            "skills-people", people=[profile | {"photo": photo | dict(data=base64.b64encode(data + b"tail").decode())}]
        )
    assert call("skills-people", people=[profile])[0] == 200
    roster = call("skills-roster")[1]
    row = next(r for r in roster["people"] if r["employee_id"] == person["employee_id"])
    assert row["has_photo"] and row["details"] == details and photo["data"] not in str(roster)
    read = dict(employee_id="E-18", version="2")
    assert call("skills-file", **read)[1]["photo"] == photo
    with pytest.raises(Forbidden):
        call("skills-file", TRAINEE, **read)
    assert call("skills-people", people=[person | dict(expected_version="2", archived=True)])[0] == 200
    assert not call("skills")[1]["items"]
    assert call("skills-people", people=[person | dict(expected_version="3")])[0] == 200
    assert call("skills-file", **read) == HIDDEN
    restored = read | {"version": "4"}
    assert call("skills-file", **restored)[1]["photo"] == photo
    assert call("skills-people", people=[person | dict(expected_version="4", remove_photo=True)])[0] == 200
    assert call("skills-file", **restored) == HIDDEN
    assert call("skills-file", employee_id="E-18", version="5") == HIDDEN
    assert call("skills")[1]["items"][0]["target"]["employee_id"] == "E-18"


def test_matrix_dashboard_qr_signature_requirement_and_versioned_course_assignment(lean):  # noqa: F811
    call, _ = _prepare(lean)
    group = MATRIX | dict(
        employees=PLAN["employees"], skills=[GAUGE | {"minimum": 2}], display="quadrants", require_signatures=True
    )
    assert call("skills-matrix", **group)[0] == 200
    query = dict(matrix_id=group["matrix_id"])
    view = call("skills-matrices", **query)[1]
    assert view["selected"]["qr"] == list(scan_grid("MATRIX/BAY-4"))
    assert view["targets"][0]["require_signatures"]
    assert call("assess", **KEY, assessment=RECORD) == (409, {"error": "skills_evidence"})
    assert call("assess", **KEY, assessment=RECORD | dict(signatures=SIGNED))[0] == 200
    dashboard = call("skills-matrices", dashboard=True)[1]
    assert dashboard["dashboard"][0]["skills"][0]["minimum"] == 2
    assert dashboard["targets"][0]["level"] == 3 and "Taylor" not in str(dashboard)
    plan = PLAN | {"matrix": REF}
    assert call("skills-plan", **(plan | {"employees": ["E-18"]}))[0] == 409
    preview = call("skills-plan", **plan)[1]
    assert not preview["problems"]
    changed = group | dict(expected_version="1", display="percent")
    assert call("skills-matrix", **changed)[0] == 200
    assert call("skills-assign", **plan, preview=preview["preview"]) == (409, {"error": "skills_preview"})
    assert not call("skills-matrices", version="1", **query)[1]["selected"].get("qr")
    assert call("skills-matrix", **(changed | dict(expected_version="2", archived=True)))[0] == 200
    assert not call("skills-matrices", **query)[1]["selected"].get("qr")
    assert not call("skills-matrices", dashboard=True)[1]["dashboard"]
    assert call("skills-matrix", **(changed | dict(expected_version="3", restore=True)))[0] == 200
    refreshed = call("skills-matrices", **query)[1]
    assert refreshed["selected"]["qr"] == view["selected"]["qr"]
    assert refreshed["targets"][0]["level"] == 3
    plan["matrix"] = REF | dict(version="4")
    preview = call("skills-plan", **plan)[1]
    assert call("skills-assign", **plan, preview=preview["preview"])[0] == 200
    assert {row["employee_id"] for row in call("skills-queue")[1]["assignments"]} == set(PLAN["employees"])


def test_matrix_course_preview_rejects_a_removed_or_added_attendee_and_keeps_the_shared_dates(lean):  # noqa: F811
    call, _ = _prepare(lean)
    date = (TODAY + timedelta(days=2)).isoformat()
    base = MATRIX | {"employees": PLAN["employees"]}
    assert call("skills-matrix", **base)[0] == 200
    for version, members in enumerate((["E-18"], PLAN["employees"]), start=1):
        selected = call("skills-matrices", matrix_id=REF["matrix_id"])[1]["selected"]
        plan = PLAN | dict(
            matrix=REF | dict(version=str(version)), employees=selected["definition"]["employees"], planned_on=date
        )
        preview = call("skills-plan", **plan)[1]
        assert not preview["problems"]
        change = base | dict(expected_version=str(version), employees=members)
        assert call("skills-matrix", **change)[0] == 200
        assert call("skills-assign", **plan, preview=preview["preview"]) == (409, {"error": "skills_preview"})
        assert not call("skills-queue")[1]["assignments"]
    final = PLAN | dict(matrix=REF | dict(version="3"), planned_on=date)
    preview = call("skills-plan", **final)[1]
    assert call("skills-assign", **final, preview=preview["preview"])[0] == 200
    rows = call("skills-queue")[1]["assignments"]
    assert len(rows) == 2 and {row["employee_id"] for row in rows} == set(PLAN["employees"])
    assert all(row["planned_on"] == date and row["due_on"] == PLAN["due_on"] and not row["done"] for row in rows)


def test_training_catalog_shows_unassigned_items_standalone_targets_and_visible_links_only(lean):  # noqa: F811
    call, enable = _prepare(lean)
    with pytest.raises(Forbidden):
        call("skills-matrices", TRAINEE, training_items=True)
    enable("procedures", members=[OTHER])
    publish(call)
    course = linked_course(1) | dict(course_id="BAY-9")
    assert call("skills-course", expected_version="0", course=course)[0] == 200
    other = TARGET | dict(skill_id="LIFT", skill="Lift permit")
    assert call("save-target", target=other, expected_version="0")[0] == 200

    def catalog(sid=ADMIN.sid, **query):
        status, response = call("skills-matrices", sid, training_items=True, **query)
        assert status == 200 and not response["targets"] and not response["people"]
        assert "E-18" not in str(response) and "correct" not in str(response)
        return response["training_items"]

    rows = catalog()
    assert len(rows) == 4
    assert catalog(search="gauge")[0]["active_targets"] == 1
    assert catalog(search="lift")[0]["course_id"] is None
    assert catalog(search="BAY-9")[0]["procedure_id"] == "INS-10"
    assert catalog(item_kind="linked")[0]["procedure_revision"] == "1"
    assert catalog(search="card", item_kind="other")[0]["active_targets"] == 0
    assert catalog(offset=2) == rows[2:]
    enable("skills", supervisors=[OTHER])
    assert catalog(OTHER, item_kind="linked")
    enable("procedures")
    assert not catalog(OTHER, item_kind="linked")
    assert not catalog(OTHER, search="INS-10")
    assert call("skills-course", expected_version="1", course=COURSE | dict(archived=True))[0] == 200
    assert catalog(search="GAUGE")[0]["course_id"] is None
    person = PEOPLE[0] | dict(expected_version="1", archived=True)
    assert call("skills-people", people=[person])[0] == 200
    assert not catalog(item_kind="other")


def test_losing_linked_access_hides_witnessed_signatures_and_prevents_file_replay(lean):  # noqa: F811
    call, enable = _prepare(lean)
    enable("procedures", members=[OTHER])
    publish(call)
    enable("skills", supervisors=[OTHER])
    linked = TARGET | dict(procedure_id="INS-10")
    assert call("save-target", target=linked, expected_version="1")[0] == 200
    part = _parts(sample_pdf())[0] | {"expected_version": "2"}
    assert call("skills-upload", OTHER, **part)[0] == 200
    assessment = RECORD | dict(
        procedure_id="INS-10", procedure_revision="1", signatures=SIGNED, certificate=part["file"]
    )
    body = dict(**LABEL, expected_version="2", upload_id=part["upload_id"], assessment=assessment, command=str(uuid4()))
    assert call("assess", OTHER, **body)[0] == 200
    assert "Taylor" in str(call("skill-history", OTHER, **LABEL)[1])
    exact = call("skill-history", OTHER, **LABEL, version="3")[1]
    assert len(exact["events"]) == 1 and "Taylor" in str(exact) and exact["next_offset"] is None
    enable("procedures")
    for route, args in (("skills-file", LABEL | dict(version="3")), ("assess", body)):
        with pytest.raises(Forbidden):
            call(route, OTHER, **args)
    protected = call("skill-history", OTHER, **LABEL)[1]["events"][0]
    assert protected["has_signatures"] and "Taylor" not in str(protected)
    assert "certificate" not in protected["assessment"]
    assert call("skill-history", OTHER, **LABEL, version="3")[1]["events"] == [protected]
    assert call("skill-history", OTHER, **LABEL, version="4")[1]["events"] == []


def test_planning_a_manual_check_does_not_move_a_deadline_or_award_a_grade(lean):  # noqa: F811
    from pilot_tests.test_skills_groups import GROUP, _observation

    call, _ = _prepare(lean)
    planned = (TODAY + timedelta(days=2)).isoformat()
    dated = TARGET | dict(planned_on=planned, due_on=PLAN["due_on"])
    for invalid in ((TODAY - timedelta(days=1)).isoformat(), (TODAY + timedelta(days=9)).isoformat()):
        assert call("save-target", target=dated | dict(planned_on=invalid), expected_version="1") == (
            409,
            {"error": "skills_date"},
        )
    assert call("save-target", target=dated, expected_version="1")[0] == 200
    row = call("skills")[1]["items"][0]
    assert row["planned_on"] == planned and row["level"] is None and row["target"]["due_on"] == PLAN["due_on"]
    assert call("save-target", target=TARGET, expected_version="2")[0] == 409
    assert call("save-target", target=TARGET, expected_version="2", clear_plan=True)[0] == 200
    assert "planned_on" not in call("skills")[1]["items"][0]
    assert call("save-target", target=dated, expected_version="3")[0] == 200
    assert call("skills-group", **GROUP)[0] == 200
    observation = _observation("E-18", "Checked a real sample in the lesson", version="4")
    assert call("skills-observation", **observation)[0] == 200
    row = call("skills")[1]["items"][0]
    assert row["level"] == 3 and "planned_on" not in row and "planned_on" not in row["target"]
    assert call("skill-history", **LABEL)[1]["events"][1]["target"]["planned_on"] == planned
    assert call("save-target", target=dated, expected_version="5")[0] == 200
    assert call("assess", **LABEL, expected_version="6", assessment=RECORD)[0] == 200
    assert "planned_on" not in call("skills")[1]["items"][0]


def test_replacing_manual_dates_needs_specific_confirmation_and_rechecks_the_preview(lean):  # noqa: F811
    call, _ = _prepare(lean)
    dated = TARGET | dict(planned_on=TODAY.isoformat())
    assert call("save-target", target=dated, expected_version="1")[0] == 200
    plan = PLAN | dict(employees=["E-18"], planned_on=PLAN["due_on"])
    preview = call("skills-plan", **plan)[1]
    assert not preview["problems"] and preview["targets"][1]["previous_planned_on"] == TODAY.isoformat()
    body = plan | dict(preview=preview["preview"])
    assert call("skills-assign", **body) == (409, {"error": "skills_preview"})
    assert call("save-target", target=dated, expected_version="2")[0] == 200
    assert call("skills-assign", **body, replace_individual_plans=True)[0] == 409
    body["preview"] = call("skills-plan", **plan)[1]["preview"]
    status, response = call("skills-assign", **body, replace_individual_plans=True)
    assert status == 200
    assert call("save-target", target=dated, expected_version="4") == (409, {"error": "skills_open_course"})
    row = call("skills", search="GAUGE")[1]["items"][0]
    assert row["planned_on"] == PLAN["due_on"] and "planned_on" not in row["target"]
    code = response["reference"]
    assert submit(call, code, 1)[0] == 200
    assert submit(call, code, 2, "GAUGE", answers=[1])[0] == 200
    assert review(call, code, 3)[0] == 200
    assert "planned_on" not in call("skills", search="GAUGE")[1]["items"][0]
    analytics = call("skills-matrices", analytics=True)[1]["analytics"]
    assert analytics["course_completions"] == 1 and analytics["assessments"] == 2
    assert analytics["planned"] == 0 and analytics["expiring"] == 1


def test_account_analytics_count_real_records_once_across_overlapping_matrices(lean):  # noqa: F811
    call, _ = _prepare(lean)
    with pytest.raises(Forbidden):
        call("skills-matrices", TRAINEE, analytics=True)
    for code in ("A", "B"):
        assert call("skills-matrix", **(MATRIX | dict(matrix_id=code)))[0] == 200
    record = RECORD | dict(expires_on=TODAY.isoformat())
    assert call("assess", **KEY, assessment=record)[0] == 200
    assert call("save-target", target=TARGET | dict(planned_on=TODAY.isoformat()), expected_version="2")[0] == 200
    read = call("skills-matrices", analytics=True)[1]
    metrics = read["analytics"]
    assert metrics["active_people"] == 3 and metrics["recent_people"] == 3
    assert metrics["assessments"] == 1 and metrics["recent_assessments"] == 1
    assert metrics["active_targets"] == 1 and metrics["planned"] == 1 and metrics["past_plan"] == 0
    assert metrics["expired"] == 0 and metrics["expiring"] == 1
    assert metrics["course_completions"] == 0
    assert "E-18" not in str(read) and "Jules" not in str(read)
    assert call("skills-people", people=[PEOPLE[0] | dict(expected_version="1", archived=True)])[0] == 200
    metrics = call("skills-matrices", analytics=True)[1]["analytics"]
    assert metrics["active_people"] == 2 and metrics["active_targets"] == 0 and metrics["expiring"] == 0
    assert metrics["assessments"] == 1 and metrics["planned"] == 0
