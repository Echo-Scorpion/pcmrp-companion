"""Bulk version receipts and policy checks using synthetic rows and no database."""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from pydantic import ValidationError

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from book_builder.service import lean_cards
from book_builder.service.kanban_values import KanbanBulk
from book_builder.service.lean_values import LeanConflict, LeanReceipt, stored

CONTEXT = {"instance_id": "48bcde33-59d9-4829-8d7a-34d95d3801c6", "actor_sid": "S-1-5-21-1-2-3-9"}


def sample(size, **approval):
    return stored(
        KanbanBulk,
        dict(
            expected_context=CONTEXT,
            expected_policy="7",
            cards=[{"key": f"BIN-{n}", "version": str(n)} for n in range(1, size + 1)],
            patch={"area": "Welding"},
            note="Move to new cell",
            **approval,
        ),
    )


def current(_db, key):
    return dict(
        version=int(key.split("-")[1]),
        state=None,
        pending=False,
        retired=False,
        card=dict(
            card_id=key,
            part_number="CLIP",
            source_kind="make",
            source="Cell",
            area="Bay",
            bin="A",
            stock_unit="EA",
            trigger="1",
            refill="4",
        ),
    )


class BulkReceipts(unittest.TestCase):
    def submit(self, command, review):
        db = Mock()
        db.execute.return_value.fetchone.side_effect = [{"submission": 500 + n * 2} for n in range(1, 101)]
        with (
            patch.object(lean_cards, "policy", return_value=("7", SimpleNamespace(approval_required=review))),
            patch.object(lean_cards, "current", side_effect=current),
            patch.object(lean_cards, "_publish", side_effect=lambda _db, _card, version, *_: version + 1) as publish,
        ):
            try:
                return lean_cards.bulk(db, SimpleNamespace(sid=CONTEXT["actor_sid"]), command)
            except LeanConflict:
                publish.assert_not_called()
                db.execute.assert_not_called()
                raise

    def test_last_and_first_rows_keep_exact_versions_or_submission_ids(self):
        for count in (1, 50, 51, 100):
            for review in (True, False):
                command = sample(count, expected_review=review)
                receipt = self.submit(command, review)
                self.assertEqual(receipt.outcome, "kanban_submitted" if review else "saved")
                self.assertEqual(receipt.reference, "BIN-1" if count == 1 else str(count))
                self.assertEqual(receipt.revision, ("502" if review else "2") if count == 1 else "0")
                self.assertEqual(LeanReceipt.model_validate_json(receipt.model_dump_json()), receipt)
                rows = receipt.model_dump(mode="json")["card_results"]
                self.assertEqual(len(rows), count)
                for n, row in enumerate(rows, 1):
                    result = {"submission": str(500 + n * 2)} if review else {"version": str(n + 1)}
                    self.assertEqual(row, {"key": f"BIN-{n}", "previous": str(n)} | result)

    def test_review_policy_mismatch_stops_before_publication_or_submission(self):
        for review in (True, False):
            with self.assertRaisesRegex(LeanConflict, "kanban_policy"):
                self.submit(sample(100, expected_review=review), not review)

    def test_old_requests_and_receipts_omit_new_fields(self):
        self.assertNotIn("expected_review", sample(2).model_dump_json())
        legacy = dict(context=CONTEXT, contract="companion-v1", revision="0", reference="2", outcome="saved")
        self.assertEqual(stored(LeanReceipt, legacy).model_dump(mode="json"), legacy)

    def test_invalid_and_mixed_receipts_cannot_be_replayed_as_confirmed(self):
        answer = self.submit(sample(2, expected_review=False), False).model_dump(mode="json")
        first, second = answer["card_results"]
        for rows in (
            [first],
            [first, first],
            [first, second | {"version": "9"}],
            [first, second | {"submission": "9"}],
            [first, dict(key="BIN-2", previous="2", submission="9")],
        ):
            with self.assertRaises(ValidationError):
                stored(LeanReceipt, answer | {"card_results": rows})


if __name__ == "__main__":
    unittest.main()
