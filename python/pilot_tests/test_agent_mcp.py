"""Real MCP client, isolated stdio process and synthetic records. No enrolled services."""

import json
import struct
import sys
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.agent_protocol import MAX_CALL_BYTES, AgentCall, AgentReply
from pilot_tests.test_agent_authorization import gate  # noqa: F401
from pilot_tests.test_agent_records import inventory  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Companion handoff requires Windows")


def _desktop(locator, tools):
    import win32con
    import win32file
    import win32pipe

    # Same private namespace, process check and identification-only flags as the desktop.
    handle = win32file.CreateFile(
        rf"\\.\pipe\UTEM.Companion.Agent.1.{locator}",
        win32con.GENERIC_READ | win32con.GENERIC_WRITE,
        0,
        None,
        win32con.OPEN_EXISTING,
        0x110000,
        None,
    )
    assert win32pipe.GetNamedPipeServerProcessId(handle) == int(locator.split("-")[0])
    _send(handle, json.dumps({"scopes": tools}).encode())
    return handle


def _send(handle, payload):
    import win32file

    data = struct.pack("<I", len(payload)) + payload
    assert win32file.WriteFile(handle, data) == (0, len(data))


async def _receive(handle):
    import anyio
    import win32file
    import win32pipe

    with anyio.fail_after(8):
        while True:
            header, count, _ = win32pipe.PeekNamedPipe(handle, 4)
            if len(header) == 4:
                (size,) = struct.unpack("<I", header)
                assert 0 < size <= MAX_CALL_BYTES
                if count >= size + 4:
                    status, data = win32file.ReadFile(handle, size + 4)
                    assert not status
                    return AgentCall.model_validate_json(data[4:])
            await anyio.sleep(0.01)


async def _exercise(client, catalog, service):
    import anyio

    initialized = await client.initialize()
    assert initialized.serverInfo.name == "companion-read-only"
    assert initialized.capabilities.resources is None and initialized.capabilities.prompts is None
    tools = (await client.list_tools()).tools
    assert {tool.name for tool in tools} == {
        "connection_info",
        "find_inventory",
        "part_details",
        "explain_demand",
        "work_order_components",
        "find_procedures",
        "procedure_steps",
        "skills_coverage",
        "kanban_card",
    }
    assert all(tool.annotations.readOnlyHint and tool.inputSchema["additionalProperties"] is False for tool in tools)
    args = {"query": "COMP"}
    assert (await client.call_tool("find_inventory", args)).isError
    assert (await client.call_tool("pcmrp_query", {"table": "secret"})).isError
    invalid = await client.call_tool("find_inventory", args | {"path": "secret"})
    assert invalid.isError and "secret" not in invalid.content[0].text
    status = (await client.call_tool("connection_info", {})).structuredContent
    assert not status["connected"]
    handle = _desktop(status["locator"], ["find_inventory", "explain_demand"])
    try:
        assert (await client.call_tool("connection_info", {})).structuredContent == {
            "connected": True,
            "scopes": ["find_inventory", "explain_demand"],
        }
        assert (await client.call_tool("part_details", {"part_number": "COMP"})).isError
        requests = []

        async def desktop(wrong_id=False):
            call = await _receive(handle)
            assert call.request_id not in requests
            requests.append(call.request_id)
            status, envelope = service.read(catalog, **call.model_dump(mode="json"))
            assert status == 200 and envelope["request_id"] == call.request_id
            reply = {
                "request_id": str(uuid4()) if wrong_id else call.request_id,
                "answer": envelope["answer"],
                "error": None,
            }
            _send(handle, AgentReply.model_validate_json(json.dumps(reply)).model_dump_json().encode())

        async def checked_read(name, arguments):
            async with anyio.create_task_group() as group:
                group.start_soon(desktop)
                result = await client.call_tool(name, arguments)
            assert not result.isError
            record = result.structuredContent
            assert json.loads(result.content[0].text) == record
            assert record["source"]["generation_id"] == catalog.generation_id
            assert record["records"]["tool"] == name
            assert OPERATOR.sid not in result.content[0].text
            return record["records"]

        found = await checked_read("find_inventory", {"query": "WIRE"})
        assert {item["part_number"]: item["stock_unit"] for item in found["items"]} == {
            "WIRE-FT": "FT",
            "WIRE-UNKNOWN": None,
        }
        demand = await checked_read("explain_demand", {"part_number": "WIRE-FT"})
        assert (demand["net_needed"], demand["stock_unit"]) == (10, "FT")
        assert demand["demands"] and all(row["stock_unit"] == "FT" for row in demand["demands"])
        missing = await checked_read("explain_demand", {"part_number": "WIRE-UNKNOWN"})
        assert missing["stock_unit"] is None and missing["demands"][0]["stock_unit"] is None
        async with anyio.create_task_group() as group:
            group.start_soon(desktop, True)
            result = await client.call_tool("find_inventory", args)
        assert result.isError and catalog.generation_id not in result.content[0].text
    finally:
        handle.Close()
    current = (await client.call_tool("connection_info", {})).structuredContent
    assert current["locator"] != status["locator"]
    assert (await client.call_tool("find_inventory", args)).isError
    # A new client cannot inherit the previous scopes or any pending response.
    scopes = ["part_details", "work_order_components"]
    service.grant = service.grant | {"connection_id": uuid4(), "scopes": scopes}
    handle = _desktop(current["locator"], scopes)
    try:
        assert (await client.call_tool("find_inventory", args)).isError
        assert (await client.call_tool("connection_info", {})).structuredContent["scopes"] == scopes
        details = await checked_read("part_details", {"part_number": "WIRE-FT"})
        assert (details["on_hand"], details["stock_unit"]) == (2.5, "FT")
        components = await checked_read("work_order_components", {"part_number": "UTLN-TEST"})
        assert components["assembly_stock_unit"] == "EA"
        assert {row["part_number"]: row["stock_unit"] for row in components["components"]} == {
            "COMP": "EA",
            "WIRE-FT": "FT",
            "WIRE-UNKNOWN": None,
        }
    finally:
        handle.Close()
    assert (await client.call_tool("part_details", {"part_number": "COMP"})).isError
    await _shop_read(client)


