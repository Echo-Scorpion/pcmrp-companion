"""Generated cases for the production document rules. No database, network or desktop.

Scripted result rows exercise service decisions and command parameters. They
deliberately make no assertion about SQL execution or physical persistence.
"""

import base64
import json
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
from itertools import combinations, product
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from PIL import Image
from pydantic import ValidationError
from pypdf import PdfWriter

from book_builder.service import controlled, controlled_content, controlled_read, sop_media, sop_sources
from book_builder.service.controlled_values import (
    CHUNK_BYTES,
    WORD_MIME,
    ControlledConflict,
    ControlledContentQuery,
    ControlledDocumentApproval,
    ControlledFile,
    ControlledPin,
    ControlledScope,
    ControlledSubmission,
    ControlledUpload,
    ControlledWithdrawal,
)
from book_builder.service.lean_values import LeanConflict
from book_builder.service.sop_values import SopDocumentSource, SopMedia
from book_builder.service.store import StoreConflict

CONTEXT = {"actor_sid": "S-1-5-21-1-2-3-4", "instance_id": "cddf6e35-3659-44ec-be64-50fcb231237c"}
ACTOR = (CONTEXT["actor_sid"], "Test employee")
IDENTITY = "abb45d6f-4441-4207-8657-16a15f3ac32a"
DIGEST = "a" * 64
SCOPE = {
    "job": "WO-03",
    "serial": "0007",
    "operation": "20",
    "occurrence": "ROOT/010/020",
    "part": "TAB",
    "order_number": "SO-7",
    "model": "R",
    "bom_revision": "B",
}
NOW = datetime(2026, 12, 25, tzinfo=UTC)


def _definition(**changes):
    return {
        "file": {"media_type": "application/pdf", "sha256": DIGEST, "byte_length": 20},
        "source": "SharePoint",
        "reference": "DW-3",
        "source_version": "001.10",
        "pages": 2,
        "instructions": "Use the left edge.",
        "fields": [],
    } | changes


def test_restore_requires_each_known_external_identifier_but_can_complete_legacy_provenance():
    body = {
        "expected_context": CONTEXT,
        "code": "DW-1",
        "kind": "drawing",
        "label": "C",
        "expected_revision": "2",
        "reuse_revision": "1",
        "title": "Bracket",
        "scope": {},
        "instructions": "New reason",
        "reason": "Return to first design",
        "confirmed": True,
        "sha256": DIGEST,
    }
    for origin, known_ref, known_version in product(("SharePoint", "Vault"), (None, "DW-3"), (None, "001.10")):
        original = _definition(source=origin, reference=known_ref, source_version=known_version)
        for source, reference, version in product(
            ("SharePoint", "Vault", "Supplier"), (None, "DW-3", "DW-4"), (" ", "001.10", "1.10")
        ):
            request = body | {"source": source, "reference": reference, "source_version": version}
            if not version.strip() or (source != "Supplier" and not reference):
                with pytest.raises(ValidationError):
                    ControlledDocumentApproval.model_validate_json(json.dumps(request))
                continue
            change = ControlledDocumentApproval.model_validate_json(json.dumps(request))
            db = Mock()
            db.execute.return_value.fetchone.side_effect = [
                {"kind": "drawing", "revision": 2},
                None,
                {"definition": original},
            ]
            # Existing facts must be an exact subset of the new approval.
            restored = {"source": source, "reference": reference, "source_version": version}
            facts = {k: original[k] for k in restored if original[k] is not None}
            if not facts.items() <= restored.items():
                with pytest.raises(ControlledConflict, match="source_mismatch"):
                    controlled._approve(db, ACTOR, "documents", change, None)
                assert db.execute.call_count == 3
            else:
                assert controlled._approve(db, ACTOR, "documents", change, None) == {"code": "DW-1", "revision": "3"}
                written = db.execute.call_args.args[1]
                assert written[:4] == ("documents", "DW-1", 3, "C")
                assert written[7].obj["file"] == original["file"]
                assert written[7].obj["pages"] == original["pages"]
                assert restored.items() <= written[7].obj.items()
                assert written[8:] == (DIGEST, body["reason"], *ACTOR)
            assert original == _definition(source=origin, reference=known_ref, source_version=known_version)


