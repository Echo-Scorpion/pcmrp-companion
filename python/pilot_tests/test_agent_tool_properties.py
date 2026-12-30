"""Exercise the real MCP handler in memory. No pipe, transport process or enrolled client."""

import asyncio
import json
from copy import deepcopy
from pathlib import Path
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.agent_protocol import AgentReply

CASES = json.loads(Path(__file__).with_name("agent_native_cases.json").read_text(encoding="utf-8"))


def test_mcp_only_returns_the_requested_tool_and_same_request_with_matching_record():
    pytest.importorskip("mcp")
    from mcp import types

    from mcp_server.companion import create_server

    class MemoryHandoff:
        async def exchange(self, call):
            self.sent.append(call)
            return AgentReply.model_validate_json(
                json.dumps(
                    {
                        "request_id": str(UUID(int=23)) if self.late else call.request_id,
                        "answer": self.answer,
                        "error": self.error,
                    }
                )
            )

    peer = MemoryHandoff()
    peer.sent = []
    handler = create_server(peer).request_handlers[types.CallToolRequest]

    async def invoke(query, answer, *, late=False, error=None):
        name = query["tool"]
        args = {k: v for k, v in query.items() if k != "tool"}
        peer.late, peer.answer, peer.error = late, answer, error
        before = len(peer.sent)
        response = await handler(
            types.CallToolRequest(method="tools/call", params=types.CallToolRequestParams(name=name, arguments=args))
        )
        assert len(peer.sent) == before + 1
        assert peer.sent[-1].query.model_dump(mode="json", exclude_none=True) == query
        return response.root

    async def check():
        for case in CASES:
            query = case["query"]
            for candidate in CASES:
                for late in (False, True):
                    result = await invoke(query, candidate["answer"], late=late)
                    if candidate is case and not late:
                        assert not result.isError
                        assert result.structuredContent == json.loads(result.content[0].text) == case["answer"]
                    else:
                        assert result.isError and result.structuredContent is None
                        assert "could not confirm" in result.content[0].text
            for field, other in (
                ("part_number", "OTHER"),
                ("generation_id", "b" * 64),
                ("procedure_id", "OTHER"),
                ("revision", "19"),
                ("start_step", 1),
                ("skill_id", "OTHER"),
                ("card_id", "OTHER"),
            ):
                if field in query:
                    result = await invoke(query | {field: other}, case["answer"])
                    assert result.isError and result.structuredContent is None
                    assert "could not confirm" in result.content[0].text
            for error in ("denied", "not_found", "changed", "limited", "unavailable"):
                result = await invoke(query, None, error=error)
                assert result.isError and result.structuredContent is None
                assert len(result.content) == 1 and "request_id" not in result.content[0].text

    asyncio.run(check())


def _decode(answer):
    return AgentReply.model_validate_json(
        json.dumps(
            {
                "request_id": str(UUID(int=23)),
                "answer": answer,
                "error": None,
            }
        )
    )


def test_projected_inventory_pages_agree_on_totals_row_units_and_line_numbers():
    for case, field in ((CASES[0], "items"), (CASES[2], "demands"), (CASES[3], "components")):
        for size in (0, 1, 2, 9, 10):
            answer = deepcopy(case["answer"])
            records = answer["records"]
            template = records[field][0]
            records[field] = [dict(template, line=n + 1) if field == "components" else template for n in range(size)]
            for total in range(max(0, size - 1), size + 2):
                for truncated in (True, False):
                    records.update(total=total, truncated=truncated)
                    if total >= size and truncated == (total > size):
                        assert _decode(answer).answer.records.total == total
                    else:
                        with pytest.raises(ValidationError):
                            _decode(answer)
    for parent in (None, "FT", "kg"):
        for child in (None, "FT", "kg"):
            answer = deepcopy(CASES[2]["answer"])
            answer["records"]["stock_unit"] = parent
            answer["records"]["demands"][0]["stock_unit"] = child
            if parent == child:
                assert _decode(answer).answer.records.stock_unit == parent
            else:
                with pytest.raises(ValidationError):
                    _decode(answer)
    for line in range(2, 11):
        answer = deepcopy(CASES[3]["answer"])
        answer["records"]["components"][0]["line"] = line
        with pytest.raises(ValidationError):
            _decode(answer)