async def _shop_read(client):
    import anyio

    # One new grant, one aggregate, no inherited inventory or adjacent shop scopes.
    current = (await client.call_tool("connection_info", {})).structuredContent
    handle = _desktop(current["locator"], ["skills_coverage"])
    answer = {
        "source": {"observed_at": "2026-12-25T06:00:00Z"},
        "records": {
            "tool": "skills_coverage",
            "screen": "Skills",
            "skill_id": "GAUGE",
            "targets": 3,
            "current": 2,
            "gaps": 1,
        },
    }

    async def respond():
        call = await _receive(handle)
        assert call.query.model_dump() == {"tool": "skills_coverage", "skill_id": "GAUGE"}
        _send(handle, json.dumps({"request_id": call.request_id, "answer": answer, "error": None}).encode())

    try:
        assert (await client.call_tool("connection_info", {})).structuredContent["scopes"] == ["skills_coverage"]
        assert (await client.call_tool("part_details", {"part_number": "COMP"})).isError
        assert (await client.call_tool("kanban_card", {"card_id": "K"})).isError
        async with anyio.create_task_group() as group:
            group.start_soon(respond)
            result = await client.call_tool("skills_coverage", {"skill_id": "GAUGE"})
        assert not result.isError and result.structuredContent == answer
        assert json.loads(result.content[0].text) == answer
    finally:
        handle.Close()


def test_stdio_client_and_handoff(inventory, gate, tmp_path):  # noqa: F811
    pytest.importorskip("mcp", reason="Requires the locked engineering extra")
    import anyio
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    gate.selection["active_generation"] = inventory.generation_id

    async def exercise():
        server = StdioServerParameters(
            command=sys.executable,
            args=["-B", "-m", "mcp_server.companion"],
            cwd=Path(__file__).parents[1],
            env={"PYTHONNOUSERSITE": "1"},
        )
        with anyio.fail_after(40), (tmp_path / "stderr").open("w") as errors:
            async with stdio_client(server, errlog=errors) as streams, ClientSession(*streams) as client:
                await _exercise(client, inventory, gate)

    anyio.run(exercise)
    assert [event[6] for event in gate.audit] == ["started", "released"] * 6
    assert (tmp_path / "stderr").read_text() == ""
