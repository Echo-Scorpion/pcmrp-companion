"""Signed final approvals and a complete synthetic database restore, without a physical issue."""

import base64
import os
import subprocess
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.service import sop_approval_pdfs, sop_approval_render, user_schema
from book_builder.service.lean_values import LeanConflict
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_controlled_service import crew, upload  # noqa: F401
from pilot_tests.test_controlled_word import MIME, document
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import review, stage
from pilot_tests.test_sop_sites import DENIED, NORTH, SOUTH, configure
from pilot_tests.test_source_publication import store  # noqa: F401

ROUTE = "sop-approval-pdfs"
FIRST = dict(procedure_id="INS-10", revision="1")
REVIEW = dict(**FIRST, decision="approve", reviewed_languages=["en", "es"], note="Read both")
SPANISH = dict(language="es", volume=1)


def _create(call, **changes):
    content = procedure(**changes).model_dump(mode="json")
    assert call("save-procedure", expected_revision="0", expected_status=None, content=content)[0] == 200


def test_only_the_final_reviewer_freezes_all_languages_once_and_preserves_history(lean, policy_instance, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OPERATOR.sid])
    _create(call, signoffs=2)
    assert call(ROUTE, **FIRST) == DENIED
    assert call("review-procedure", **REVIEW)[1]["outcome"] == "reviewing"
    assert call(ROUTE, **FIRST) == DENIED
    with policy_instance.connect() as db:
        assert not db.execute("SELECT 1 FROM companion_service.sop_approval_pdfs").fetchone()
    command = str(uuid4())
    result = call("review-procedure", OPERATOR.sid, command=command, **REVIEW)
    assert result[1]["outcome"] == "approved"
    listing = call(ROUTE, **FIRST)[1]
    assert not listing.get("data")
    assert listing["approved_by"] == "Jules"
    assert [item["language"] for item in listing["items"]] == ["en", "es"]
    spanish = call(ROUTE, OPERATOR.sid, **FIRST, file=SPANISH)[1]
    assert spanish["items"] == listing["items"][1:]
    raw = base64.b64decode(spanish["data"], validate=True)
    assert sha256(raw).hexdigest() == spanish["items"][0]["sha256"]
    assert len(raw) == spanish["items"][0]["size"]
    assert call(ROUTE, **FIRST, file=dict(language="fr", volume=1)) == DENIED
    assert call(ROUTE, **FIRST, file=dict(language="es", volume=2)) == DENIED
    assert publish(call, "1", title="A new gauge") == "2"
    monkeypatch.setattr(sop_approval_render, "render", lambda *_: pytest.fail("Never regenerate retained bytes"))
    assert call("review-procedure", OPERATOR.sid, command=command, **REVIEW) == result
    earlier = call(ROUTE, **FIRST, file=SPANISH)[1]
    assert earlier["state"] == dict(current="2", archived=False, held=False)
    assert earlier["data"] == spanish["data"]
    with policy_instance.connect() as db:
        assert db.execute("SELECT count(*) AS n FROM companion_service.sop_approval_pdfs").fetchone()["n"] == 4
        assert not db.execute("SELECT 1 FROM companion_service.sop_copies").fetchone()
    enable("procedures")
    with pytest.raises(Forbidden):
        call(ROUTE, OPERATOR.sid, **FIRST, file=SPANISH)


