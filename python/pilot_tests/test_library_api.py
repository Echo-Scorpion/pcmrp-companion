"""Signed library contracts cross the actual service and HTTP boundaries."""

import asyncio
import base64
import json
from uuid import UUID

import pytest
from pilot_tests import test_inventory_admission as admission_fixtures
from pilot_tests import test_inventory_api as api_fixtures
from pilot_tests import test_inventory_gateway as gateway_fixtures
from pilot_tests import test_service_library_reads as read_fixtures
from pilot_tests.test_inventory_http import request
from pilot_tests.test_policy_http import exchange, scope_for
from tests.test_source_generation import INSTANCE

from book_builder.bridge_assertions import Rejected
from book_builder.bridge_runtime import loopback_https
from book_builder.service.api import InventoryOperations
from book_builder.service.http import InventoryBackend
from book_builder.service.store import Forbidden

store = read_fixtures.store
policies = read_fixtures.policies
attempt = read_fixtures.attempt
completed_attempt = read_fixtures.completed_attempt
publications = read_fixtures.publications
library = read_fixtures.library
admitted = admission_fixtures.admitted
signing_key = admission_fixtures.signing_key
framework_signer = gateway_fixtures.framework_signer
unconfigured_operations = api_fixtures.operations


@pytest.fixture
def operations(admitted, library, publications, policies, policy_instance, signing_key):
    _, sources, root, _ = policies
    sources.publish(api_fixtures.generation(root, stock=-2), expected_generation=None)
    with policy_instance.pooled() as database:
        value = InventoryOperations(
            signing_key.public_key(),
            database,
            generations=root,
            source_instance=UUID(INSTANCE),
            library_publications=publications,
        )
        try:
            yield value
        finally:
            value.close()


def test_signed_status_page_and_content_keep_context_and_original_bytes(operations, signing_key, library):
    _, generation, selection, _ = library
    _, status = api_fixtures.call(operations, signing_key, "/library/status", {})
    assert status == {
        "contract": "companion-v1",
        "context": api_fixtures.context(operations),
        "configured": True,
        **selection,
        "observed_at": generation.metadata()["observedAtUtc"],
    }
    _, page = api_fixtures.call(operations, signing_key, "/library/query", selection)
    item = page["items"][0]
    assert page["context"] == status["context"] and page["total"] == 1
    _, chunk = api_fixtures.call(
        operations,
        signing_key,
        "/library/content",
        {
            **selection,
            "item_id": item["item_id"],
            "sha256": item["sha256"],
        },
    )
    assert chunk["context"] == status["context"] and chunk["generation_id"] == page["generation_id"]
    assert base64.b64decode(chunk["data_base64"], validate=True) == generation.read_pdf(item["item_id"])


def test_signed_library_routes_refuse_server_paths_and_disabled_actor(operations, signing_key, library):
    _, _, selection, owner = library
    for path, body in (
        ("/library/status", {"root": "C:/unrelated"}),
        ("/library/query", {**selection, "path": "../unrelated"}),
        ("/library/content", {**selection, "item_id": "one", "sha256": "0" * 64, "offset": 1}),
    ):
        with pytest.raises(Rejected, match="request_json"):
            api_fixtures.call(operations, signing_key, path, body)
    owner.execute("UPDATE companion_service.principals SET enabled=false")
    with pytest.raises(Forbidden):
        api_fixtures.call(operations, signing_key, "/library/status", {})


def test_unconfigured_library_status_is_explicit_without_changing_inventory(unconfigured_operations, signing_key):
    _, status = api_fixtures.call(unconfigured_operations, signing_key, "/library/status", {})
    assert status["configured"] is False
    assert status["resource_id"] is status["generation_id"] is status["observed_at"] is None
    _, inventory = api_fixtures.call(unconfigured_operations, signing_key, "/inventory/query", {})
    assert inventory["contract"] == "companion-v1" and inventory["result"]["items"]


def test_http_missing_original_is_unavailable_without_path_disclosure(operations, signing_key, library):
    _, generation, selection, _ = library
    record = generation.metadata()["files"][0]
    body = json.dumps({**selection, "item_id": record["itemId"], "sha256": record["artifact"]["sha256"]}).encode()
    (generation.directory / record["storageKey"]).unlink()
    app = InventoryBackend(operations, "127.0.0.1:18446")

    async def exercise():
        value = request("/library/content", body)
        scope = scope_for(value, admission_fixtures.sign(signing_key, operations.admission, value))
        assert await exchange(app, scope, body) == (503, {"error": "unavailable"})

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_framework_https_library_content_preserves_original(operations, framework_signer, library, tmp_path):
    _, generation, selection, _ = library
    gateway_fixtures.tls(tmp_path)
    applications = []

    def create(authority):
        app = InventoryBackend(operations, authority)
        applications.append(app)
        return app

    async def exercise():
        try:
            async with loopback_https(create, tmp_path, 0) as listener:

                async def send(path, value):
                    result = await asyncio.to_thread(
                        framework_signer,
                        request(path, json.dumps(value).encode()),
                        operations.admission.audience,
                        surface="service",
                        binary=True,
                        endpoint=listener.endpoint,
                        certificate_sha256=listener.certificate_sha256,
                    )
                    assert result.returncode == 0
                    head, _, body = result.stdout.partition(b"\n")
                    assert json.loads(head)["status"] == 200
                    return json.loads(body)

                status = await send("/library/status", {})
                assert status["generation_id"] == selection["generation_id"]
                page = await send("/library/query", selection)
                drawing = page["items"][0]
                chunk = await send(
                    "/library/content",
                    {
                        **selection,
                        "item_id": drawing["item_id"],
                        "sha256": drawing["sha256"],
                    },
                )
                assert base64.b64decode(chunk["data_base64"], validate=True) == generation.read_pdf(drawing["item_id"])
        finally:
            for app in applications:
                await app.finish()

    asyncio.run(exercise())
