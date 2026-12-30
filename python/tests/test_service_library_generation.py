"""A candidate library contains exactly its admitted, verified PDF bytes."""

import hashlib
import json
import os
from contextlib import closing, contextmanager
from io import BytesIO
from pathlib import Path

import pytest
from pypdf import PdfWriter

from book_builder.drawing_manager import DrawingManager
from book_builder.service.library_catalog import LibraryCatalog
from book_builder.service.library_generation import (
    LibraryError,
    LibraryResource,
    prepare_library_generation,
)
from book_builder.service.library_inventory import LEGACY_SELECT, SELECT, review_library_capture


def pdf_bytes():
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=144)
    writer.write(output)
    return output.getvalue()


RESOURCE = LibraryResource("c5edfe09-84e8-46a0-9623-5ec8ed871843", "test-drive", "pdfs")
BASE = "https://graph.microsoft.com/v1.0/drives/test-drive/root/delta"


def capture(data, extra=()):
    def folder(key, name, parent=None):
        value = {"id": key, "name": name, "folder": {}, "parentReference": {"driveId": "test-drive"}}
        if parent is None:
            value["root"] = {}
        else:
            value["parentReference"]["id"] = parent
        return value

    return {
        "schema": "engineering-delta-capture-1",
        "driveId": "test-drive",
        "folderId": "pdfs",
        "observedAtUtc": "2026-10-28T18:00:00Z",
        "completedAtUtc": "2026-10-28T18:00:01Z",
        "pages": [
            {
                "requestUrl": BASE + "?$top=200&$select=" + SELECT,
                "response": {
                    "value": [
                        folder("root", "root"),
                        folder("pdfs", "PDFs", "root"),
                        {
                            "id": "drawing-a",
                            "name": "A-Layout2.pdf",
                            "file": {},
                            "parentReference": {"driveId": "test-drive", "id": "pdfs"},
                            "size": len(data),
                            "eTag": "version-1",
                        },
                        *extra,
                    ],
                    "@odata.deltaLink": BASE + "?token=complete",
                },
            }
        ],
    }


def encoded(value):
    return json.dumps(value).encode()


@contextmanager
def download(data, selected):
    assert selected.item_id == "drawing-a"
    assert selected.e_tag == "version-1"
    with BytesIO(data) as stream:
        yield stream


def prepare(tmp_path, data=None, raw=None, provider=None):
    data = pdf_bytes() if data is None else data
    return prepare_library_generation(
        tmp_path / "candidate",
        encoded(capture(data)) if raw is None else raw,
        RESOURCE,
        provider or (lambda selected: download(data, selected)),
    )


def test_complete_candidate_retains_original_bytes_without_active_publication(tmp_path):
    data = pdf_bytes()
    raw = encoded(capture(data))
    generation = prepare(tmp_path, data, raw)
    manifest = generation.metadata()
    assert manifest["resourceId"] == RESOURCE.resource_id
    assert manifest["captureSha256"] == hashlib.sha256(raw).hexdigest()
    assert manifest["files"][0]["relativePath"] == "A-Layout2.pdf"
    assert manifest["files"][0]["artifact"]["page_count"] == 1
    assert manifest["files"][0]["artifact"]["page_sizes"] == [[72.0, 144.0]]
    assert generation.read_pdf("drawing-a") == data
    assert set(path.name for path in tmp_path.iterdir()) == {"candidate"}
    assert not (tmp_path / "active.json").exists()


@pytest.mark.parametrize("replacement", [b"%PDF-truncated", b"not a PDF" * 100])
def test_wrong_length_or_invalid_pdf_cannot_finish_candidate(tmp_path, replacement):
    with pytest.raises(LibraryError):
        prepare(tmp_path, raw=encoded(capture(pdf_bytes())), provider=lambda selected: download(replacement, selected))
    assert not (tmp_path / "candidate/generation.json").exists()


def test_matching_length_invalid_pdf_is_rejected(tmp_path):
    data = b"%PDF-" + b"x" * 100
    with pytest.raises(LibraryError):
        prepare(tmp_path, data)
    assert not (tmp_path / "candidate/generation.json").exists()


