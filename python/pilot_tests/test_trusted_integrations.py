"""Signed service contracts for the Windows client's example changes and reviewed revisions."""

import json
from datetime import date, timedelta
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import TARGET, lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def sample(name):
    path = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations/examples.json"
    example = json.loads(path.read_text(encoding="utf-8"))[name]
    assert example["action"] == name
    return example["fields"]


def save_once(call, route, command, outcome, reference, **body):
    with pytest.raises(Forbidden):
        call(route, OPERATOR.sid, **body)
    status, receipt = call(route, command=command, **body)
    assert status == 200 and receipt["outcome"] == outcome and receipt["reference"] == reference, receipt
    assert call(route, command=command, **body) == (status, receipt)
    return receipt["revision"]


def test_first_proposal_stays_in_review_and_cannot_be_rewritten_by_retry(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    fields = sample("procedure")
    command = str(uuid4())
    key = fields["procedure_id"]
    body = dict(
        expected_revision="0",
        expected_status=None,
        expect_no_holds=True,
        approvers=fields.pop("approvers"),
        content=dict(**fields, requires_reverification=True, signoffs=1),
    )
    assert save_once(call, "save-procedure", command, "draft", key, **body) == "1"
    assert not call("procedures", OPERATOR.sid, show="approved", search=key, offset=0)[1]["items"]
    body["content"]["title"] = "Changed after review"
    assert call("save-procedure", command=command, **body)[0] == 409
    detail = call("procedure", procedure_id=key, revision="1", check_library_holds=True)[1]
    assert detail["selected"]["status"] == "draft" and detail["current"] is None
    assert detail["content"]["title"] == fields["title"]


def test_profile_creates_no_sign_in_and_observation_requires_a_live_approved_revision(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    enable("procedures")
    profile = sample("profile")
    people = [dict(**profile, expected_version="0")]
    assert save_once(call, "skills-people", str(uuid4()), "saved", "1 training record(s)", people=people) == "1"
    (person,) = call("skills-roster")[1]["people"]
    assert person["employee_id"] == profile["employee_id"] and not person.get("account_sid")
    fields = sample("observation")
    # The practice version, date and procedure in Settings are examples. Use the
    # actual reviewed target and reference from this isolated fixture.
    revision = publish(call)
    target = TARGET | profile | {"skill_id": fields["skill_id"], "level": fields["level"]}
    assert call("save-target", expected_version="0", target=target)[0] == 200
    result = call("skills", search=profile["employee_id"], offset=0)[1]
    (row,) = result["items"]
    assessment = dict(
        kind="observed",
        level=fields["level"],
        assessed_on=result["today"],
        expires_on=None,
        evidence=fields["evidence"],
        trainer=fields["trainer"],
        procedure_id=target["procedure_id"],
        procedure_revision=revision,
    )
    subject = dict(employee_id=profile["employee_id"], skill_id=fields["skill_id"])
    reference = f"{subject['employee_id']}/{subject['skill_id']}"
    version = save_once(
        call,
        "assess",
        str(uuid4()),
        "assessed",
        reference,
        **subject,
        expected_version=row["version"],
        assessment=assessment,
    )
    assert version == "2"
    publish(call, revision)
    assert call("assess", **subject, expected_version=version, assessment=assessment)[0] == 409
    assert call("skills")[1]["items"][0]["version"] == version


def test_card_submission_cannot_publish_on_a_changed_policy_or_leak_to_the_floor(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    fields = sample("kanban")
    note = fields.pop("note")
    fields.pop("expected_policy")
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200
    criteria = dict(card_ids=[fields["card_id"]], summary_only=True)
    access = call("cards", **criteria)[1]["access"]
    assert access["policy"]["approval_required"]
    body = dict(rows=[{"expected_version": "0", "card": fields}], note=note, expected_policy=access["revision"])
    command = str(uuid4())
    save_once(call, "save-cards", command, "kanban_submitted", fields["card_id"], **body)
    assert not call("cards", OPERATOR.sid, **criteria)[1]["items"]
    (entry,) = call("kanban-desk", view="pending")[1]["submissions"]
    assert entry["card"]["card_id"] == fields["card_id"]
    assert call("kanban-settings", expected_revision=access["revision"], policy={"approval_required": False})[0] == 200
    fields["card_id"] = "DEMO-OTHER"
    assert call("save-cards", **body) == (409, {"error": "kanban_policy"})
    assert not call("cards", OPERATOR.sid, summary_only=True)[1]["items"]


def revision_sample(name):
    folder = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations"
    return json.loads((folder / "revisionExamples.json").read_text(encoding="utf-8"))[name]["fields"]


def test_reviewed_step_revision_keeps_the_released_text_and_its_required_reviewer(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    fields = sample("procedure")
    fields.pop("approvers")
    initial = dict(**fields, requires_reverification=False, signoffs=1)
    key = fields["procedure_id"]
    assert (
        call("save-procedure", expected_revision="0", expected_status=None, content=initial, approvers=[OTHER])[0]
        == 200
    )
    review = dict(procedure_id=key, decision="approve", reviewed_languages=["en"], note="Reviewed sample step")
    assert call("review-procedure", OTHER, revision="1", **review)[1]["outcome"] == "approved"
    original = call("procedure", procedure_id=key, revision="1", check_library_holds=True)[1]
    assert not original["held"] and original["current"] == original["latest"]
    next_step = revision_sample("procedure")
    update = original["content"] | {"requires_reverification": True, "revision_note": next_step["revision_note"]}
    step = update["steps"][next_step["step"] - 1]
    update["steps"] = [step | {"instruction": next_step["instruction"], "expected": next_step["expected"]}]
    body = dict(
        expected_revision=original["selected"]["revision"],
        expected_status="approved",
        expect_no_holds=True,
        approvers=[person["sid"] for person in original["approvers"]],
        content=update,
    )
    assert body["approvers"] == [OTHER]
    assert save_once(call, "save-procedure", str(uuid4()), "draft", key, **body) == "2"
    assert call("save-procedure", **body)[0] == 409
    released = call("procedure", OPERATOR.sid, procedure_id=key)[1]
    assert released["selected"]["revision"] == "1"
    assert released["content"]["steps"][0]["instruction"] == step["instruction"]
    draft = call("procedure", procedure_id=key, revision="2", check_library_holds=True)[1]
    assert draft["selected"]["status"] == "draft" and draft["content"]["tags"] == initial["tags"]
    assert draft["content"]["steps"][0]["warning"] == step["warning"]
    assert draft["content"]["steps"][0]["instruction"] == next_step["instruction"]
    assert [person["sid"] for person in draft["approvers"]] == [OTHER]
    assert call("review-procedure", OTHER, revision="2", **review)[1]["outcome"] == "approved"
    assert call("procedure", OPERATOR.sid, procedure_id=key)[1]["selected"]["revision"] == "2"


def test_unlinked_profile_edit_and_archive_restore_preserve_clock_number_without_granting_access(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    new = dict(**sample("profile"), expected_version="0", details={"clock_number": "0005", "department": "Bench"})
    assert call("skills-people", people=[new])[0] == 200
    update = revision_sample("profile")
    for number, archived in enumerate((False, True, False), start=1):
        (old,) = call("skills-roster")[1]["people"]
        assert old["account_sid"] is None and not old["active_access"]
        assert old["version"] == str(number)
        change = update | {"expected_version": old["version"], "archived": archived}
        assert save_once(call, "skills-people", str(uuid4()), "saved", "1 training record(s)", people=[change]) == str(
            number + 1
        )
        assert call("skills-people", people=[change])[0] == 409
        (current,) = call("skills-roster")[1]["people"]
        assert current["details"]["clock_number"] == "0005" and current["details"]["department"] == "Bench"
        assert current["shift"] == "Night" and current["archived"] == archived
        assert not current["active_access"] and current["account_sid"] is None


def test_card_revision_and_retirement_wait_for_independent_approval_and_reject_stale_writes(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    initial = sample("kanban")
    initial.pop("note")
    initial.pop("expected_policy")
    initial["second_bin"] = "Rack B"
    assert call("save-cards", rows=[dict(expected_version="0", card=initial)])[0] == 200
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200
    query = dict(card_ids=[initial["card_id"]], show="all", summary_only=False)
    update = revision_sample("kanban")
    for number, retired in enumerate((False, True, False), start=1):
        page = call("cards", **query)[1]
        (old,) = page["items"]
        assert old["version"] == str(number) and not old["pending"] and not old["has_supplier"]
        current = old["card"]
        proposed = current | {k: update[k] for k in ("area", "bin", "trigger", "refill")} | {"retired": retired}
        body = dict(
            rows=[dict(expected_version=old["version"], card=proposed)],
            expected_policy=page["access"]["revision"],
            note=update["note"],
        )
        submission = save_once(call, "save-cards", str(uuid4()), "kanban_submitted", initial["card_id"], **body)
        assert call("cards", **query)[1]["items"][0]["card"] == current
        review = dict(submission=submission, decision="approve", note="Confirmed both bins")
        assert call("kanban-review", **review)[0] == 409
        assert call("kanban-review", OTHER, **review)[1]["outcome"] == "kanban_approved"
        assert call("save-cards", **body)[0] == 409
        (saved,) = call("cards", **query)[1]["items"]
        assert saved["card"]["second_bin"] == "Rack B" and saved["card"]["refill"] == "12"
        assert saved["card"]["design"] == current["design"] and saved["card"]["retired"] == retired
        assert bool(call("cards", OPERATOR.sid, card_ids=[initial["card_id"]])[1]["items"]) is not retired


def course_sample(name):
    folder = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations"
    return json.loads((folder / "courseExamples.json").read_text(encoding="utf-8"))[name]["fields"]


def course_setup(call):
    initial = course_sample("create")
    course_id = initial["course_id"]
    assert (
        save_once(call, "skills-course", str(uuid4()), "saved", course_id, course=initial, expected_version="0") == "1"
    )
    original = call("skills-courses", course_id=course_id)[1]["selected"]
    changes = course_sample("edit")
    course = original["course"] | {name: changes[name] for name in ("title", "description", "minutes")}
    first, quiz = course["sections"][0]["items"]
    (change,) = changes["materials"]
    assert change["skill_id"] == first["skill_id"]
    first["material"] = change["material"]
    body = dict(expected_version=changes["expected_version"], course=course)
    assert save_once(call, "skills-course", str(uuid4()), "saved", course_id, **body) == "2"
    assert call("skills-course", **body)[0] == 409
    latest = call("skills-courses", course_id=course_id)[1]
    assert latest["selected"]["course"] == course
    assert quiz["questions"][0]["correct"] == 0 and not course["show_failures"]
    assert latest["catalog"][0]["skill_ids"] == [first["skill_id"], quiz["skill_id"]]
    return latest


def test_course_and_item_examples_are_supervised_and_restore_preserves_the_exact_edition(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    catalog = course_setup(call)
    current = catalog["selected"]["course"]
    key = current["course_id"]
    query = dict(training_items=True, search="Mark", offset=0)
    for route, fields in [("skills-courses", dict(course_id=key)), ("skills-matrices", query)]:
        with pytest.raises(Forbidden):
            call(route, OPERATOR.sid, **fields)
    items = call("skills-matrices", **query)[1]["training_items"]
    assert {item["skill_id"] for item in items} == {"DEMO-ALIGN", "DEMO-COLOUR"}
    assert all(item["revision"] == "2" and item["active_targets"] == 0 for item in items)
    assert "correct" not in str(items)
    status = course_sample("archive")
    for version, archived in enumerate((status["archived"], False), 2):
        changed = current | {"archived": archived}
        assert save_once(
            call, "skills-course", str(uuid4()), "saved", key, course=changed, expected_version=str(version)
        ) == str(version + 1)
        assert call("skills-courses", course_id=key)[1]["selected"]["course"] == changed
        assert bool(call("skills-matrices", **query)[1]["training_items"]) is not archived
        if archived:
            assert call("skills-plan", **(course_sample("assign") | {"revision": str(version + 1)}))[0] == 409


def test_course_assignment_example_binds_the_preview_and_retries_one_assignment_without_a_pass(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    catalog = course_setup(call)
    profile = sample("profile")
    assert call("skills-people", people=[profile | {"expected_version": "0"}])[0] == 200
    today = date.fromisoformat(catalog["today"])
    plan = course_sample("assign") | dict(planned_on=today.isoformat(), due_on=(today + timedelta(days=3)).isoformat())
    assert call("skills-plan", **plan)[1]["problems"]  # No linked sign-in.
    plan["station_pass"] = True
    with pytest.raises(Forbidden):
        call("skills-plan", OPERATOR.sid, **plan)
    original = call("skills-plan", **plan)[1]
    assert not original["problems"] and len(original["targets"]) == 2
    assert call("skills-people", people=[profile | {"expected_version": "1", "shift": "Night"}])[0] == 200
    assert call("skills-assign", preview=original["preview"], **plan)[0] == 409
    assert not call("skills-queue")[1]["assignments"]
    fresh = call("skills-plan", **plan)[1]
    assert all(row["target"]["shift"] == "Night" for row in fresh["targets"])
    body = plan | {"preview": fresh["preview"]}
    with pytest.raises(Forbidden):
        call("skills-assign", OPERATOR.sid, **body)
    command = str(uuid4())
    result = call("skills-assign", command=command, **body)
    assert result[0] == 200 and result[1]["outcome"] == "saved" and result[1]["revision"] == "2"
    assert call("skills-assign", command=command, **body) == result
    assert call("skills-assign", **body)[0] == 409
    (assigned,) = call("skills-queue", course_id=plan["course_id"])[1]["assignments"]
    assert assigned["code"] == result[1]["reference"] and len(assigned["code"]) == 12
    assert assigned["planned_on"] == plan["planned_on"] and assigned["revision"] == "2"
    assert assigned["station_pass"] and assigned["done"] == 0 and assigned["total"] == 2
    assert len(call("skills")[1]["items"]) == 2
    assert (
        call("skills-course", expected_version="2", course=catalog["selected"]["course"] | {"archived": True})[0] == 200
    )
    assert call("skills-queue", course_id=plan["course_id"])[1]["assignments"] == [assigned]


def test_structure_examples_need_approval_and_signed_history_distinguishes_a_read_from_a_run(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    enable("skills")
    folder = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations"
    examples = json.loads((folder / "stepExamples.json").read_text(encoding="utf-8"))
    key = "DEMO-CHECK"
    initial = sample("procedure")
    initial.pop("approvers")
    initial["steps"] = [
        {"title": "Practice marks", "instruction": "Locate the two marks.", "expected": "Two marks visible."}
    ]
    assert (
        call(
            "save-procedure",
            content=initial | {"requires_reverification": True},
            approvers=[OTHER],
            expected_revision="0",
            expected_status=None,
        )[0]
        == 200
    )
    review = dict(procedure_id=key, decision="approve", reviewed_languages=["en"], note="Checked the practice steps")
    assert call("review-procedure", OTHER, revision="1", **review)[1]["outcome"] == "approved"
    for previous, name in enumerate(("insert", "move", "remove"), 1):
        proposal = examples[name]["fields"]
        action = proposal["edit"]
        current = call("procedure", procedure_id=key, revision=str(previous), check_library_holds=True)[1]
        revised = current["content"] | {"revision_note": proposal["revision_note"], "requires_reverification": True}
        steps = revised["steps"]
        if name == "insert":
            steps.insert(action["position"] - 1, action["step"])
        elif name == "move":
            steps.insert(action["to"] - 1, steps.pop(action["from"] - 1))
        else:
            steps.pop(action["position"] - 1)
        version = save_once(
            call,
            "save-procedure",
            str(uuid4()),
            "draft",
            key,
            expected_revision=str(previous),
            expected_status="approved",
            expect_no_holds=True,
            approvers=[p["sid"] for p in current["approvers"]],
            content=revised,
        )
        (pending,) = call("procedures", show="pending", search=key, offset=0)[1]["items"]
        assert pending["revision"] == version and pending["status"] == "draft"
        assert call("procedure", OPERATOR.sid, procedure_id=key)[1]["selected"]["revision"] == str(previous)
        assert call("review-procedure", OTHER, revision=version, **review)[1]["outcome"] == "approved"
    released = call("procedure", procedure_id=key, history_offset=0)[1]
    assert [row["revision"] for row in released["history"]] == ["4", "3", "2", "1"]
    assert released["content"]["steps"][0]["title"] == "Compare marks"
    assert call("save-target", expected_version="0", target=TARGET | {"procedure_id": key})[0] == 200
    (linked,) = call("skills-report", procedure_id=key)[1]["targets"]
    assert linked["target"]["procedure_id"] == key and linked["current_revision"] == "4"
    assert (
        call(
            "record-procedure",
            OPERATOR.sid,
            procedure_id=key,
            revision="4",
            expected_current="4",
            action="read",
            language="en",
        )[0]
        == 200
    )
    scope = dict(procedure_id=key, full_history=True)
    with pytest.raises(Forbidden):
        call("sop-insights", OPERATOR.sid, **scope)
    activity = call("sop-insights", page={"source": "records", "offset": 0}, **scope)[1]
    assert not activity["dates"] and activity["start_date"] == "2000-01-01"
    (record,) = activity["records"]
    assert record["action"] == "read" and "audit" not in record
    (detail,) = call("sop-insights", audit_ids=[record["record_id"]], **scope)[1]["records"]
    assert detail["action"] == "read" and not detail["audit"]["passed"]
