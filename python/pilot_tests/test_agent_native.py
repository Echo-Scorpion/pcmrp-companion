"""Contract shared with the isolated Windows named-pipe process. No service or data source."""

import json
import sys
from pathlib import Path
from typing import get_args
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.agent_protocol import (
    MAX_ANSWER_BYTES,
    MAX_CALL_BYTES,
    AgentCall,
    AgentReply,
    ShopTool,
    ToolName,
)

_CASES = json.loads(Path(__file__).with_name("agent_native_cases.json").read_text(encoding="utf-8"))


def _message(query, answer):
    key = str(UUID(int=1))
    request = json.dumps({"request_id": key, "query": query}).encode()
    response = json.dumps({"request_id": key, "answer": answer, "error": None}).encode()
    assert len(request) <= MAX_CALL_BYTES and len(response) <= MAX_ANSWER_BYTES
    return AgentCall.model_validate_json(request), AgentReply.model_validate_json(response)


def test_native_fixture_covers_each_strict_read_once():
    assert len(_CASES) == 8
    assert {case["query"]["tool"] for case in _CASES} == set(get_args(ToolName)) | set(get_args(ShopTool))


@pytest.mark.parametrize("case", _CASES, ids=lambda case: case["query"]["tool"])
def test_native_frames_match_the_actual_closed_request_and_response_types(case):
    query, answer = case["query"], case["answer"]
    call, reply = _message(query, answer)
    assert reply.matches(call)
    assert reply.answer.model_dump(mode="json") == answer
    assert call.query.model_dump(mode="json", exclude_none=True) == query
    for field in ("save", "url", "expected_context"):
        with pytest.raises(ValidationError):
            _message({**query, field: "not a read"}, answer)
    for field in ("context", "actor_sid", "raw"):
        with pytest.raises(ValidationError):
            _message(query, {**answer, field: "unavailable"})
    for other in _CASES:
        if other is not case:
            assert not _message(query, other["answer"])[1].matches(call)


@pytest.mark.skipif(sys.platform != "win32", reason="Companion handoff requires Windows")
def test_real_stdio_process_observes_both_approval_sets_and_stops_on_revocation(tmp_path):
    pytest.importorskip("mcp")
    import anyio
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    from pilot_tests.test_agent_mcp import _desktop, _receive, _send

    async def exercise():
        server = StdioServerParameters(
            command=sys.executable,
            args=["-B", "-s", "-u", "-X", "utf8", "-m", "mcp_server.companion"],
            cwd=Path(__file__).parents[1],
            env={"PCMRP_DATA_PATH": str(tmp_path / "no-data"), "PYTHONNOUSERSITE": "1"},
        )
        with anyio.fail_after(45), (tmp_path / "stderr").open("w") as errors:
            async with stdio_client(server, errlog=errors) as streams, ClientSession(*streams) as client:
                await client.initialize()

                async def read(case):
                    args = case["query"].copy()
                    return await client.call_tool(args.pop("tool"), args)

                async def approve(batch):
                    tools = [case["query"]["tool"] for case in batch]
                    before = (await client.call_tool("connection_info", {})).structuredContent
                    handle = _desktop(before["locator"], tools)
                    try:
                        live = (await client.call_tool("connection_info", {})).structuredContent
                        assert live == {"connected": True, "scopes": tools}

                        async def respond(example):
                            call = await _receive(handle)
                            assert call.query.model_dump(exclude_none=True) == example["query"]
                            reply = {"request_id": call.request_id, "answer": example["answer"], "error": None}
                            _send(handle, json.dumps(reply).encode())

                        for case in _CASES:
                            if case not in batch:
                                assert (await read(case)).isError
                                continue
                            async with anyio.create_task_group() as group:
                                group.start_soon(respond, case)
                                result = await read(case)
                            assert not result.isError and result.structuredContent == case["answer"]
                            assert json.loads(result.content[0].text) == case["answer"]
                        assert (await client.call_tool("save_procedure", {"title": "blocked"})).isError
                    finally:
                        handle.Close()
                    after = (await client.call_tool("connection_info", {})).structuredContent
                    assert not after["connected"] and after["locator"] != before["locator"]
                    for case in batch:
                        assert (await read(case)).isError

                for case in _CASES:
                    assert (await read(case)).isError
                await approve(_CASES[:4])
                await approve(_CASES[4:])

    anyio.run(exercise)
    assert not (tmp_path / "stderr").read_text()