def test_work_targets_require_the_exact_operation_identity_and_every_published_restriction():
    for bits in product((False, True), repeat=len(SCOPE)):
        values = {field: SCOPE[field] for field, on in zip(SCOPE, bits, strict=True) if on}
        scope = ControlledScope(**values)
        assert scope.keys_only() == values
        identity = {"job", "serial", "operation"}
        if "occurrence" in values:
            identity.add("occurrence")
        expected = {field: SCOPE[field] for field in identity} if identity <= values.keys() else None
        assert scope.operation_identity() == expected
        for system in ("forms", "documents"):
            ready = bool(values.keys() & {"part", "serial", "job"}) if system == "documents" else bool(expected)
            if "occurrence" in values and not {"part", "bom_revision", "operation"} <= values.keys():
                ready = False
            if ready:
                scope.require_target(system)
            else:
                with pytest.raises(ControlledConflict, match="scope_mismatch"):
                    scope.require_target(system)

    for system, field, alternate in product(("forms", "documents"), SCOPE, (None, "X", "same")):
        target = dict(SCOPE)
        if alternate is None:
            del target[field]
        elif alternate != "same":
            target[field] += alternate
        pin = ControlledPin(expected_context=CONTEXT, code="DW-1", revision="1", scope=target)
        db = Mock()
        db.execute.return_value.fetchone.side_effect = [{"revision": 1, "withdrawn": None}, {"scope": SCOPE}, None]
        if alternate == "same":
            result = controlled._pin(db, ACTOR, system, pin)
            assert result["version"] == "0"
            assert db.execute.call_args.args[1][4].obj == SCOPE
        else:
            with pytest.raises(ControlledConflict, match="scope_mismatch"):
                controlled._pin(db, ACTOR, system, pin)
            assert db.execute.call_count <= 2


def test_withdrawal_targets_only_the_selected_revision_and_never_promotes_an_older_copy():
    for latest in range(1, 6):
        revisions = range(1, latest + 1)
        for size in range(latest + 1):
            for withdrawn in combinations(revisions, size):
                statuses = {}
                for rev in revisions:
                    stopped = rev in withdrawn
                    if stopped:
                        request = ControlledWithdrawal(
                            expected_context=CONTEXT, code="DW-1", revision=str(rev), reason="Stop"
                        )
                        db = Mock()
                        db.execute.return_value.fetchone.return_value = {"revision": rev}
                        result = controlled._withdraw(db, ACTOR, "documents", request)
                        assert result == {"code": "DW-1", "revision": str(rev)}
                        assert db.execute.call_args.args[1] == ("Stop", *ACTOR, "documents", "DW-1", rev)
                        db.execute.return_value.fetchone.return_value = None
                        with pytest.raises(ControlledConflict, match="stale_publication"):
                            controlled._withdraw(db, ACTOR, "documents", request)
                    row = {
                        "code": "DW-1",
                        "revision": rev,
                        "kind": "drawing",
                        "label": str(rev),
                        "title": "Bracket",
                        "scope": {},
                        "reason": "Update",
                        "actor_sid": ACTOR[0],
                        "actor_name": ACTOR[1],
                        "recorded_at": NOW,
                        "withdrawn_sid": ACTOR[0] if stopped else None,
                        "withdrawn_name": ACTOR[1],
                        "withdrawn_at": NOW,
                        "withdrawal_reason": "Stop" if stopped else None,
                        "latest_revision": latest,
                        "latest_label": str(latest),
                    }
                    statuses[rev] = controlled_read._item(row).publication.status
                assert {n for n, s in statuses.items() if s == "current"} == {latest} - set(withdrawn)
                assert {n for n, s in statuses.items() if s == "withdrawn"} == set(withdrawn)
                assert {n for n, s in statuses.items() if s == "superseded"} == set(revisions) - {latest} - set(
                    withdrawn
                )


def test_only_live_open_responses_or_reasoned_corrections_advance_the_saved_version():
    for previous, next_stage, withdrawn, delta in product(
        (None, "draft", "complete", "correct"), ("draft", "complete", "correct"), (False, True), (-1, 0, 1)
    ):
        version = 0 if previous is None else 2
        if version + delta < 0:
            continue
        value = ControlledSubmission.model_validate_json(
            json.dumps(
                {
                    "expected_context": CONTEXT,
                    "link_id": IDENTITY,
                    "expected_version": str(version + delta),
                    "stage": next_stage,
                    "answers": [],
                    "signed": next_stage != "draft",
                    "reason": "Correct scale" if next_stage == "correct" else "",
                }
            )
        )
        signed = previous in {"complete", "correct"}
        allowed = {"correct"} if signed else {"draft", "complete"}
        if delta or next_stage not in allowed:
            refusal = "stale_response"
        elif withdrawn and not signed:
            refusal = "withdrawn_form"
        else:
            value.validate_transition(version, previous, withdrawn=withdrawn)
            continue
        with pytest.raises(ControlledConflict, match=refusal):
            value.validate_transition(version, previous, withdrawn=withdrawn)


def _file(data, media="application/pdf"):
    return ControlledFile(sha256=sha256(data).hexdigest(), byte_length=len(data), media_type=media)


