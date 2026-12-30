"""Phone capture packets cannot publish, modify the base revision or upload evidence."""

import base64
import json
from hashlib import sha256

import pytest
from pydantic import ValidationError

from book_builder.service.api import ErrorResponse
from book_builder.service.sop_capture_values import SopCaptureQuery, SopPair, SopPhoneQuery, SopSend
from pilot_tests.test_skills_matrix_values import CONTEXT

TICKET = "A" * 32
HASH = sha256(TICKET.encode()).hexdigest()
PAIR = "C" + HASH[:24].upper()
DEST = dict(
    procedure_id="INS-10",
    expected_revision="0",
    expected_status=None,
    folder=None,
    language="en",
    step=1,
    spaces=6,
    max_bytes=24 * 1024 * 1024,
    draft_sha256="e" * 64,
)
OPEN = CONTEXT | dict(scope=DEST, action="open", pair_id=PAIR, ticket_sha256=HASH)
SEND = CONTEXT | dict(ticket=TICKET, transfer_id="T" + "1" * 24, sequence=1)
PART = dict(sha256="d" * 64, size=3, part=0, data=base64.b64encode(b"abc").decode())
CLIP = dict(sha256="a" * 64, mime="video/webm", size=123, role="show", alt="Check mark", duration_ms=59000)


def read(model, body):
    return model.model_validate_json(json.dumps(body))


@pytest.mark.parametrize("code", ["sop_pair", "sop_capture"])
def test_pairing_and_recapture_conflicts_round_trip_in_the_error_contract(code):
    assert read(ErrorResponse, {"error": code}).error == code


@pytest.mark.parametrize(
    "change",
    [
        {"step": 0},
        {"step": 41},
        {"spaces": 7},
        {"word_space": -1},
        {"word_space": 1201},
        {"step": None, "spaces": 0},
        {"step": None, "spaces": 41},
        {"expected_status": "approved"},
        {"expected_revision": "1"},
        {"max_bytes": 25165825},
        {"max_bytes": -1},
        {"draft_sha256": "bad"},
        {"expected_revision": "1", "expected_status": "cancelled"},
        {"procedure_id": "../id"},
        {"language": "unknown"},
        {"title": "Other assembly"},
        {"actor_sid": "someone"},
    ],
)
def test_destinations_are_bounded_and_include_the_exact_base(change):
    with pytest.raises(ValidationError):
        read(SopPair, OPEN | {"scope": DEST | change})


def test_pair_and_read_permissions_do_not_overlap_with_the_handheld():
    assert read(SopPair, OPEN).action == "open"
    read(SopCaptureQuery, CONTEXT | {"scope": DEST})
    read(SopPhoneQuery, CONTEXT | {"ticket": TICKET})
    for model, fields in [
        (SopPair, OPEN | {"action": "close"}),
        (SopPair, OPEN | {"pair_id": "C" + "A" * 24}),
        (SopPhoneQuery, CONTEXT | {"ticket": TICKET, "pair_id": PAIR}),
        (SopPhoneQuery, CONTEXT | {"ticket": "x"}),
        (SopCaptureQuery, CONTEXT | {"scope": DEST, "sha256": "d" * 64, "part": 0}),
        (SopCaptureQuery, CONTEXT | {"scope": DEST, "pair_id": PAIR, "part": 0}),
        (SopCaptureQuery, CONTEXT | {"scope": DEST, "pair_id": PAIR, "ticket": TICKET}),
    ]:
        with pytest.raises(ValidationError):
            read(model, fields)


@pytest.mark.parametrize(
    "extra",
    [
        {},
        {"rows": []},
        {"rows": [{}]},
        {"rows": [{"title": "A"}]},
        {"rows": [{"words": "x" * 1201}]},
        {"rows": [{"words": "OK"}] * 41},
        {"rows": [{"media": [CLIP] * 7}]},
        {"rows": [{"media": [CLIP | {"duration_ms": 60000}]}]},
        {"piece": PART, "rows": [{"words": "Unexpected"}]},
        {"piece": PART | {"data": "!!!="}},
        {"piece": PART | {"size": 4}},
        {"piece": PART | {"purpose": "evidence"}},
        {"piece": PART, "sequence": 0},
        {"piece": PART, "sequence": 201},
        {"piece": PART, "transfer_id": "foreign"},
        {"piece": PART, "approvers": []},
        {"piece": PART, "ticket": "abc"},
        {"rows": [{"words": "Text", "step": 2}]},
        {"rows": [{"words": "Approved", "role": "approve"}]},
    ],
)
def test_a_command_is_one_bounded_piece_or_one_reviewed_manifest(extra):
    with pytest.raises(ValidationError):
        read(SopSend, SEND | extra)


def test_remaining_instruction_space_counts_the_same_units_as_the_editor():
    from book_builder.service.lean_values import LeanConflict
    from book_builder.service.sop_capture_parts import validate_rows

    target = read(SopPair, OPEN | {"scope": DEST | {"word_space": 2}}).scope
    assert validate_rows(target, read(SopSend, SEND | {"rows": [{"words": "😀"}]}).rows) == {}
    for words in ("😀8", "add"):
        with pytest.raises(LeanConflict):
            validate_rows(target, read(SopSend, SEND | {"rows": [{"words": words}]}).rows)


def test_exact_chunks_and_multiple_media_share_the_regular_sop_rules():
    assert read(SopSend, SEND | {"piece": PART}).piece.part == 0
    assert (
        read(SopSend, SEND | {"rows": [{"words": "Inspect 12 mm."}, {"title": "Check mark", "media": [CLIP]}]})
        .rows[1]
        .media[0]
        .duration_ms
        == 59000
    )
