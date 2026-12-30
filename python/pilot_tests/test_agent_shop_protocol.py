"""Closed local MCP inputs and replies, without a pipe, service or provider."""

import json
import sys
import unittest
from pathlib import Path
from uuid import uuid4

from pydantic import ValidationError

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from book_builder.agent_protocol import AgentCall, AgentReply

QUERIES = (
    {"tool": "find_procedures", "query": "Inspection"},
    {"tool": "procedure_steps", "procedure_id": "INS-10", "revision": "1"},
    {"tool": "skills_coverage", "skill_id": "GAUGE"},
    {"tool": "kanban_card", "card_id": "BIN-A"},
)


class ShopContract(unittest.TestCase):
    def call(self, query):
        return AgentCall.model_validate_json(json.dumps({"request_id": str(uuid4()), "query": query}))

    def test_named_arguments_only_no_user_or_write_fields(self):
        for query in QUERIES:
            self.assertEqual(self.call(query).query.tool, query["tool"])
            for extra in (
                {"sid": "hidden"},
                {"write": True},
                {"path": "hidden"},
                {"expected_context": {}},
                {"command_id": "test"},
            ):
                with self.assertRaises(ValidationError):
                    self.call(query | extra)
        for invalid in (
            {"tool": "approve_procedure"},
            QUERIES[0] | {"query": "*"},
            QUERIES[1] | {"revision": "0"},
            QUERIES[1] | {"start_step": 41},
            QUERIES[1] | {"revision": "9999999999999999999"},
            QUERIES[2] | {"skill_id": "../all"},
            QUERIES[3] | {"card_id": "BIN-A\n"},
        ):
            with self.assertRaises(ValidationError):
                self.call(invalid)

    def test_shop_reply_cannot_mix_employee_details_with_coverage_counts(self):
        source = {"observed_at": "2026-12-25T08:24:00Z"}
        record = QUERIES[2] | {"screen": "Skills", "targets": 3, "current": 1, "gaps": 2}

        def reply(**change):
            return AgentReply.model_validate_json(
                json.dumps(
                    {
                        "request_id": str(uuid4()),
                        "answer": {"source": source, "records": record | change},
                        "error": None,
                    }
                )
            )

        self.assertEqual(reply().answer.records.gaps, 2)
        for extra in (
            {"employee": "hidden"},
            {"current": 2},
            {"gaps": -1},
            {"photo": "hidden"},
            {"screen": "Inventory"},
        ):
            with self.assertRaises(ValidationError):
                reply(**extra)

    def test_page_must_belong_to_the_requested_revision_start_and_call(self):
        query = QUERIES[1] | {"start_step": 6}
        call = self.call(query)
        step = dict(
            number=6,
            title="Practice",
            instruction="Read the mark.",
            warning="Keep clear.",
            critical=True,
            expected="Aligned",
            has_link=False,
            has_check=False,
            has_media=False,
        )
        page = dict(
            **QUERIES[1],
            screen="Procedures",
            title="Inspection",
            station="Bench",
            language="en",
            steps=[step, step | {"number": 7}],
            total=9,
            next_step=8,
        )

        def reply(**changes):
            return AgentReply.model_validate_json(
                json.dumps(
                    {
                        "request_id": call.request_id,
                        "answer": {"source": {"observed_at": "2026-12-25T06:00:00Z"}, "records": page | changes},
                        "error": None,
                    }
                )
            )

        self.assertTrue(reply().matches(call))
        self.assertFalse(reply().matches(self.call(query)))
        self.assertFalse(reply(revision="2").matches(call))
        self.assertFalse(reply(procedure_id="OTHER").matches(call))
        self.assertFalse(reply(steps=[step | {"number": 7}]).matches(call))
        for change in (
            {"steps": [step, step | {"number": 8}]},
            {"steps": [{key: value for key, value in step.items() if key != "warning"}], "next_step": 7},
            {"next_step": None},
            {"total": 6},
            {"steps": []},
            {"steps": [step | {"photo": "secret"}], "next_step": 7},
        ):
            with self.assertRaises(ValidationError):
                reply(**change)

    def test_aggregate_must_match_the_exact_approved_skill(self):
        call = self.call(QUERIES[2])
        reply = AgentReply.model_validate_json(
            json.dumps(
                {
                    "request_id": call.request_id,
                    "answer": {
                        "source": {"observed_at": "2026-12-25T06:00:00Z"},
                        "records": dict(**QUERIES[2], screen="Skills", targets=3, current=2, gaps=1),
                    },
                    "error": None,
                }
            )
        )
        self.assertTrue(reply.matches(call))
        self.assertFalse(
            reply.matches(call.model_copy(update={"query": self.call(QUERIES[2] | {"skill_id": "X"}).query}))
        )
        self.assertFalse(reply.matches(call.model_copy(update={"query": self.call(QUERIES[3]).query})))

    def test_multibyte_limits_keep_every_warning_and_only_complete_steps(self):
        from datetime import UTC, datetime

        from book_builder.agent_protocol import MAX_ANSWER_BYTES, AgentProcedure, AgentShopAnswer, AgentShopSource
        from book_builder.service import agent_shop
        from book_builder.service.lean_procedures import ProcedureContent

        current = AgentProcedure(procedure_id="INS-10", title="Check", station="Bench", revision="1")
        source = AgentShopSource(observed_at=datetime.now(UTC))
        warning = "注意" * 600
        content = ProcedureContent.model_validate_json(
            json.dumps(
                {
                    "procedure_id": current.procedure_id,
                    "title": current.title,
                    "station": current.station,
                    "language": "ja",
                    "revision_note": "Practice review",
                    "requires_reverification": True,
                    "steps": [
                        {
                            "title": f"Step {number}",
                            "instruction": "確認" * 600,
                            "expected": "整列" * 600,
                            "warning": warning,
                        }
                        for number in range(1, 11)
                    ],
                }
            )
        )
        received = []
        start = 1
        while start:
            page = agent_shop._page(current, content, start, source)
            payload = AgentShopAnswer(source=source, records=page).model_dump_json().encode()
            self.assertLessEqual(len(payload), MAX_ANSWER_BYTES)
            self.assertLess(len(page.steps), 10)
            self.assertTrue(all(step.warning == warning for step in page.steps))
            received.extend(step.number for step in page.steps)
            start = page.next_step
        self.assertEqual(received, list(range(1, 11)))


if __name__ == "__main__":
    unittest.main()
