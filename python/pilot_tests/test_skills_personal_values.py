"""Personal lesson links are a distinct route selector, never a desk credential."""

import json
import sys
import unittest
from pathlib import Path

from pydantic import ValidationError

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from book_builder.service.skills_station_values import StationEntry, StationPass, StationPassQuery, StationStatus

CONTEXT = {"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": "S-1-5-21-1-2-3-1100"}
PERSONAL = "PERSONAL/123456ABCDEF"


def parse(kind, **fields):
    return kind.model_validate_json(json.dumps({"expected_context": CONTEXT, **fields}))


class PersonalValues(unittest.TestCase):
    def test_share_check_is_single_personal_read_without_preparation_or_raw_link(self):
        fields = {"subjects": [PERSONAL], "verify_personal": "c" * 64}
        query = parse(StationPassQuery, **fields)
        self.assertNotIn("c" * 64, repr(query))
        for override in (
            {"subjects": ["STATION"]},
            {"subjects": [PERSONAL, "PERSONAL/123456ABCDFF"]},
            {"subjects": ["123456ABCDEF"]},
            {"prepare": True},
            {"verify_personal": "A" * 32},
        ):
            with self.assertRaises(ValidationError):
                parse(StationPassQuery, **(fields | override))

    def test_no_ambiguous_desk_or_assignment_values(self):
        entry = parse(StationEntry, station="PERSONAL", ticket="A" * 32)
        self.assertNotIn("A" * 32, repr(entry))
        for fields in (
            {"ticket": "B" * 12},
            {"station": "PERSONAL/"},
            {"station": "personal"},
            {"code": "B" * 12},
            {"sid": CONTEXT["actor_sid"]},
            {"ticket": "0" * 31 + "G"},
        ):
            with self.assertRaises(ValidationError):
                parse(StationEntry, **({"station": "PERSONAL", "ticket": "A" * 32} | fields))

    def test_ordinary_passes_unchanged_and_only_personal_status_can_show_a_reason(self):
        fields = {"version": "0", "active": False, "expires_at": None}
        self.assertNotIn("personal_unavailable", StationStatus(subject="STATION", **fields).model_dump())
        with self.assertRaises(ValidationError):
            StationStatus(subject="STATION", personal_unavailable="account", **fields)
        self.assertEqual(StationStatus(subject=PERSONAL, personal_unavailable="account", **fields).subject, PERSONAL)
        self.assertEqual(
            parse(StationPass, subject=PERSONAL, expected_version="0", fingerprint="f" * 64).subject, PERSONAL
        )
        for invalid in ("PERSONAL/STATION", "PERSONAL", "PERSONAL/" + ("B" * 32), "personal/123456ABCDEF"):
            with self.assertRaises(ValidationError):
                parse(StationPass, subject=invalid, expected_version="0", fingerprint="f" * 64)


if __name__ == "__main__":
    unittest.main()