def test_post_download_metadata_failure_preserves_partial_without_completion(tmp_path):
    data = pdf_bytes()

    @contextmanager
    def changed(selected):
        yield BytesIO(data)
        raise ValueError("synthetic metadata changed")

    with pytest.raises(LibraryError, match="download"):
        prepare(tmp_path, data, provider=changed)
    assert (tmp_path / "candidate").exists()
    assert not (tmp_path / "candidate/generation.json").exists()
    with pytest.raises(LibraryError):
        prepare(tmp_path, data)


@pytest.mark.parametrize("field,value", [("driveId", "other-drive"), ("folderId", "other-folder")])
def test_unenrolled_selection_is_rejected_before_download_or_directory(tmp_path, field, value):
    raw = capture(pdf_bytes())
    raw[field] = value
    with pytest.raises(LibraryError):
        prepare(tmp_path, raw=encoded(raw), provider=lambda _: pytest.fail("must not download"))
    assert not (tmp_path / "candidate").exists()


def test_missing_terminal_cursor_preserves_previous_generation(tmp_path):
    previous = prepare(tmp_path)
    original = previous.read_pdf("drawing-a")
    raw = capture(pdf_bytes())
    response = raw["pages"][0]["response"]
    response["@odata.nextLink"] = response.pop("@odata.deltaLink")
    with pytest.raises(LibraryError):
        prepare_library_generation(
            tmp_path / "next", encoded(raw), RESOURCE, lambda _: pytest.fail("must not download")
        )
    assert not (tmp_path / "next").exists()
    assert previous.read_pdf("drawing-a") == original


def test_changed_retained_pdf_or_manifest_is_never_served(tmp_path):
    generation = prepare(tmp_path)
    record = generation.metadata()["files"][0]
    path = generation.directory / record["storageKey"]
    path.write_bytes(b"x" * path.stat().st_size)
    with pytest.raises(LibraryError):
        generation.read_pdf("drawing-a")
    manifest = generation.directory / "generation.json"
    manifest.write_bytes(manifest.read_bytes() + b" ")
    with pytest.raises(LibraryError):
        generation.metadata()


def test_full_reenumeration_removes_deleted_file_only_from_next_candidate(tmp_path):
    previous = prepare(tmp_path)
    raw = capture(pdf_bytes())
    raw["pages"][0]["response"]["value"].append({"id": "drawing-a", "deleted": {}})
    next_generation = prepare_library_generation(
        tmp_path / "next",
        encoded(raw),
        RESOURCE,
        lambda _: pytest.fail("deleted file must not download"),
    )
    assert next_generation.metadata()["files"] == []
    with pytest.raises(LibraryError):
        next_generation.read_pdf("drawing-a")
    assert previous.read_pdf("drawing-a") == pdf_bytes()


def test_resource_and_limits_validate_before_creating_work(tmp_path):
    with pytest.raises(LibraryError):
        LibraryResource("not-a-uuid", "test-drive", "pdfs")
    with pytest.raises(LibraryError):
        prepare_library_generation(
            tmp_path / "candidate", encoded(capture(pdf_bytes())), RESOURCE, lambda _: None, max_bytes=5
        )
    assert not (tmp_path / "candidate").exists()


def test_manifest_and_unknown_source_fields_do_not_retain_download_credentials(tmp_path):
    raw = capture(pdf_bytes())
    raw["pages"][0]["response"]["value"][-1]["@microsoft.graph.downloadUrl"] = "https://secret.invalid/token"
    generation = prepare(tmp_path, raw=encoded(raw))
    value = json.dumps(generation.metadata())
    assert "secret.invalid" not in value and "token=complete" not in value
    assert not (generation.directory / "capture.json").exists()


def test_encrypted_pdf_is_rejected(tmp_path):
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(72, 144)
    writer.encrypt("test-only")
    writer.write(output)
    with pytest.raises(LibraryError):
        prepare(tmp_path, output.getvalue())


def test_short_stream_reads_are_consumed_without_truncating_original_bytes(tmp_path):
    data = pdf_bytes()

    class ShortReads(BytesIO):
        def read(self, size=-1):
            return super().read(min(size, 3))

    @contextmanager
    def short_reads(selected):
        yield ShortReads(data)

    generation = prepare(tmp_path, data, provider=short_reads)
    assert generation.read_pdf("drawing-a") == data


