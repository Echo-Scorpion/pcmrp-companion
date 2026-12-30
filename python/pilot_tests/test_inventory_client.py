"""Generated SDK -> shared IPC adapter -> signed ASGI -> disposable service DB.

Substitutes only the native Tauri edge. Finite stream framing is buffered by the
fixture; real native Windows authentication/incremental delivery are separate.
"""

import asyncio
import base64
import json
import shutil
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.admission import ServiceRequest
from book_builder.service.http import InventoryBackend
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_policy_http import scope_for
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture(scope="module", params=("current", "previous"))
def inventory_client(tmp_path_factory, request):
    root = Path(__file__).resolve().parents[2]
    node = shutil.which("node")
    if not node or not (root / "apps/aerial-book-builder/node_modules/esbuild").is_dir():
        pytest.skip("Inventory generated-client fixture requires Node and locked frontend dependencies")
    output = tmp_path_factory.mktemp("inventory-client") / "client.mjs"
    subprocess.run(
        [node, str(root / "scripts/probes/policy-service/client/build-inventory-client.mjs"), str(output)],
        check=True,
        capture_output=True,
        timeout=30,
        cwd=root,
    )
    return node, output, request.param


def test_generated_inventory_requests_and_events_reach_retained_service_owners(
    operations,  # noqa: F811
    signing_key,  # noqa: F811
    inventory_client,
    tmp_path,
):
    app = InventoryBackend(operations, "127.0.0.1:18446")

    async def http(params):
        assert set(params) == {"method", "path", "contract", "commandId", "cursor", "contentType", "body"}
        request = ServiceRequest(
            params["method"],
            params["path"],
            params["body"].encode(),
            params["contentType"],
            params["contract"],
            params["cursor"],
            params["commandId"],
        )
        assert len(request.body) <= 262144
        incoming, sent = asyncio.Queue(), []
        incoming.put_nowait({"type": "http.request", "body": request.body})

        async def send(message):
            sent.append(message)
            assert sum(len(row.get("body", b"")) for row in sent) <= 1048576
            if request.path == "/events" and b"data:" in message.get("body", b""):
                incoming.put_nowait({"type": "http.disconnect"})

        token = sign(signing_key, operations.admission, request)
        await asyncio.wait_for(app(scope_for(request, token), incoming.get, send), timeout=10)
        return {
            "status": sent[0]["status"],
            "headers": {key.decode(): value.decode() for key, value in sent[0]["headers"]},
            "bodyBase64": base64.b64encode(b"".join(row.get("body", b"") for row in sent[1:])).decode(),
        }

    async def exercise():
        node, script, version = inventory_client
        streams = {}
        with (tmp_path / "client-stderr.log").open("wb") as log:
            process = await asyncio.create_subprocess_exec(
                node,
                str(script),
                f"--{version}",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=log,
                limit=262144,
            )
            try:
                async with asyncio.timeout(25):
                    for _ in range(36):
                        line = await asyncio.wait_for(process.stdout.readline(), timeout=10)
                        assert line, (tmp_path / "client-stderr.log").read_text()
                        message = json.loads(line)
                        if message["kind"] == "passed":
                            assert 17 <= message["requests"] <= 35 and not streams
                            assert await asyncio.wait_for(process.wait(), timeout=3) == 0
                            return
                        assert message["kind"] == "ipc"
                        method, params = message["args"]["method"], message["args"]["params"]
                        if method == "service.http":
                            reply = await http(params)
                        elif method == "service.stream.open":
                            response = await http(params)
                            assert response["status"] == 200
                            identity = str(uuid4())
                            streams[identity] = base64.b64decode(response["bodyBase64"])
                            reply = {"streamId": identity}
                        else:
                            assert set(params) == {"streamId"} and params["streamId"] in streams
                            identity = params["streamId"]
                            if method == "service.stream.read":
                                body, streams[identity] = streams[identity][:8192], streams[identity][8192:]
                                reply = {"bodyBase64": base64.b64encode(body).decode(), "done": not streams[identity]}
                            else:
                                assert method == "service.stream.close"
                                del streams[identity]
                                reply = None
                        process.stdin.write((json.dumps(reply) + "\n").encode())
                        await asyncio.wait_for(process.stdin.drain(), timeout=3)
                    pytest.fail("Inventory client exceeded its request bound")
            finally:
                if process.returncode is None:
                    process.kill()  # Exact owned Node child, not a name-based kill.
                await asyncio.wait_for(process.wait(), timeout=5)
                process.stdin.close()

    try:
        asyncio.run(exercise())
    finally:
        app.close()
