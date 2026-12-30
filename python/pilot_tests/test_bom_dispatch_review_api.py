"""Exercise two identically named routing steps on an isolated, signed Dispatch release."""

import json
from uuid import uuid4

import pytest

from book_builder.service.bom_workspace_values import WorkspaceReadResponse
from pilot_tests.test_bom_occurrence_review import review, selected
from pilot_tests.test_bom_workspace import workspace as workspace
from pilot_tests.test_engineering_bom import change, detail
from pilot_tests.test_engineering_bom import engineering as engineering
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations as operations
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER
from pilot_tests.test_service_users import users as users
from pilot_tests.test_source_publication import store  # noqa: F401


def test_employee_can_link_only_a_matching_dispatched_operation(users, operations, engineering, workspace):
    dispatch = pytest.importorskip("pilot_tests.test_dispatch", reason="Dispatch is integrated separately")
    send, save, _ = users
    save()
    root = detail(engineering, "UTLN-TEST")
    scope = selected(root, root["source_lines"][0])
    as_of = "2026-10-15"
    assert not review(workspace, scope, as_of).routing_options
    assert dispatch.configure(send, operations, members=[OPERATOR.sid, OTHER])[0] == 200
    body = dispatch.release_body(send, operations, steps=3)
    body["route"]["operations"][0]["line_ids"] = []
    code, receipt = send("/dispatch/release", body=body, command_id=str(uuid4()))
    assert code == 200, receipt
    job_id = receipt["job_id"]
    original = send("/dispatch/job", body={"job_id": job_id})[1]
    available = review(workspace, scope, as_of)
    assert [(r.name, r.operation_id, r.work_center) for r in available.routing_options] == [
        ("Inspect", 2, "Station 2"),
        ("Inspect", 3, "Station 3"),
    ]
    binding = dict(
        scope=scope,
        expected_scope=available.scope_hash,
        operation="Inspect",
        instruction_id="QC-9",
        instruction_version="A",
        fallback="Verify left-hole spacing",
        reason="Use the gauge",
    )
    route = available.routing_options[1].model_dump(mode="json")
    for wrong in ({"operation_id": 1}, {"work_center": "Station 2"}, {"routing_fingerprint": "0" * 64}):
        assert workspace("link_instruction", write=True, **binding, routing=route | wrong)[0] == 409
    code, saved = workspace("link_instruction", write=True, **binding, routing=route)
    assert code == 200, saved

    def checked(action, sid, **query):
        status, response = workspace(action, sid=sid, **query)
        assert status == 200, response
        return WorkspaceReadResponse.model_validate_json(json.dumps(response)).result

    basis = {key: scope[key] for key in ("parent_part_number", "source_revision", "source_fingerprint", "revision")}
    assigned = checked("operation_sheet", OPERATOR.sid, **basis, as_of=as_of)
    (instruction,) = (row.instruction for row in assigned.rows)
    assert instruction.routing.job_id == job_id and instruction.routing.operation_id == 3
    assert instruction.routing.routing_revision == "SHOP-1" and instruction.routing.work_center == "Station 3"
    assert not checked("operation_sheet", OTHER, **basis, as_of=as_of).rows
    hidden = checked("occurrence_review", OTHER, scope=scope, as_of=as_of)
    assert not hidden.instructions and not hidden.history and not hidden.routing_options
    assert job_id not in hidden.model_dump_json()
    assert detail(engineering, "UTLN-TEST") == root
    untouched = send("/dispatch/job", body={"job_id": job_id})[1]
    assert untouched["source"] == original["source"] and untouched["version"] == original["version"]
    correction = change(root)
    correction["lines"][0]["reference"] = "New approved gauge before drilling"
    assert engineering("save", correction)[0] == 200
    request = basis | {"revision": 1, "effective_date": as_of, "release_id": job_id}
    production = checked("production_review", OPERATOR.sid, **request)
    (released,) = production.rows
    assert released.stage == "released" and released.preparation_id is None
    assert released.release_id == job_id and released.captured_revision == (original["source"]["revision"] or None)
    (linked,) = released.operation_links
    assert linked.instruction == instruction and linked.path == assigned.rows[0].path
    assert released.changes[0].before.reference == original["source"]["components"][0]["instruction"]
    assert released.changes[0].after.reference == "New approved gauge before drilling"
    assert not checked("production_review", OTHER, **request).rows
    assert dispatch.configure(send, operations, mode="off", expected_revision="1", members=[])[0] == 200
    assert not checked("production_review", OPERATOR.sid, **request).rows
    assert not review(workspace, scope, as_of).instructions
    assert workspace("link_instruction", write=True, **binding, routing=route)[0] == 409