def test_missing_or_hardlinked_retained_pdf_is_refused(tmp_path):
    generation = prepare(tmp_path)
    record = generation.metadata()["files"][0]
    path = generation.directory / record["storageKey"]
    os.link(path, tmp_path / "alias.pdf")
    with pytest.raises(LibraryError):
        generation.read_pdf("drawing-a")
    path.unlink()
    with pytest.raises(LibraryError):
        generation.read_pdf("drawing-a")


@pytest.mark.parametrize("time", ["2026-10-28T18:00:00", "not-a-date", "2026-10-27T18:00:00Z"])
def test_invalid_or_reversed_observation_time_rejected_before_download(tmp_path, time):
    raw = capture(pdf_bytes())
    raw["completedAtUtc"] = time
    with pytest.raises(LibraryError):
        prepare(tmp_path, raw=encoded(raw), provider=lambda _: pytest.fail("must not download"))
    assert not (tmp_path / "candidate").exists()


def test_oversized_pdf_is_rejected_from_metadata_before_allocation(tmp_path):
    raw = capture(pdf_bytes())
    raw["pages"][0]["response"]["value"][-1]["size"] = 64 * 1024 * 1024 + 1
    with pytest.raises(LibraryError):
        prepare(tmp_path, raw=encoded(raw), provider=lambda _: pytest.fail("must not download"))
    assert not (tmp_path / "candidate").exists()


def test_historical_metadata_without_shortcut_facet_is_audit_only(tmp_path):
    raw = capture(pdf_bytes())
    raw["pages"][0]["requestUrl"] = BASE + "?$top=200&$select=" + LEGACY_SELECT
    assert review_library_capture(encoded(raw), allow_legacy_metadata=True)["pdfCount"] == 1
    with pytest.raises(LibraryError):
        prepare(tmp_path, raw=encoded(raw), provider=lambda _: pytest.fail("must not download"))
    assert not (tmp_path / "candidate").exists()


def named_generation(destination, names):
    data = pdf_bytes()
    raw = capture(data)
    items = raw["pages"][0]["response"]["value"]
    template = items.pop()
    items.extend({**template, "id": f"drawing-{position}", "name": name} for position, name in enumerate(names))
    return prepare_library_generation(destination, encoded(raw), RESOURCE, lambda _: closing(BytesIO(data)))


def test_document_resolves_a_large_selection_without_reopening_the_manifest_for_each_part(tmp_path, monkeypatch):
    from book_builder.production_catalog import PrintPart
    from book_builder.service.document_drawings import selected_prints

    generation = named_generation(tmp_path / "generation", ["PART.pdf", "PART-Layout2.pdf", "EXTRA.pdf"])
    workspace = tmp_path / "work"
    workspace.mkdir()
    reads = []
    original = type(generation).metadata

    def counted(self):
        reads.append(self.generation_id)
        return original(self)

    monkeypatch.setattr(type(generation), "metadata", counted)
    resolve = selected_prints(generation, workspace)
    parts = [PrintPart(f"MISSING-{index}", "WELD", False) for index in range(100)]
    parts.extend([PrintPart("PART", "WELD", False), PrintPart("ALIAS", "WELD", False, print_file="PART.pdf")])
    results = resolve(parts)
    assert len(reads) == 1
    assert all(row.problems[0].reason == "no_association" for row in results[:100])
    assert len(results[-2].files) == 2
    assert results[-1].files == (results[-2].files[0],)
    manifest = generation.directory / "generation.json"
    manifest.write_bytes(manifest.read_bytes() + b" ")
    with pytest.raises(LibraryError):
        resolve(parts)


