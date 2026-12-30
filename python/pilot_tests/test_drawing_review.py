"""Signed Companion drawing decisions against owned PostgreSQL and synthetic, retained PDFs."""

import hashlib
import json
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.drawing_review_values import DrawingCopiesResult, DrawingReviewResult
from book_builder.service.library_resources import LibraryError
from book_builder.service.store import Forbidden
from pilot_tests import test_bom_workspace as bom
from pilot_tests import test_library_api as api
from tests import test_service_library_publication as versions

store = api.store
policies = api.policies
attempt = api.attempt
completed_attempt = api.completed_attempt
publications = api.publications
library = api.library
admitted = api.admitted
signing_key = api.signing_key
operations = api.operations
workspace = bom.workspace
engineering = bom.engineering


def selection(generation):
    return dict(resource_id=generation.resource.resource_id, generation_id=generation.generation_id)


def original(generation):
    file = generation.metadata()["files"][0]
    return dict(
        **selection(generation),
        item_id=file["itemId"],
        sha256=file["artifact"]["sha256"],
        byte_length=file["artifact"]["byte_length"],
    )


@pytest.fixture
def saved(operations, policies, library):
    bom.publish(policies, quantity=2.75)
    return original(library[1])


def review(workspace, number="ROOT", **query):
    status, body = workspace("drawing_review", part_number=number, published_only=False, **query)
    assert status == 200
    return DrawingReviewResult.model_validate(body["result"]).model_dump()


def decision(workspace, ref, revision="B", number="ROOT"):
    return dict(
        part_number=number,
        review_token=review(workspace, number)["review_token"],
        reason="Checked signed sheet",
        original=ref,
        drawing_number="D-037",
        drawing_revision=revision,
    )


def approve(workspace, ref, **options):
    fields = decision(workspace, ref, **options)
    status, result = workspace("approve_drawing", write=True, **fields)
    assert status == 200 and result["result"]["status"] == "approved"
    fields.pop("drawing_number")
    fields.pop("drawing_revision")
    return dict(fields, review_token=review(workspace, fields["part_number"])["review_token"])


def publish(workspace, ref, **options):
    fields = approve(workspace, ref, **options)
    status, result = workspace("publish_drawing", write=True, **fields)
    assert status == 200 and result["result"]["status"] == "published"


def compare(workspace, generation, *refs):
    status, body = workspace("drawing_copies", sid=bom.OPERATOR.sid, **selection(generation), copies=list(refs))
    assert status == 200
    return DrawingCopiesResult.model_validate_json(json.dumps(body["result"])).model_dump(mode="json")["rows"]


def replace_pdf(completed_attempt, publications):
    folder = completed_attempt[0] / "generation"
    path = folder / "generation.json"
    manifest = json.loads(path.read_bytes())
    file = manifest["files"][0]
    pdf = folder / file["storageKey"]
    before = pdf.read_bytes()
    after = before.replace(b"144", b"146", 1)
    assert before != after
    pdf.write_bytes(after)
    file["artifact"]["sha256"] = hashlib.sha256(after).hexdigest()
    path.write_text(json.dumps(manifest))
    versions.next_candidate(completed_attempt)
    return versions.publish(publications, completed_attempt, expected_generation=publications.current().generation_id)


def test_publication_is_separate_restricted_replayable_and_withdrawable(saved, workspace, library):
    before = review(workspace)
    assert before["basis"]["source_revision"] == "R1"
    assert before["basis"]["bom_revision"] is None and before["release"] is None
    fields = decision(workspace, saved)
    with pytest.raises(Forbidden):
        workspace("approve_drawing", write=True, sid=bom.OPERATOR.sid, **fields)
    key = str(uuid4())
    first = workspace("approve_drawing", write=True, key=key, **fields)
    assert first[0] == 200 and first[1]["result"]["status"] == "approved"
    assert workspace("approve_drawing", write=True, key=key, **fields) == first
    assert workspace("approve_drawing", write=True, **fields)[0] == 409
    assert workspace("approve_drawing", write=True, key=key, **dict(fields, reason="different"))[0] == 409
    pending = review(workspace)
    assert pending["release"]["published_at"] is None
    assert pending["release"]["print_basis"] == "not_matched"
    assert review(workspace, sid=bom.OPERATOR.sid)["release"] is None
    default = workspace("drawing_review", part_number="ROOT")[1]["result"]
    assert all(default[field] is None for field in ("release", "basis", "attention", "review_token"))
    assert not workspace("history", parent_part_number="ROOT", source_revision="R1")[1]["result"]["rows"]
    assert (
        workspace(
            "publish_drawing",
            write=True,
            part_number="ROOT",
            original=saved,
            review_token=pending["review_token"],
            reason="For floor review",
        )[0]
        == 200
    )
    floor = review(workspace, sid=bom.OPERATOR.sid)
    assert floor["review_token"] is None and floor["release"]["published_at"]
    assert floor["release"]["drawing_revision"] == "B" and "actor_name" not in str(floor)
    assert compare(workspace, library[1], saved)[0]["outcome"] == "unchanged"
    assert (
        workspace(
            "withdraw_drawing",
            write=True,
            part_number="ROOT",
            reason="Verify tooling",
            review_token=review(workspace)["review_token"],
        )[0]
        == 200
    )
    assert review(workspace, sid=bom.OPERATOR.sid) == default
    assert review(workspace)["attention"] == "withdrawn"
    assert compare(workspace, library[1], saved)[0]["outcome"] == "no_release"


