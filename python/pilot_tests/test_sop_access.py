"""Procedure access must be enforced before scanning, exporting or recovering a saved result."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import begin, link
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import review, save, stage
from pilot_tests.test_source_publication import store  # noqa: F401

ID = {"procedure_id": "INS-10", "revision": "1"}
WORD = dict(**ID, expected_current="1", language="en", held=False)
RULE = dict(name="Inspection leads", tags=["METROLOGY"], folders=[], members=[])
POLICY = dict(reader_print=True, groups=[RULE])


def proposal(call, proposed=POLICY):
    status, info = call("sop-access", proposed=proposed)
    assert status == 200
    return dict(
        expected_revision=info["revision"],
        proposed=proposed,
        reviewed=info["preview"]["digest"],
        reason="Limit the inspection guide to the trained group.",
    )


def test_a_signed_access_refresh_invalidates_an_open_instruction_without_exposing_hidden_names(lean, users):  # noqa: F811
    call, enable = lean
    send, _, _ = users
    enable("procedures", members=[OTHER])

    def refresh(sid):
        return send("/users/access", sid, body={"include_systems": True})[1].get("instruction_visibility")

    readers = {"groups": [dict(RULE, members=[OTHER])], "reader_print": True}
    assert refresh(OPERATOR.sid) is None
    assert call("sop-set-access", **proposal(call, readers))[0] == 200
    assert refresh(OPERATOR.sid) is None  # nothing has matched yet
    publish(call, tags=["Metrology"], folder="Shop / Gages / Bay A")
    limited = refresh(OPERATOR.sid)
    assert limited and len(limited) == 64 and "Shop" not in limited
    assert refresh(OTHER) is None and refresh(ADMIN.sid) is None
    assert call("sop-set-access", **proposal(call, {**readers, "reader_print": False}))[0] == 200
    assert limited != refresh(OPERATOR.sid) and refresh(OTHER) and refresh(ADMIN.sid) is None
    assert call("sop-set-access", **proposal(call, {"groups": []}))[0] == 200
    assert refresh(OPERATOR.sid) is None


def test_existing_approvals_backfill_once_and_runtime_cannot_rewrite_the_policy(lean, policies, policy_instance):  # noqa: F811
    import psycopg

    from book_builder.service.sop_scope import install_sop_rules, verify_sop_rules

    call, enable = lean
    enable("procedures")
    publish(call, tags=["Metrology"], folder="Shop / Gages / Bay A")
    content = procedure(
        procedure_id="HOLD", steps=[visual_content(media=[], link=ID)], translations=[], tags=["Fixture"]
    ).model_dump(mode="json")
    assert save(call, content)[0] == 200
    assert review(call, procedure_id="HOLD")[1]["outcome"] == "approved"
    publish(call, previous="1", tags=["Parts"], folder="Stores")
    assert save(call, procedure(procedure_id="OPEN").model_dump(mode="json"))[0] == 200
    # Only this test-owned, empty-policy database is taken back to the prior shape.
    owner = policies[-1]
    query = "SELECT * FROM companion_service.sop_read_subjects ORDER BY procedure_id,revision"
    expected = owner.execute(query).fetchall()
    assert len(expected) == 3
    owner.execute(
        "DROP TABLE companion_service.sop_read_subjects, "
        "companion_service.sop_read_rules, companion_service.sop_read_schema"
    )
    role = f"pilot_runtime_{policy_instance.instance_id.hex}"
    assert install_sop_rules(owner, role)
    assert not install_sop_rules(owner, role)
    assert owner.execute(query).fetchall() == expected
    with policy_instance.connect() as db:
        verify_sop_rules(db)
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert call("procedure", OPERATOR.sid, procedure_id="HOLD")[0] == 409
    assert call("procedure", OPERATOR.sid, **ID)[0] == 409
    for statement in (
        "UPDATE companion_service.sop_read_rules SET reason='edited'",
        "DELETE FROM companion_service.sop_read_subjects",
        "TRUNCATE companion_service.sop_read_schema",
    ):
        with policy_instance.connect() as db, pytest.raises(psycopg.errors.InsufficientPrivilege):
            db.execute(statement)


def test_only_admin_can_preview_or_change_rules_and_saved_decision_is_bound_to_scope(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    assert call("procedures")[1]["manage_access"]
    assert not call("procedures", OTHER)[1].get("manage_access")
    info = call("sop-access")[1]
    assert info["revision"] == "0" and info["policy"] == {"groups": [], "reader_print": True}
    assert OPERATOR.sid in {entry["sid"] for entry in info["people"]}
    initial = proposal(call)
    for sid in (OTHER, OPERATOR.sid):
        with pytest.raises(Forbidden):
            call("sop-access", sid)
        with pytest.raises(Forbidden):
            call("sop-set-access", sid, **initial)
    publish(call, tags=["Metrology"])
    assert call("sop-set-access", **initial) == (409, {"error": "sop_access_changed"})
    change = proposal(call)
    assert change["reviewed"] != initial["reviewed"]
    diff = {**change, "proposed": {**POLICY, "reader_print": False}}
    assert call("sop-set-access", **diff) == (409, {"error": "sop_access_changed"})
    with pytest.raises(Rejected):
        call("sop-set-access", **(change | {"reason": " "}))
    key = str(uuid4())
    saved = call("sop-set-access", command=key, **change)
    assert saved[0] == 200 and saved[1]["revision"] == "1"
    assert call("sop-set-access", command=key, **change) == saved
    assert call("sop-set-access", **change) == (409, {"error": "sop_access_changed"})
    assert call("sop-access")[1]["reason"] == change["reason"]
    assert call("procedure", OTHER, **ID)[0] == 200
    assert call("procedure", OPERATOR.sid, **ID) == (409, {"error": "lean_missing"})
    assert call("sop-set-access", **proposal(call, {"groups": [], "reader_print": True}))[0] == 200
    assert call("procedure", OPERATOR.sid, **ID)[0] == 200


def test_covered_folder_closes_media_qr_replay_and_approved_parent_without_hiding_other_folders(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    photo, raw = picture()
    bad, bad_raw = picture("orange", role="bad", alt="Overhang")
    stage(call, photo, raw)
    stage(call, bad, bad_raw)
    detail = procedure(
        steps=[visual_content()], translations=[], folder="Shop / Gages / Bay A", tags=["Metrology"]
    ).model_dump(mode="json")
    assert save(call, detail)[0] == 200 and review(call)[1]["outcome"] == "approved"
    for name, target in (("SETUP", ID), ("CELL", {"procedure_id": "SETUP", "revision": "1"}), ("OTHER", None)):
        data = procedure(
            procedure_id=name,
            steps=[visual_content(media=[], link=target)],
            translations=[],
            folder="Shop / Gages 2",
        ).model_dump(mode="json")
        assert save(call, data)[0] == 200
        assert review(call, procedure_id=name)[1]["outcome"] == "approved"
    media = dict(**ID, sha256=photo["sha256"])
    key = str(uuid4())
    feedback = dict(
        **ID,
        expected_current="1",
        job="J4",
        operation="Check",
        language="en",
        action="feedback",
        step=1,
        note="Please show the blue edge again.",
    )
    assert call("record-procedure", OPERATOR.sid, command=key, **feedback)[0] == 200
    assert call("sop-media", OPERATOR.sid, **media)[0] == 200
    directory = dict(directory=True, show="approved")
    codes = call("procedures", OPERATOR.sid, **directory)[1]["folder_codes"]
    code = next(k for k, folder in codes.items() if folder == "Shop / Gages")
    limited = dict(
        reader_print=True,
        groups=[
            {**RULE, "folders": ["shop / GAGES"], "tags": [], "members": [OTHER]},
        ],
    )
    preview = call("sop-access", proposed=limited)[1]["preview"]
    assert preview["restricted"] == 3
    assert call("sop-set-access", **proposal(call, limited))[0] == 200
    response = call("procedures", OPERATOR.sid, label_code=code, **directory)[1]
    assert [item["procedure_id"] for item in response["items"]] == ["OTHER"]
    assert not response.get("label_grid") and code not in response["folder_codes"]
    assert not call("procedures", OPERATOR.sid, thumbnails=True, search="metrology")[1]["items"]
    for path, body in (
        ("procedure", ID),
        ("procedure", {"procedure_id": "SETUP"}),
        ("sop-media", media),
        ("sop-word", WORD),
        ("record-procedure", {"command": key, **feedback}),
    ):
        assert call(path, OPERATOR.sid, **body) == (409, {"error": "lean_missing"})
    assert call("procedure", OTHER, **ID)[0] == 200
    assert call("sop-media", OTHER, **media)[0] == 200
    assert call("sop-word", OTHER, **WORD)[0] == 200
    assert len(call("procedures", OTHER, **directory)[1]["items"]) == 4
    assert save(call, detail | {"folder": "Public", "tags": []}, "1")[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "approved"
    for revision in ("1", "2"):
        assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision=revision)[0] == 409


def test_signed_history_proof_and_issue_commands_obey_the_current_numbered_step(lean, users, operations):  # noqa: F811
    from pilot_tests.test_dispatch import release_body

    call, enable = lean
    send, _, _ = users
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    enable("dispatch", members=[OTHER])
    publish(call, operation="Inspect")
    release = release_body(send, operations, reference="Signed history", steps=2)
    first, second = release["route"]["operations"]
    first.update(name="Inspect", worker_sids=[OPERATOR.sid])
    second.update(name="Inspect", worker_sids=[OTHER])
    status, released = send("/dispatch/release", body=release, command_id=str(uuid4()))
    assert status == 200
    work = dict(**ID, expected_current="1", language="en", operation="Inspect")
    scoped = dict(**work, job=released["job_id"], operation_id=1)
    proof, raw = picture("green", role="show", alt="Bent corner")
    stage(call, proof, raw, OPERATOR.sid, "evidence")
    run = dict(
        **scoped,
        action="run",
        note="Set aside",
        answers=[dict(step=1, value="pass", evidence=proof), dict(step=2, value="14.01")],
    )
    held = call("record-procedure", OPERATOR.sid, **run)[1]
    assert held["outcome"] == "held"
    record = dict(**ID, record_id=held["reference"])
    media = dict(**record, sha256=proof["sha256"])
    assign = dict(**record, assignee=ADMIN.sid, expected_version="0", command=str(uuid4()))
    resolve = dict(**record, resolution="Replaced and checked.", command=str(uuid4()))
    log = dict(procedure_id=ID["procedure_id"])
    assert call("procedure-log", OTHER, **log)[1]["entries"] == []
    assert call("procedures", OTHER)[1]["items"][0]["open_issues"] == 0
    assert call("procedures", OTHER, show="issues")[1]["items"] == []
    assert call("sop-media", OTHER, **media) == (409, {"error": "lean_missing"})
    assert call("sop-assign", OTHER, **assign) == (409, {"error": "lean_missing"})
    assert call("resolve-record", OTHER, **resolve) == (409, {"error": "lean_missing"})
    assert call("procedures", OPERATOR.sid, show="issues")[1]["items"][0]["open_issues"] == 1
    assert call("sop-media", OPERATOR.sid, **media)[0] == 200
    assigned = call("sop-assign", OPERATOR.sid, **assign)
    resolved = call("resolve-record", OPERATOR.sid, **resolve)
    assert assigned[0] == resolved[0] == 200
    enable("dispatch", off=True)
    assert call("sop-assign", OPERATOR.sid, **assign) == (409, {"error": "lean_missing"})
    assert call("resolve-record", OPERATOR.sid, **resolve) == (409, {"error": "lean_missing"})
    assert call("sop-media", **media)[0] == 409
    assert call("procedure-log", **log)[1]["entries"] == []
    assert call("record-procedure", **work, job="J4", action="feedback", note="Check this")[0] == 200
    assert len(call("procedure-log", **log)[1]["entries"]) == 1
    enable("dispatch")
    assert call("sop-assign", OPERATOR.sid, **assign) == assigned
    assert call("resolve-record", OPERATOR.sid, **resolve) == resolved


def test_overlapping_rules_print_access_and_tasks_remain_authorized(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call, operation="Inspect", tags=["Metrology", "Internal"])
    plan = dict(
        **ID,
        worker_sid=OPERATOR.sid,
        station="Bay 4",
        schedule=dict(first_on=datetime.now(UTC).date().isoformat(), due_time="23:55", zone="UTC"),
        instruction="Check one clip.",
    )
    at = link(call, plan)
    assert call("task-detail", OPERATOR.sid, **at)[0] == 200
    one = {"reader_print": False, "groups": [{**RULE, "members": [OPERATOR.sid]}]}
    assert call("sop-set-access", **proposal(call, one))[0] == 200
    assert call("procedure", OPERATOR.sid, **ID)[1]["reader_print"] is False
    assert call("sop-word", OPERATOR.sid, **WORD)[0] == 409
    assert call("sop-word", **WORD)[0] == 200
    assert call("task-detail", OPERATOR.sid, **at)[0] == 200
    assert call("task-detail", **at)[1]["item"]["worker_enabled"]
    two = {
        "reader_print": True,
        "groups": [*one["groups"], dict(name="Other shift", tags=["internal"], members=[OTHER], folders=[])],
    }
    assert call("sop-set-access", **proposal(call, two))[0] == 200
    assert call("task-board", OPERATOR.sid, view="all")[1]["counts"]["all"] == 0
    board = call("task-board", view="all")[1]
    assert board["counts"]["all"] == 1
    assert not board["items"][0]["worker_enabled"]
    assert not call("task-detail", **at)[1]["item"]["worker_enabled"]
    assert call("task-detail", OPERATOR.sid, **at)[0] == 409
    assert call("task-start", OPERATOR.sid, **begin(at))[0] == 409
    assert call("task-assign", **(plan | {"worker_sid": OTHER}))[0] == 409
    assert call("procedure", OTHER, **ID)[0] == 409
    enable("procedures", supervisors=[OPERATOR.sid], members=[OTHER])
    assert call("task-detail", OPERATOR.sid, **at)[0] == 200
    assert call("task-detail", **at)[1]["item"]["worker_enabled"]
    assert call("sop-word", OPERATOR.sid, **WORD)[0] == 200