def test_book_retains_verified_drawings_once_in_requested_order(tmp_path, monkeypatch):
    from book_builder.production_catalog import PrintPart
    from book_builder.service.document_drawings import capture_book_drawings

    names = [f"PART-{i}" for i in range(7)]
    generation = named_generation(tmp_path / "generation", [name + ".pdf" for name in names])
    records = {Path(row["relativePath"]).name: row for row in generation.metadata()["files"]}
    ordered = [PrintPart(name, "WELD", False) for name in reversed(names)]
    run = tmp_path / "capture"
    run.mkdir()
    with monkeypatch.context() as patch:
        patch.setattr("book_builder.document_artifact._page_sizes", lambda *_: pytest.fail("Reparsed published PDF"))
        capture = capture_book_drawings(generation, [*ordered, ordered[0]], run)
    assert not (run.parent / "selected-originals").exists()
    assert [row.part_number for row in capture.resolve_many(ordered)] == list(reversed(names))
    assert len(capture.manifest["files"]) == len(names)
    for row in capture.manifest["files"]:
        published = records[Path(row["source"]).name]
        original = generation.directory / published["storageKey"]
        assert Path(row["path"]).read_bytes() == original.read_bytes()
        for key in ("sha256", "byte_length", "page_count", "page_sizes"):
            assert row["artifact"][key] == published["artifact"][key]
    bad = generation.directory / records[names[-1] + ".pdf"]["storageKey"]
    bad.write_bytes(b"changed")
    other = tmp_path / "next-capture"
    other.mkdir()
    with pytest.raises(LibraryError):
        capture_book_drawings(generation, ordered, other)


def test_drawing_approval_explains_print_lookup_without_replacing_packet_selection(tmp_path):
    generation = named_generation(tmp_path / "generation", ["Part.pdf", "Part-Layout2.pdf", "Other.pdf"])
    catalog = LibraryCatalog(generation)
    before = catalog.find("Part")
    first, other_sheet = before
    unrelated = catalog.find_file("Other.pdf")
    assert catalog.reviewed_item(other_sheet.item_id) == other_sheet
    assert catalog.reviewed_item("missing") is None
    assert catalog.print_basis("Part", "", other_sheet.item_id) == "multiple_matches"
    assert catalog.print_basis("Part", "Part.pdf", first.item_id) == "custom_file"
    assert catalog.print_basis("Part", "Part.pdf", other_sheet.item_id) == "different_file"
    assert catalog.print_basis("Part", "", unrelated.item_id) == "different_file"
    assert catalog.print_basis("Other", "", unrelated.item_id) == "part_match"
    assert catalog.print_basis("Unknown", "", other_sheet.item_id) == "not_matched"
    assert catalog.find("Part") == before


def test_library_catalog_reuses_local_exact_and_autocad_matching_order(tmp_path):
    names = ["Part-Layout10.pdf", "Part-Instructions-Layout.pdf", "Part-Layout2.pdf", "Part.pdf", "Other.pdf"]
    generation = named_generation(tmp_path / "generation", names)
    catalog = LibraryCatalog(generation)
    local = tmp_path / "local"
    local.mkdir()
    for name in names:
        (local / name).write_bytes(pdf_bytes())
    existing = DrawingManager(str(local))
    for query in ["part", "PART-Layout2", "Part-Instructions-Layout", "other", "absent"]:
        matched = existing.find_drawing(query)
        expected = matched if isinstance(matched, list) else [matched] if matched else []
        assert [drawing.filename for drawing in catalog.find(query)] == [path.name for path in expected]
    assert [drawing.filename for drawing in catalog.find("part")] == [
        "Part.pdf",
        "Part-Layout2.pdf",
        "Part-Layout10.pdf",
        "Part-Instructions-Layout.pdf",
    ]
    assert catalog.find_file("part.pdf").filename == "Part.pdf"
    assert catalog.find_file("PART-Layout2").filename == "Part-Layout2.pdf"
    assert catalog.find_file("absent.pdf") is None
    assert catalog.find_file("../Part.pdf") is None
    first = catalog.find("part")[0]
    assert first.sha256 == hashlib.sha256(generation.read_pdf(first.item_id)).hexdigest()
    assert first.byte_length == len(pdf_bytes()) and first.page_count == 1


def test_next_generation_rebuilds_index_without_retargeting_retained_selection(tmp_path):
    old = named_generation(tmp_path / "old", ["Before.pdf"])
    new = named_generation(tmp_path / "new", ["After.pdf"])
    before, after = LibraryCatalog(old), LibraryCatalog(new)
    selected = before.find("Before")[0]
    assert before.generation_id != after.generation_id
    assert after.find("Before") == () and before.find("After") == ()
    assert after.find("After")[0].filename == "After.pdf"
    assert old.read_pdf(selected.item_id) == pdf_bytes()
    assert before.find("Before")[0] == selected


