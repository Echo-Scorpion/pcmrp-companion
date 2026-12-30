"""Typed operations keep compatibility and authorization at the service seam."""

import json
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.admission import BoundRequest, PilotAdmission, Rejected
from book_builder.pilot.api import PolicyOperations
from book_builder.pilot.policy import Actor, PolicyService
from pilot_tests.test_service_admission import signed_request, signing_key  # noqa: F401


def test_previous_and_current_contract_share_retained_command_outcome(policy_instance, signing_key):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    operations = PolicyOperations(admission, PolicyService(policy_instance))
    command = str(uuid4())
    request = BoundRequest(
        "POST", "/policy", b'{"expected_revision":"1","days":16}', "application/json", "pilot-v1", "", command
    )
    status, first = operations.execute(signed_request(signing_key, admission, request), request)
    assert status == 200
    assert first == {
        "contract": "pilot-v1",
        "status": "applied",
        "policy": {"classification": "PILOT_FAB", "days": 16, "revision": "2", "cursor": "1"},
    }
    current = BoundRequest("POST", "/policy", request.body, "application/json", "pilot-v2", "", command)
    status, second = operations.execute(signed_request(signing_key, admission, current), current)
    assert status == 200
    assert second == {
        **first,
        "contract": "pilot-v2",
        "instance_label": "Isolated policy trial",
        "context": {"instance_id": str(policy_instance.instance_id), "actor_sid": "S-1-5-21-1-2-3-1001"},
    }
    changed = BoundRequest(
        "POST", "/policy", b'{"expected_revision":"1","days":17}', "application/json", "pilot-v2", "", command
    )
    status, conflict = operations.execute(signed_request(signing_key, admission, changed), changed)
    assert status == 409 and conflict["status"] == "changed_command"


@pytest.mark.parametrize(
    "body",
    [
        b'{"expected_revision":"1","days":"16"}',
        b'{"expected_revision":1,"days":16}',
        b'{"expected_revision":"1","days":true}',
        b'{"expected_revision":"01","days":16}',
        b'{"expected_revision":"1","days":16,"days":17}',
        b'{"expected_revision":"1","days":16,"role":"Administrator"}',
    ],
)
def test_invalid_json_cannot_change_policy(policy_instance, signing_key, body):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    service = PolicyService(policy_instance)
    operations = PolicyOperations(admission, service)
    request = BoundRequest("POST", "/policy", body, "application/json", "pilot-v1", "", str(uuid4()))
    with pytest.raises(Rejected, match="request_json"):
        operations.execute(signed_request(signing_key, admission, request), request)
    assert service.read(Actor("S-1-5-21-1-2-3-1001", uuid4())).revision == 1


def test_openapi_comes_from_the_runtime_models():
    from book_builder.pilot.api import openapi

    specification = openapi()
    artifact = Path(__file__).parents[2] / "contracts/pilot/openapi.json"
    assert json.loads(artifact.read_text(encoding="utf-8")) == specification
    assert specification["openapi"] == "3.1.0"
    assert specification["paths"]["/policy"]["post"]["operationId"] == "changePolicy"
    models = specification["components"]["schemas"]
    assert models["ChangePolicy"]["additionalProperties"] is False
    assert models["ChangePolicy"]["properties"]["days"]["maximum"] == 3650
    assert models["PolicyView"]["properties"]["revision"]["type"] == "string"
    assert "password" not in json.dumps(specification)


@pytest.mark.parametrize("changed", ["actor_sid", "instance_id"])
def test_recovery_context_cannot_select_an_actor_or_another_instance(policy_instance, signing_key, changed):  # noqa: F811
    from book_builder.pilot.api import ContextChanged

    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    service = PolicyService(policy_instance)
    operations = PolicyOperations(admission, service)
    read = BoundRequest("GET", "/policy", b"", "", "pilot-v2", "")
    _, response = operations.execute(signed_request(signing_key, admission, read), read)
    context = response["context"]
    assert context == {"instance_id": str(policy_instance.instance_id), "actor_sid": "S-1-5-21-1-2-3-1001"}
    original = dict(context)
    context[changed] = str(uuid4()) if changed == "instance_id" else "S-1-5-21-1-2-3-1002"
    identity = str(uuid4())
    body = {"days": 16, "expected_revision": "1", "expected_context": context}
    request = BoundRequest("POST", "/policy", json.dumps(body).encode(), "application/json", "pilot-v2", "", identity)
    with pytest.raises(ContextChanged):
        operations.execute(signed_request(signing_key, admission, request), request)
    assert service.read(Actor(original["actor_sid"], uuid4())).revision == 1
    assert service.audit(Actor(original["actor_sid"], uuid4())) == ()
    body["expected_context"] = original
    request = BoundRequest("POST", "/policy", json.dumps(body).encode(), "application/json", "pilot-v2", "", identity)
    status, applied = operations.execute(signed_request(signing_key, admission, request), request)
    assert status == 200 and applied["policy"]["revision"] == "2"