def test_changed_digest_and_new_release_never_mutate_the_previous_copy(
    saved, library, workspace, publications, completed_attempt
):
    publish(workspace, saved)
    old = library[1].read_pdf("one")
    stale = decision(workspace, saved)
    current = replace_pdf(completed_attempt, publications)
    assert review(workspace)["attention"] == "recheck"
    assert review(workspace, sid=bom.OPERATOR.sid)["release"] is None
    assert workspace("approve_drawing", write=True, **stale)[0] == 409
    assert compare(workspace, current, saved)[0]["outcome"] == "no_release"
    publish(workspace, original(current), revision="C")
    a, b = compare(workspace, current, saved, original(current))
    assert a["outcome"] == "superseded" and b["outcome"] == "unchanged"
    assert a["edition"]["drawing_revision"] == "B" and a["replacement"]["drawing_revision"] == "C"
    assert a["current"]["sha256"] != saved["sha256"]
    assert publications.retained(saved["generation_id"]).read_pdf("one") == old


def test_catalog_rotation_keeps_the_approved_original_and_ambiguous_relationships_stay_unlinked(
    saved, workspace, publications, completed_attempt
):
    fields = approve(workspace, saved)
    versions.next_candidate(completed_attempt)
    current = versions.publish(publications, completed_attempt, expected_generation=saved["generation_id"])
    assert workspace("publish_drawing", write=True, **fields)[0] == 409
    fields["review_token"] = review(workspace)["review_token"]
    assert workspace("publish_drawing", write=True, **fields)[0] == 200
    assert review(workspace)["release"]["original"]["generation_id"] == saved["generation_id"]
    assert compare(workspace, current, saved)[0]["outcome"] == "unchanged"
    publish(workspace, original(current), number="SUB")
    row = compare(workspace, current, saved)[0]
    assert row["outcome"] == "ambiguous" and row["current"] is None


def test_unpublished_copies_rely_on_exact_ids_and_bytes_only(saved, workspace, publications, completed_attempt):
    current = replace_pdf(completed_attempt, publications)
    forged = dict(saved, sha256="b" * 64)
    old, invalid = compare(workspace, current, saved, forged)
    assert old["outcome"] == "changed" and old["edition"] is None
    assert invalid["outcome"] == "unverified" and invalid["current"] is None
    assert (
        workspace(
            "drawing_copies", copies=[saved], resource_id=saved["resource_id"], generation_id=saved["generation_id"]
        )[0]
        == 409
    )
    for refs in ([saved, saved], [dict(saved, resource_id=str(uuid4()))], []):
        with pytest.raises(Rejected, match="request_json"):
            workspace("drawing_copies", **selection(current), copies=refs)


def test_guards_exact_content_and_authority(saved, workspace, library):
    assert review(workspace, "MISSING")["review_token"] is None
    for invalid in (dict(saved, item_id="other"), dict(saved, sha256="b" * 64), dict(saved, byte_length=1)):
        assert workspace("approve_drawing", write=True, **decision(workspace, invalid))[0] == 409
    fields = decision(workspace, saved)
    for extra in (dict(reason=" "), dict(drawing_revision=" B"), dict(vault_user="external")):
        with pytest.raises(Rejected, match="request_json"):
            workspace("approve_drawing", write=True, **dict(fields, **extra))
    generation = library[1]
    (generation.directory / generation.metadata()["files"][0]["storageKey"]).write_bytes(b"Changed on disk")
    with pytest.raises(LibraryError):
        workspace("approve_drawing", write=True, **fields)
    assert review(workspace)["release"] is None
    library[-1].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (bom.OPERATOR.sid,))
    with pytest.raises(Forbidden):
        review(workspace, sid=bom.OPERATOR.sid)


@pytest.mark.parametrize("effective,future", [("2025-01-02", False), ("2099-01-02", True)])
def test_bom_approval_changes_the_scope_and_future_work_is_not_published(
    saved, workspace, engineering, effective, future
):
    publish(workspace, saved)
    root = bom.detail(engineering, "ROOT")
    assert engineering("save", bom.change(root))[0] == 200
    fields = dict(
        parent_part_number="ROOT",
        source_revision="R1",
        expected_revision=1,
        source_fingerprint=root["source_fingerprint"],
        reason="Review assembly",
        effective_date=effective,
        serial_scope="12-14",
    )
    assert workspace("submit", write=True, **fields)[0] == 200
    assert workspace("approve", write=True, **fields)[0] == 200
    assert review(workspace, sid=bom.OPERATOR.sid)["release"] is None
    assert review(workspace)["basis"]["bom_revision"]
    assert review(workspace)["basis"]["serial_scope"] == "12-14"
    command = approve(workspace, saved)
    assert workspace("publish_drawing", write=True, **command)[0] == (409 if future else 200)
    assert bool(review(workspace, sid=bom.OPERATOR.sid)["release"]) is not future