def test_catalog_cannot_hide_changed_manifest_behind_cached_index(tmp_path):
    generation = named_generation(tmp_path / "generation", ["Part.pdf"])
    catalog = LibraryCatalog(generation)
    assert catalog.find("part")
    path = generation.directory / "generation.json"
    path.write_bytes(path.read_bytes() + b" ")
    with pytest.raises(LibraryError):
        catalog.find("part")


def test_catalog_refuses_ambiguous_flat_names_in_different_folders(tmp_path):
    data = pdf_bytes()
    raw = capture(data)
    items = raw["pages"][0]["response"]["value"]
    items.append(
        {"id": "nested", "name": "nested", "folder": {}, "parentReference": {"driveId": "test-drive", "id": "pdfs"}}
    )
    items.append(
        {
            **items[2],
            "id": "duplicate",
            "name": "a-layout2.PDF",
            "parentReference": {"driveId": "test-drive", "id": "nested"},
        }
    )
    generation = prepare_library_generation(
        tmp_path / "generation",
        encoded(raw),
        RESOURCE,
        lambda _: closing(BytesIO(data)),
    )
    with pytest.raises(LibraryError, match="ambiguous"):
        LibraryCatalog(generation)


def test_catalog_browse_pages_natural_order_and_stem_search(tmp_path):
    names = ["Part-Layout10.pdf", "Part-Instructions-Layout.pdf", "Part-Layout2.pdf", "Part.pdf", "Other.pdf"]
    generation = named_generation(tmp_path / "generation", names)
    catalog = LibraryCatalog(generation)
    first = catalog.browse(generation_id=generation.generation_id, query="pArT", limit=2)
    assert [item.filename for item in first.items] == ["Part-Layout2.pdf", "Part-Layout10.pdf"]
    assert first.total == 4 and first.next_offset == 2
    assert first.generation_id == generation.generation_id
    second = catalog.browse(generation_id=first.generation_id, query="pArT", offset=first.next_offset, limit=2)
    assert [item.filename for item in second.items] == ["Part.pdf", "Part-Instructions-Layout.pdf"]
    assert second.total == 4 and second.next_offset is None
    assert catalog.browse(generation_id=first.generation_id, query="*").total == 5
    assert catalog.browse(generation_id=first.generation_id, query="*PART* & *LAYOUT*").total == 3
    assert catalog.browse(generation_id=first.generation_id, query=".pdf").total == 0
    assert catalog.browse(generation_id=first.generation_id, query="../Part").items == ()
    assert catalog.browse(generation_id=first.generation_id, query="Part", offset=5).items == ()


@pytest.mark.parametrize(
    "options",
    [
        {"limit": 0},
        {"limit": 501},
        {"limit": True},
        {"limit": 1.5},
        {"offset": -1},
        {"offset": 2},
        {"offset": False},
        {"offset": "0"},
        {"query": "x" * 257},
        {"query": "a\n"},
        {"query": None},
        {"generation_id": "0" * 64},
    ],
)
def test_catalog_browse_rejects_invalid_or_unbounded_selection(tmp_path, options):
    generation = named_generation(tmp_path / "generation", ["Part.pdf"])
    with pytest.raises(LibraryError):
        LibraryCatalog(generation).browse(**{"generation_id": generation.generation_id, **options})


def test_catalog_browse_keeps_old_generation_and_detects_changed_manifest(tmp_path):
    old = named_generation(tmp_path / "old", ["Before.pdf"])
    new = named_generation(tmp_path / "new", ["After.pdf"])
    before, after = LibraryCatalog(old), LibraryCatalog(new)
    page = before.browse(generation_id=old.generation_id)
    with pytest.raises(LibraryError):
        after.browse(generation_id=page.generation_id)
    assert before.browse(generation_id=page.generation_id) == page
    manifest = old.directory / "generation.json"
    manifest.write_bytes(manifest.read_bytes() + b" ")
    with pytest.raises(LibraryError):
        before.browse(generation_id=page.generation_id)