def test_archived_history_can_follow_signed_neighbors_without_restoring_or_reprinting(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    original = call(ROUTE, **FIRST, file=SPANISH)[1]
    assert original["previous_revision"] is None and original["next_revision"] is None
    publish(call, "1", title="Second gauge")
    publish(call, "2", title="Third gauge")
    assert (
        call(
            "sop-set-archived",
            procedure_id="INS-10",
            revision="3",
            expected_version="0",
            archived=True,
            reason="Old station",
        )[0]
        == 200
    )
    for revision, previous, following in [("3", "2", None), ("2", "1", "3"), ("1", None, "2")]:
        listing = call(ROUTE, procedure_id="INS-10", revision=revision)[1]
        assert listing["previous_revision"] == previous and listing["next_revision"] == following
        assert listing["state"] == {"archived": True, "current": None, "held": False}
        assert not listing.get("data")
    assert call(ROUTE, **FIRST, file=SPANISH)[1]["data"] == original["data"]
    assert call("procedure", **FIRST) == DENIED
    with pytest.raises(Forbidden):
        call(ROUTE, OPERATOR.sid, **FIRST, file=SPANISH)


def test_attachments_require_a_signed_revision_and_separate_documents_access_even_when_archived(lean, crew):  # noqa: F811
    call, enable = lean
    request, _, _ = crew
    enable("procedures", supervisors=[OTHER])
    enable("documents")
    word = document()
    file = upload(request, word, MIME)
    assert request("/documents/approve", **(file | {"kind": "sop"}))[0] == 200
    manual = dict(code="WELD", revision="1", manual=True, page=1, sha256=file["sha256"])
    photo, raw = picture()
    stage(call, photo, raw)
    inset, embedded = picture("navy", alt="Edge")
    image = dict(mime=inset["mime"], alt=inset["alt"], data=base64.b64encode(embedded).decode())
    step = visual_content(media=[photo], photo=image, document_source=manual)
    _create(call, translations=[], steps=[step])
    assert call(ROUTE, **FIRST, include_attachments=True) == DENIED
    assert review(call)[1]["outcome"] == "approved"
    assert "attachments" not in call(ROUTE, **FIRST)[1]
    assert call("sop-set-archived", **FIRST, expected_version="0", archived=True, reason="Work moved")[0] == 200
    info = call(ROUTE, **FIRST, include_attachments=True)[1]
    assert info["state"]["archived"] and "data" not in info
    (attached,) = info["attachments"]
    assert attached["step"] == 1 and attached["document_source"] == manual
    assert [asset["sha256"] for asset in attached["media"]] == [inset["sha256"], photo["sha256"]]
    assert call(ROUTE, **FIRST, media_sha256=manual["sha256"]) == DENIED
    for meta, original in ((photo, raw), (inset, embedded)):
        media = call(ROUTE, **FIRST, media_sha256=meta["sha256"])[1]
        assert "attachments" not in media and "WELD" not in str(media)
        assert base64.b64decode(media["media_data"], validate=True) == original
        with pytest.raises(Forbidden):
            call(ROUTE, OPERATOR.sid, **FIRST, media_sha256=meta["sha256"])
    assert "WELD" not in str(call(ROUTE, OTHER, **FIRST, include_attachments=True))
    enable("documents", off=True)
    hidden = call(ROUTE, **FIRST, include_attachments=True)[1]
    assert "WELD" not in str(hidden) and "document_source" not in str(hidden)
    assert hidden["attachments"][0]["media"] == attached["media"]
    assert hidden["items"] == info["items"]


def test_revoking_a_supervisors_site_denies_the_history_and_the_exact_pdf(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="South / Mill")
    assert call(ROUTE, OTHER, **FIRST, file=SPANISH)[0] == 200
    configure(call, NORTH, SOUTH)
    assert call(ROUTE, OTHER, **FIRST) == DENIED
    assert call(ROUTE, OTHER, **FIRST, include_attachments=True) == DENIED
    assert call(ROUTE, OTHER, **FIRST, media_sha256="b" * 64) == DENIED
    assert call(ROUTE, OTHER, **FIRST, file=SPANISH) == DENIED
    assert call(ROUTE, ADMIN.sid, **FIRST, file=SPANISH)[0] == 200


def test_a_failed_archive_rolls_back_the_review_its_scope_and_the_receipt(lean, policy_instance, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures")
    _create(call)
    command = str(uuid4())
    retain = sop_approval_pdfs.retain

    with sop_approval_pdfs._RENDERER:
        assert call("review-procedure", command=command, **REVIEW) == (409, {"error": "sop_copy_busy"})

    def fail(*args):
        retain(*args)
        raise LeanConflict("sop_output")

    with monkeypatch.context() as patch:
        patch.setattr(sop_approval_pdfs, "retain", fail)
        assert call("review-procedure", command=command, **REVIEW) == (409, {"error": "sop_output"})
    with policy_instance.connect() as db:
        assert not db.execute("SELECT 1 FROM companion_service.lean_reviews").fetchone()
        assert not db.execute("SELECT 1 FROM companion_service.sop_approval_pdfs").fetchone()
        assert not db.execute("SELECT 1 FROM companion_service.sop_read_subjects").fetchone()
        assert not db.execute(
            "SELECT 1 FROM companion_service.lean_commands WHERE command_id=%s", (command,)
        ).fetchone()
    assert call("review-procedure", command=command, **REVIEW)[1]["outcome"] == "approved"
    assert call(ROUTE, **FIRST, file=SPANISH)[0] == 200


def test_prior_approval_remains_valid_without_synthesizing_a_file(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures")
    with monkeypatch.context() as prior:
        prior.setattr(sop_approval_pdfs, "has_approval_pdfs", lambda db: False)
        publish(call)
    assert call("procedure", OPERATOR.sid, **FIRST)[0] == 200
    assert call(ROUTE, **FIRST)[1]["items"] == []
    assert call(ROUTE, **FIRST, file=SPANISH) == DENIED
    assert publish(call, "1", title="Next gauge") == "2"
    assert call(ROUTE, **FIRST)[1]["items"] == []
    assert call(ROUTE, procedure_id="INS-10", revision="2", file=SPANISH)[0] == 200


# Allow both bounded 60-second tools and database cleanup to finish. Interrupting
# DROP DATABASE mid-checkpoint can race the next fixture's cleanup on a busy host.
@pytest.mark.timeout(180, func_only=True)
def test_database_restore_preserves_the_approval_signature_bytes_and_append_only_rights(
    lean,  # noqa: F811
    crew,  # noqa: F811
    users,  # noqa: F811
    operations,  # noqa: F811
    workspace,  # noqa: F811
    policy_instance,
    local_postgres,
):
    call, enable = lean
    enable("procedures")
    publish(call)
    original = call(ROUTE, **FIRST, file=SPANISH)[1]
    # Segmented document originals must survive the same owner backup and restore.
    request, _, _ = crew
    enable("documents")
    text = b"Fixture note\n" * 20000
    document_change = upload(request, text, "text/plain")
    assert request("/documents/approve", **document_change)[0] == 200
    # The same restore must include the signed customer history, not just the order snapshots.
    from pilot_tests.test_sales_customers_service import CONTACT, DOCK, HEADER, find, write

    enable("sales")
    send, _, _ = users
    generation = find(send)["generation_id"]
    status, customer = write(operations, send, generation)
    assert status == 200
    # A closed ECN must stay closed after recovery, with its original decision still available.
    from book_builder.service.ecn_declines import declined_items
    from book_builder.service.part_ecn import latest_part_ecn
    from pilot_tests.test_ecn_approval_batch import part

    submitted = part(workspace, "QA-PART")
    decision = submitted | dict(action="decline_part", reason="Keep the original specification")
    assert workspace(write=True, **decision)[0] == 200
    restored = "approval_restore_" + uuid4().hex
    connection = conninfo_to_dict(local_postgres.conninfo)
    env = local_postgres.environment | {
        "PGHOST": connection["host"],
        "PGPORT": connection["port"],
        "PGUSER": connection["user"],
        "PGPASSWORD": connection["password"],
    }
    source = conninfo_to_dict(policy_instance.conninfo)
    bins = Path(local_postgres.executable).parent
    suffix = ".exe" if os.name == "nt" else ""
    archive = local_postgres.root / (restored + ".dump")
    subprocess.run(
        [str(bins / ("pg_dump" + suffix)), "-Fc", "-f", str(archive), source["dbname"]],
        env=env,
        check=True,
        timeout=60,
        capture_output=True,
    )
    with psycopg.connect(local_postgres.conninfo, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(restored)))
        try:
            subprocess.run(
                [str(bins / ("pg_restore" + suffix)), "--exit-on-error", "-d", restored, str(archive)],
                env=env,
                check=True,
                timeout=60,
                capture_output=True,
            )
            from psycopg.rows import dict_row

            with psycopg.connect(
                make_conninfo(local_postgres.conninfo, dbname=restored), row_factory=dict_row
            ) as copied:
                copied.execute(sql.SQL("SET ROLE {}").format(sql.Identifier(source["user"])))
                user_schema.verify_users_extension(copied)
                assert latest_part_ecn(copied, "QA-PART") is None
                history = latest_part_ecn(copied, "QA-PART", submitted["proposal_id"])
                assert history["status"] == "declined"
                (closed,) = declined_items(copied, "part")
                assert (
                    closed["proposal_id"] == submitted["proposal_id"] and closed["decline_reason"] == decision["reason"]
                )
                assert not copied.execute(
                    "SELECT has_table_privilege(current_user,'companion_service.bom_workspace_events','UPDATE,DELETE') AS writable"
                ).fetchone()["writable"]
                entry = copied.execute(
                    "SELECT actor_sid, generation_id, additions FROM companion_service.sales_customer_revisions "
                    "WHERE customer_id=%s AND revision=1",
                    (customer["customer_id"],),
                ).fetchone()
                assert entry["actor_sid"] == OPERATOR.sid and entry["generation_id"] == generation
                assert entry["additions"] == {"header": HEADER, "contacts": [CONTACT], "addresses": [DOCK]}
                with pytest.raises(psycopg.errors.InsufficientPrivilege), copied.transaction():
                    copied.execute("DELETE FROM companion_service.sales_customer_revisions")
                parts = copied.execute(
                    "SELECT p.content FROM companion_service.controlled_parts p "
                    "JOIN companion_service.controlled_files f USING(stream_id) "
                    "WHERE f.sha256=%s ORDER BY p.position",
                    (document_change["sha256"],),
                ).fetchall()
                assert len(parts) == 2 and b"".join(row["content"] for row in parts) == text
                with pytest.raises(psycopg.errors.InsufficientPrivilege), copied.transaction():
                    copied.execute("DELETE FROM companion_service.controlled_parts")
                row = copied.execute(
                    "SELECT r.actor_sid,r.outcome,r.reviewed_at,p.bytes,p.sha256,p.source_sha256 "
                    "FROM companion_service.sop_approval_pdfs p JOIN companion_service.lean_reviews r "
                    "USING(procedure_id,revision,ordinal) WHERE p.procedure_id='INS-10' AND p.revision=1 "
                    "AND p.language='es' AND p.volume=1"
                ).fetchone()
                assert (row["actor_sid"], row["outcome"]) == (ADMIN.sid, "approved")
                assert row["bytes"] == base64.b64decode(original["data"], validate=True)
                assert sha256(row["bytes"]).hexdigest() == row["sha256"] == original["items"][0]["sha256"]
                assert row["source_sha256"] == sop_approval_pdfs.source_digest(copied, "INS-10", "1")
                with pytest.raises(psycopg.errors.InsufficientPrivilege), copied.transaction():
                    copied.execute("DELETE FROM companion_service.sop_approval_pdfs")
        finally:
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(restored)))
            archive.unlink(missing_ok=True)
