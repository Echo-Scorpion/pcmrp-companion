"""Signed staff-to-staff tests on detached synthetic service databases."""

import base64
import struct
from hashlib import sha256
from uuid import uuid4

import pytest

from book_builder.service import sop_capture
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_capture_values import DEST, HASH, PAIR, TICKET
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure
from pilot_tests.test_source_publication import store  # noqa: F401

CLOSED = (409, {"error": "sop_pair"})
INVALID = (409, {"error": "sop_capture"})
TRANSFER = "T" + "8" * 24


@pytest.fixture
def staff(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://staff.test")
    monkeypatch.setattr(sop_capture, "token_hex", lambda _: TICKET)
    return call


def begin(call, sid=ADMIN.sid, scope=DEST):
    offer = call("sop-capture", sid, scope=scope)[1]
    assert offer["state"] == "offer" and offer["qr"]
    assert offer["ticket_sha256"] == HASH and offer["pair_id"] == PAIR
    opening = dict(command=str(uuid4()), scope=scope, pair_id=PAIR, ticket_sha256=HASH, action="open")
    assert call("sop-phone", sid, ticket=TICKET) == CLOSED
    result = call("sop-pair", sid, **opening)
    assert result[0] == 200 and result[1]["reference"] == PAIR and result[1]["revision"] == "1"
    assert call("sop-pair", sid, **opening) == result
    assert call("sop-pair", sid, **(opening | {"command": str(uuid4())})) == CLOSED
    return opening


def upload(seq, **data):
    return dict(command=str(uuid4()), ticket=TICKET, transfer_id=TRANSFER, sequence=seq, **data)


def piece(media, raw, index=0):
    return dict(
        sha256=media["sha256"],
        size=media["size"],
        part=index,
        data=base64.b64encode(raw[index * 180_000 : (index + 1) * 180_000]).decode(),
    )


def clip():
    # Synthetic structure only. Playback is exercised with a real canvas recording in the browser fixture.
    def box(tag, payload):
        return struct.pack(">I4s", 8 + len(payload), tag) + payload

    header = box(b"mvhd", bytes(12) + struct.pack(">II", 1000, 59000))
    handler = box(b"hdlr", bytes(8) + b"vide")
    movie = box(b"moov", header + box(b"trak", box(b"mdia", handler)))
    data = box(b"ftyp", b"mp42") + movie + box(b"mdat", bytes(180_000))
    return dict(
        sha256=sha256(data).hexdigest(),
        size=len(data),
        duration_ms=59000,
        mime="video/mp4",
        role="show",
        alt="Show the last turn",
    ), data


def test_only_the_issuing_supervisor_and_matching_draft_can_receive_a_complete_packet(staff, policies):  # noqa: F811
    call = staff
    start = begin(call)
    read = dict(scope=DEST, pair_id=PAIR)
    photo, raw = picture()
    movie, data = clip()
    file = dict(sha256=photo["sha256"], part=0)
    assert call("sop-phone", OTHER, ticket=TICKET) == CLOSED
    assert call("sop-capture", OTHER, **read) == CLOSED
    assert call("sop-capture", scope=DEST | {"draft_sha256": "b" * 64}, pair_id=PAIR) == CLOSED
    with pytest.raises(Forbidden):
        call("sop-phone", OPERATOR.sid, ticket=TICKET)
    status = call("sop-phone", ticket=TICKET)[1]
    assert status["state"] == "waiting" and status["code"] == PAIR[-4:] and 0 < status["remaining_seconds"] <= 900
    first = upload(1, piece=piece(photo, raw))
    assert call("sop-send", OTHER, **first) == CLOSED
    receipt = call("sop-send", **first)
    assert receipt[0] == 200 and receipt[1]["reference"] == TRANSFER and receipt[1]["revision"] == "1"
    assert call("sop-send", **first) == receipt
    assert call("sop-send", **(first | {"command": str(uuid4())})) == INVALID
    assert call("sop-capture", **read)[1]["state"] == "sending"
    assert call("sop-capture", **read, **file) == INVALID
    assert call("sop-send", **upload(2, piece=piece(movie, data, 1))) == INVALID
    assert call("sop-send", **(upload(2, piece=piece(movie, data)) | {"transfer_id": "T" + "9" * 24})) == INVALID
    assert call("sop-send", **upload(2, piece=piece(movie, data)))[0] == 200
    rows = [dict(words="Check the stop.", media=[photo, movie])]
    assert call("sop-send", **upload(3, rows=rows)) == INVALID
    assert call("sop-send", **upload(3, piece=piece(movie, data, 1)))[0] == 200
    assert call("sop-send", **upload(4, rows=[{"media": [photo]}])) == INVALID
    finish = upload(4, rows=rows)
    final = call("sop-send", **finish)
    assert final[0] == 200 and call("sop-send", **finish) == final
    assert call("sop-send", **upload(5, rows=rows)) == INVALID
    result = call("sop-capture", **read)[1]
    assert result["state"] == "ready" and result["rows"][0]["words"] == "Check the stop."
    assert call("sop-capture", **read, **file)[1]["piece"] == first["piece"]
    assert call("sop-capture", **read, sha256=movie["sha256"], part=1)[1]["piece"] == piece(movie, data, 1)
    phone = call("sop-phone", ticket=TICKET)[1]
    assert phone["state"] == "ready" and set(phone) == {
        "state",
        "code",
        "step",
        "spaces",
        "word_space",
        "max_bytes",
        "expires_at",
        "remaining_seconds",
        "language",
        "contract",
        "context",
    }
    assert call("procedures")[1]["items"] == []
    close = dict(command=str(uuid4()), action="close", **read)
    assert call("sop-pair", OTHER, **close) == CLOSED
    ended = call("sop-pair", **close)
    assert ended[0] == 200 and ended[1]["revision"] == "2" and call("sop-pair", **close) == ended
    assert call("sop-capture", **read) == CLOSED and call("sop-send", **finish) == CLOSED
    assert call("sop-pair", **start) == CLOSED
    assert not policies[3].execute("SELECT 1 FROM companion_service.sop_capture_parts").fetchone()


def test_capture_requires_valid_bytes_and_respects_the_number_of_steps_and_size(staff):
    call = staff
    scope = DEST | {"step": None, "spaces": 2, "max_bytes": 32, "word_space": 4}
    begin(call, scope=scope)
    assert call("sop-phone", ticket=TICKET)[1]["word_space"] == 4
    assert call("sop-send", **upload(1, rows=[{"title": "Position", "words": "Five."}])) == INVALID
    photo, raw = picture()
    assert call("sop-send", **upload(1, piece=piece(photo, raw))) == INVALID
    assert call("sop-send", **upload(1, rows=[{"words": "Only text"}])) == INVALID
    assert call("sop-send", **upload(1, rows=[{"title": "Check", "words": "Only text"}] * 3)) == INVALID
    bad = b"renamed file"
    invalid = photo | dict(size=len(bad), sha256=sha256(bad).hexdigest())
    assert call("sop-send", **upload(1, piece=piece(invalid, bad)))[0] == 200
    assert call("sop-send", **upload(2, rows=[dict(title="Look", media=[invalid])])) == (409, {"error": "sop_media"})
    assert call("sop-capture", scope=scope, pair_id=PAIR)[1]["state"] == "sending"


def test_recheck_location_on_check_receipt_and_content_after_a_site_transfer(staff):
    call = staff
    publish(call, folder="North / Bench")
    configure(call, NORTH, SOUTH)
    scope = DEST | dict(folder="North / Bench", expected_revision="1", expected_status="approved")
    assert call("sop-capture", OTHER, scope=scope | {"folder": "South"}) == CLOSED
    start = begin(call, OTHER, scope)
    body = upload(1, rows=[{"words": "Use gauge 2."}])
    assert call("sop-send", OTHER, **body)[0] == 200
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert call("sop-phone", OTHER, ticket=TICKET) == CLOSED
    assert call("sop-send", OTHER, **body) == CLOSED
    assert call("sop-pair", OTHER, **start) == CLOSED
    assert call("sop-capture", OTHER, scope=scope, pair_id=PAIR) == CLOSED
    assert call("sop-pair", OTHER, scope=scope, pair_id=PAIR, action="close")[0] == 200


def test_another_revision_or_loss_of_supervision_blocks_a_pending_transfer(staff, lean):  # noqa: F811
    call = staff
    begin(call, OTHER)
    command = upload(1, rows=[{"words": "Slowly turn."}])
    assert call("sop-send", OTHER, **command)[0] == 200
    lean[1]("procedures", members=[OTHER])
    with pytest.raises(Forbidden):
        call("sop-send", OTHER, **command)
    lean[1]("procedures", supervisors=[OTHER])
    publish(call)
    assert call("sop-phone", OTHER, ticket=TICKET) == CLOSED
    assert call("sop-send", OTHER, **command) == CLOSED
    assert call("sop-capture", OTHER, scope=DEST, pair_id=PAIR) == CLOSED


def test_missing_origin_expiration_replacement_and_cleanup(staff, monkeypatch, policies):  # noqa: F811
    call = staff
    monkeypatch.delenv("PCMRP_CAPTURE_ORIGIN")
    assert call("sop-capture", scope=DEST)[1]["state"] == "unavailable"
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://staff.test")
    begin(call)
    command = upload(1, rows=[{"words": "Turn."}])
    assert call("sop-send", **command)[0] == 200
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://changed.test")
    assert call("sop-send", **command) == CLOSED
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://staff.test")
    owner = policies[3]
    owner.execute("UPDATE companion_service.sop_capture_inbox SET expires_at=clock_timestamp()-interval '1 second'")
    assert call("sop-phone", ticket=TICKET) == CLOSED and call("sop-send", **command) == CLOSED
    assert call("sop-capture", scope=DEST, pair_id=PAIR) == CLOSED
    for value in ("B", "C"):
        token = value * 32
        monkeypatch.setattr(sop_capture, "token_hex", lambda _, v=token: v)
        code = call("sop-capture", scope=DEST)[1]
        assert (
            call("sop-pair", scope=DEST, pair_id=code["pair_id"], action="open", ticket_sha256=code["ticket_sha256"])[0]
            == 200
        )
        assert call("sop-phone", ticket=token)[0] == 200
    assert call("sop-phone", ticket="B" * 32) == CLOSED
    assert not owner.execute("SELECT 1 FROM companion_service.sop_capture_parts").fetchone()
