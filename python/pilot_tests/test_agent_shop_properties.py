"""Read-only shop tools use complete, bounded pages and require each selected feature."""

import json
from datetime import UTC, datetime
from itertools import combinations, product
from types import SimpleNamespace
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.agent_protocol import AgentCall, AgentProcedure, AgentReply, AgentShopAnswer, AgentShopSource
from book_builder.service import agent_shop
from book_builder.service.agent_access_values import AgentConnect
from book_builder.service.lean_procedures import ProcedureContent, ProcedureQuery
from book_builder.service.store import Forbidden
from pilot_tests.test_service_policy import OPERATOR

SCOPES = (
    "find_inventory",
    "part_details",
    "explain_demand",
    "work_order_components",
    "find_procedures",
    "procedure_steps",
    "skills_coverage",
    "kanban_card",
)


def test_assistant_answer_requires_one_exact_approval_without_job_or_supervisor_flags():
    context = {"instance_id": str(UUID(int=11)), "actor_sid": OPERATOR.sid}
    body = dict(expected_context=context, procedure_id="INS-10")
    # No field is added to existing station and job links.
    assert "require_current_approval" not in ProcedureQuery.model_validate_json(json.dumps(body)).model_dump()
    for revision, job, operation, library in product((False, True), repeat=4):
        query = dict(body, require_current_approval=True)
        if revision:
            query["revision"] = "3"
        if job:
            query["job"] = "WO-19"
        if operation:
            query["operation"] = "Cut"
        if library:
            query["check_library_holds"] = True
        if revision and not (job or operation or library):
            linked = ProcedureQuery.model_validate_json(json.dumps(query))
            assert linked.revision == "3" and linked.require_current_approval
        else:
            with pytest.raises(ValidationError):
                ProcedureQuery.model_validate_json(json.dumps(query))


def test_all_tool_subsets_require_independent_shop_and_output_grants(monkeypatch):
    request = {
        "expected_context": {"instance_id": str(UUID(int=11)), "actor_sid": OPERATOR.sid},
        "expected_revision": "0",
        "expected_access_revision": "1",
        "expected_system_revision": "2",
    }
    accepted = []
    for length in range(9):
        for scopes in combinations(SCOPES, length):
            if not 1 <= length <= 4:
                with pytest.raises(ValidationError):
                    AgentConnect.model_validate_json(json.dumps({**request, "scopes": scopes}))
                continue
            selection = AgentConnect.model_validate_json(json.dumps({**request, "scopes": scopes}))
            assert selection.scopes == scopes
            accepted.append(selection.scopes)
            with pytest.raises(ValidationError):
                AgentConnect.model_validate_json(json.dumps({**request, "scopes": [*scopes, scopes[0]]}))
    assert len(accepted) == 162

    def require(grants, actor, module, *, supervise):
        assert actor == OPERATOR
        if module not in grants or (supervise and module + "-lead" not in grants):
            raise Forbidden("Not granted")
        return "Operator"

    monkeypatch.setattr(agent_shop, "require_system", require)
    monkeypatch.setattr(agent_shop, "employee_systems", lambda db, actor, role: SimpleNamespace(supervised=()))
    monkeypatch.setattr(agent_shop.sop_access, "reader_print", lambda grants, supervisor: "output" in grants)
    features = ("procedures", "output", "skills", "skills-lead", "kanban")
    for mask in range(1 << len(features)):
        grants = {name for bit, name in enumerate(features) if mask & 1 << bit}
        allowed = set(SCOPES[:4])
        if {"procedures", "output"} <= grants:
            allowed.update(("procedure_steps", "find_procedures"))
        if {"skills", "skills-lead"} <= grants:
            allowed.add("skills_coverage")
        if "kanban" in grants:
            allowed.add("kanban_card")
        for scopes in accepted:
            if allowed.issuperset(scopes):
                agent_shop.require_scopes(grants, OPERATOR, scopes)
            else:
                with pytest.raises(Forbidden):
                    agent_shop.require_scopes(grants, OPERATOR, scopes)


def test_procedure_pages_reassemble_all_steps_and_stop_only_at_row_or_utf8_limit():
    reference = AgentProcedure(procedure_id="PX", revision="7", title="Check", station="Bench")
    source = AgentShopSource(observed_at=datetime(2026, 10, 8, tzinfo=UTC))
    key = str(UUID(int=12))
    for size, alphabet in product((1, 2, 9, 10, 11, 20, 39, 40), ("A", "注意", 'A"\\', "🛠")):
        steps = []
        for n in range(1, size + 1):
            length = (1, 1199, 57, 1200, 600)[n % 5] if alphabet != "A" else 5
            text = (alphabet * length)[:length]
            steps.append(
                {
                    "title": f"Step {n}",
                    "instruction": text,
                    "expected": text,
                    "warning": text if n % 3 else None,
                    "critical": bool(n % 3),
                }
            )
        content = ProcedureContent.model_validate_json(
            json.dumps(
                {
                    "procedure_id": "PX",
                    "title": "Check",
                    "station": "Bench",
                    "language": "en",
                    "revision_note": "Trial",
                    "requires_reverification": True,
                    "steps": [step | {"check": {"kind": "pass"}} if step["critical"] else step for step in steps],
                }
            )
        )
        expected = [
            {**step, "number": n, "has_link": False, "has_check": step["critical"], "has_media": False}
            for n, step in enumerate(steps, 1)
        ]
        received = []
        start = 1
        while start:
            assert start == len(received) + 1
            page = agent_shop._page(reference, content, start, source)
            answer = AgentShopAnswer(source=source, records=page)
            wire = answer.model_dump_json().encode()
            assert len(wire) <= 24576
            payload = json.loads(wire)
            rows = payload["records"]["steps"]
            assert 1 <= len(rows) <= 10 and page.total == size
            received.extend(rows)
            assert received == expected[: len(received)]
            assert page.next_step == (len(received) + 1 if len(received) < size else None)
            if page.next_step and len(rows) < 10:
                # Independently serialize the smallest possible one-step extension.
                rows.append(expected[len(received)])
                payload["records"]["next_step"] = len(received) + 2 if len(received) + 1 < size else None
                assert len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()) > 24576
            reply = AgentReply(request_id=key, answer=answer, error=None)
            for revision, requested in product(("7", "8"), (start, 1 if start > 1 else 2)):
                call = AgentCall.model_validate(
                    {
                        "request_id": key,
                        "query": {
                            "tool": "procedure_steps",
                            "procedure_id": "PX",
                            "revision": revision,
                            "start_step": requested,
                        },
                    }
                )
                assert reply.matches(call) == (requested == start and revision == "7")
            start = page.next_step
        assert received == expected
