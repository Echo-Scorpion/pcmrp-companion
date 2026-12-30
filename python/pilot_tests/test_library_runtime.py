"""Enrolled library reads survive real service restart with original bytes."""

import asyncio
import base64
import hashlib
import json
from dataclasses import replace
from uuid import uuid4

import pytest
from pilot_tests import test_service_runtime as runtime_fixtures
from tests import test_service_library_publication as publication_fixtures
from tests import test_service_library_worker as worker_fixtures

from book_builder.service import runtime

service_cluster = runtime_fixtures.service_cluster
service_database = runtime_fixtures.service_database
signing_key = runtime_fixtures.signing_key
framework_signer = runtime_fixtures.framework_signer
runtime_config = runtime_fixtures.runtime_config
completed_attempt = worker_fixtures.completed_attempt
publications = publication_fixtures.publications


@pytest.fixture
def attempt(tmp_path, monkeypatch, service_database):
    root, _, calls, reader = worker_fixtures.attempt.__wrapped__(tmp_path, monkeypatch)
    path = root / "request.json"
    value = json.loads(path.read_bytes())
    value["instance_id"] = str(service_database.instance_id)
    raw = json.dumps(value).encode()
    path.write_bytes(raw)
    return root, hashlib.sha256(raw).hexdigest(), calls, reader


@pytest.mark.timeout(120, func_only=True)
def test_enrolled_library_original_survives_two_service_boots(
    runtime_config, publications, completed_attempt, framework_signer
):
    generation = publication_fixtures.publish(publications, completed_attempt)
    original = generation.read_pdf("one")
    retained = {path: path.read_bytes() for path in publications.root.rglob("*") if path.is_file()}

    async def exercise():
        initial, factories = runtime_config
        config = replace(initial, library_publications=publications)
        for _ in range(2):
            task = asyncio.create_task(runtime.serve(config))
            try:
                ready = await runtime_fixtures.ready(config, task)

                async def send(path, body, ready=ready):
                    result = await asyncio.to_thread(
                        framework_signer,
                        runtime_fixtures.request(path, json.dumps(body).encode()),
                        ready["audience"],
                        surface="service",
                        binary=True,
                        endpoint=ready["endpoint"],
                        certificate_sha256=ready["certificate_sha256"],
                    )
                    assert result.returncode == 0
                    head, _, encoded = result.stdout.partition(b"\n")
                    assert json.loads(head)["status"] == 200
                    return json.loads(encoded)

                status = await send("/library/status", {})
                assert status["configured"] and status["generation_id"] == generation.generation_id
                selection = {"resource_id": status["resource_id"], "generation_id": status["generation_id"]}
                page = await send("/library/query", selection)
                item = page["items"][0]
                content = await send(
                    "/library/content",
                    {
                        **selection,
                        "item_id": item["item_id"],
                        "sha256": item["sha256"],
                    },
                )
                assert base64.b64decode(content["data_base64"], validate=True) == original
                assert (await send("/inventory/query", {"search": "COMP"}))["result"]["items"][0]["to_make"] == 7
            finally:
                await runtime_fixtures.stop(config, task)
            assert all(row["jobEmpty"] and not row["forcedStop"] for row in runtime_fixtures.receipts(factories[-1]))
            (config.runtime / "stop.request").unlink()
            config = replace(config, boot_id=uuid4())

    asyncio.run(exercise())
    assert {path: path.read_bytes() for path in publications.root.rglob("*") if path.is_file()} == retained