def test_chunk_boundaries_reassemble_exactly_and_refuse_short_or_replaced_prefixes():
    for length in (
        1,
        2,
        3,
        CHUNK_BYTES - 1,
        CHUNK_BYTES,
        CHUNK_BYTES + 1,
        2 * CHUNK_BYTES - 1,
        2 * CHUNK_BYTES,
        2 * CHUNK_BYTES + 1,
    ):
        data = (bytes(range(251)) * (length // 251 + 1))[:length]
        file = _file(data)
        chunks = []
        for offset in range(0, length, CHUNK_BYTES):
            db = Mock()
            db.execute.return_value.fetchall.return_value = chunks
            part = data[offset : offset + CHUNK_BYTES]
            upload = ControlledUpload(
                expected_context=CONTEXT,
                upload_id=IDENTITY,
                offset=offset,
                file=file,
                data_base64=base64.b64encode(part).decode("ascii"),
            )
            assert controlled_content.candidate(db, ACTOR[0], upload) == data[: offset + len(part)]
            assert db.execute.call_args.args[1][::2] == (ACTOR[0], offset)
            assert str(db.execute.call_args.args[1][1]) == IDENTITY
            if chunks:
                for mutation in (chunks[1:], [chunks[0] | {"file_sha256": "b" * 64}, *chunks[1:]]):
                    db.execute.return_value.fetchall.return_value = mutation
                    with pytest.raises(ControlledConflict, match="upload_changed"):
                        controlled_content.candidate(db, ACTOR[0], upload)
            db.execute.return_value.fetchall.return_value = chunks
            wrong = part[:-1] if len(part) > 1 else part + b"x"
            broken = upload.model_copy(update={"data_base64": base64.b64encode(wrong).decode("ascii")})
            with pytest.raises(ControlledConflict, match="invalid_original"):
                controlled_content.candidate(db, ACTOR[0], broken)
            chunks.append(
                {"content": part, "file_sha256": file.sha256, "byte_length": length, "media_type": file.media_type}
            )


def test_managed_bytes_round_trip_across_formats_and_reject_wrong_length_type_or_content():
    fixtures = []
    for format_name in ("PNG", "JPEG"):
        for width, height in [(1, 1), (17, 29), (63, 7)]:
            output = BytesIO()
            Image.new("RGB", (width, height), color=(width, height, 5)).save(output, format_name)
            fixtures.append((output.getvalue(), "image/" + format_name.lower(), 1))
    for pages in (1, 2, 63, 64, 65):
        output = BytesIO()
        writer = PdfWriter()
        for _ in range(pages):
            writer.add_blank_page(width=300, height=240)
        writer.write(output)
        fixtures.append((output.getvalue(), "application/pdf", pages))
    for data, mime, pages in fixtures:
        file = _file(data, mime)
        if pages > 64:
            with pytest.raises(ControlledConflict, match="invalid_original"):
                controlled_content.validate_original(file, data)
            continue
        assert controlled_content.validate_original(file, data) == pages
        query = ControlledContentQuery(expected_context=CONTEXT, code="DW-1", revision="3", sha256=file.sha256)
        db = Mock()
        envelope = {"context": CONTEXT, "contract": "companion-v1"}
        for content in [data, data[:-1], data[:-1] + bytes([data[-1] ^ 1])]:
            db.execute.return_value.fetchone.return_value = {
                "definition": _definition(file=file.model_dump(), pages=pages),
                "content": content,
            }
            if content == data:
                saved = controlled_read.content(db, envelope, query)
                assert db.execute.call_args.args[1] == ("DW-1", 3, file.sha256)
                assert saved.file == file
                assert base64.b64decode(saved.data_base64, validate=True) == data
            else:
                with pytest.raises(StoreConflict):
                    controlled_read.content(db, envelope, query)
                with pytest.raises(ControlledConflict, match="invalid_original"):
                    controlled_content.validate_original(file, content)
        for wrong in {"application/pdf", "image/jpeg", "image/png"} - {mime}:
            with pytest.raises(ControlledConflict, match="invalid_original"):
                controlled_content.validate_original(_file(data, wrong), data)


def test_document_sources_track_exact_page_type_and_status_when_files_repeat_across_steps():
    source = SopDocumentSource(code="DW-1", revision="3", sha256=DIGEST, page=1)
    for pages, kind, mime, lifecycle in product(
        (1, 2, 64),
        ("drawing", "sop"),
        ("application/pdf", WORD_MIME, "image/png"),
        ("current", "superseded", "withdrawn", "newer withdrawn", "missing", "wrong file", "wrong definition"),
    ):
        db = Mock()
        row = {
            "code": "DW-1",
            "revision": 3,
            "pages": pages,
            "kind": kind,
            "media_type": mime,
            "withdrawn": lifecycle == "withdrawn",
            "stopped": lifecycle in {"withdrawn", "newer withdrawn"},
            "latest": 4 if lifecycle in {"superseded", "newer withdrawn"} else 3,
            "file_sha256": "b" * 64 if lifecycle == "wrong file" else DIGEST,
            "digest": "b" * 64 if lifecycle == "wrong definition" else DIGEST,
        }
        db.execute.return_value = [] if lifecycle == "missing" else [row]
        references = {
            1: source,
            3: source.model_copy(update={"page": 2}),
            5: source.model_copy(update={"page": 64}),
            6: source.model_copy(update={"manual": True}),
        }
        states = sop_sources._status(db, references)
        assert [status.step for status in states] == list(references)
        for status in states:
            eligible = {1}
            if pages >= 2:
                eligible.add(3)
            if pages == 64:
                eligible.add(5)
            if kind == "sop" and mime != "image/png":
                eligible.add(6)
            expected = {
                "current": "current",
                "superseded": "superseded",
                "withdrawn": "withdrawn",
                "newer withdrawn": "superseded",
            }.get(lifecycle, "unavailable")
            assert status.state == (expected if status.step in eligible else "unavailable")
            assert status.current_revision == (None if lifecycle == "missing" or row["stopped"] else str(row["latest"]))


def test_attach_only_the_selected_employees_complete_image_and_keep_inherited_media_exact():
    actor = SimpleNamespace(sid=ACTOR[0])
    for image_type in ("PNG", "JPEG"):
        output = BytesIO()
        Image.new("RGB", (320, 180), color="teal").save(output, image_type)
        raw = output.getvalue()
        media = SopMedia(
            sha256=sha256(raw).hexdigest(),
            mime="image/" + image_type.lower(),
            size=len(raw),
            role="show",
            alt="Left edge",
        )
        for purpose in ("instruction", "evidence"):
            upload = sop_media.SopUpload(
                expected_context=CONTEXT,
                sha256=media.sha256,
                size=len(raw),
                part=0,
                data=base64.b64encode(raw).decode("ascii"),
                purpose=purpose,
            )
            part = {"bytes": base64.b64decode(upload.data, validate=True), "part": upload.part}
            db = Mock()
            db.execute.return_value.fetchall.return_value = [part]
            sop_media.bind_media(db, actor, [media, media.model_copy(update={"alt": "Other view"})], purpose=purpose)
            key = (actor.sid, media.sha256, purpose)
            assert [call.args[1] for call in db.execute.call_args_list] == [key, (media.sha256, raw), key]
            for broken in (
                [],
                [part, part],
                [part | {"part": 1}],
                [part | {"bytes": raw[:-1]}],
                [part | {"bytes": bytes([raw[0] ^ 1]) + raw[1:]}],
            ):
                db = Mock()
                db.execute.return_value.fetchall.return_value = broken
                with pytest.raises(LeanConflict, match="sop_media"):
                    sop_media.bind_media(db, actor, [media], purpose=purpose)
                assert [call.args[1] for call in db.execute.call_args_list] == [key]
        for saved in (None, raw, raw[:-1], raw[:-1] + bytes([raw[-1] ^ 1])):
            db = Mock()
            db.execute.return_value.fetchone.return_value = {"bytes": saved} if saved is not None else None
            if saved == raw:
                assert sop_media.retained_bytes(db, media) == raw
            else:
                with pytest.raises(LeanConflict, match="sop_media"):
                    sop_media.retained_bytes(db, media)
            assert db.execute.call_args.args[1] == (media.sha256,)
        for duplicate in ({"size": len(raw) + 1}, {"mime": "video/mp4"}, {"duration_ms": 10}):
            db = Mock()
            db.execute.return_value.fetchone.return_value = {"bytes": raw}
            with pytest.raises(LeanConflict, match="sop_media"):
                sop_media.bind_media(
                    db,
                    actor,
                    [media, media.model_copy(update=duplicate)],
                    purpose="instruction",
                    inherited={media.sha256},
                )


def test_attachment_parts_obey_the_declared_length_and_separate_the_evidence_limit():
    for length in (1, 119999, 120000, 120001, 179999, 180000, 180001, 360000, 360001):
        raw = (bytes(range(256)) * (length // 256 + 1))[:length]
        for purpose in ("evidence", "instruction"):
            for index, offset in enumerate(range(0, length, 180000)):
                part = raw[offset : offset + 180000]
                for delta in (-1, 0, 1):
                    candidate = part[:-1] if delta < 0 else part + b"x" * delta
                    args = dict(
                        expected_context=CONTEXT,
                        sha256=sha256(raw).hexdigest(),
                        size=length,
                        part=index,
                        data=base64.b64encode(candidate).decode("ascii"),
                        purpose=purpose,
                    )
                    if delta or (purpose == "evidence" and length > 120000):
                        with pytest.raises(ValidationError):
                            sop_media.SopUpload(**args)
                    else:
                        accepted = sop_media.SopUpload(**args)
                        assert base64.b64decode(accepted.data, validate=True) == part
