"""Bounded package admission, before a document parser or renderer is involved."""

import hashlib
import io
import struct
import zipfile
from contextlib import nullcontext
from dataclasses import replace

import pytest
from docx_envelope import AdmissionError, Limits, read_package, read_package_file
from inert_document import BOOTSTRAP_TEXT, bootstrap_bytes


def test_minimal_retained_package_is_read_without_changing_its_bytes():
    data = bootstrap_bytes(letter=True)
    package = read_package(data)
    assert set(package.parts) == {
        "[Content_Types].xml",
        "_rels/.rels",
        "word/document.xml",
    }
    assert BOOTSTRAP_TEXT.encode() in package.parts["word/document.xml"]
    assert package.sha256 == hashlib.sha256(data).hexdigest()
    assert package.data == data


def archive(entries, *, compressed=False):
    stream = io.BytesIO()
    with zipfile.ZipFile(
        stream,
        "w",
        compression=zipfile.ZIP_DEFLATED if compressed else zipfile.ZIP_STORED,
    ) as package:
        for name, value in entries:
            package.writestr(name, value)
    return stream.getvalue()


def test_deflated_package_and_bounded_file_read(tmp_path):
    data = archive([("one.xml", b"<one/>"), ("two.xml", b"<two/>")], compressed=True)
    path = tmp_path / "input.docx"
    path.write_bytes(data)
    assert read_package_file(path).parts == {"one.xml": b"<one/>", "two.xml": b"<two/>"}
    with pytest.raises(AdmissionError, match="^archive-limit$"):
        read_package_file(path, limits=replace(Limits(), archive_bytes=len(data) - 1))


@pytest.mark.parametrize("options", [0, 2, 4, 6])
@pytest.mark.parametrize("utf8", [0, 0x800])
def test_deflate_compression_option_bits_preserve_exact_package(options, utf8):
    data = bytearray(archive([("one.xml", b"<one/>")], compressed=True))
    central = data.index(b"PK\x01\x02")
    for offset in (6, central + 8):
        struct.pack_into("<H", data, offset, options | utf8)
    package = read_package(bytes(data))
    assert package.data == bytes(data)
    assert package.parts == {"one.xml": b"<one/>"}


@pytest.mark.parametrize("flags", [2, 4, 6])
def test_deflate_option_bits_are_not_accepted_for_stored_members(flags):
    data = bytearray(archive([("one.xml", b"<one/>")]))
    central = data.index(b"PK\x01\x02")
    for offset in (6, central + 8):
        struct.pack_into("<H", data, offset, flags)
    with pytest.raises(AdmissionError, match="^zip-feature$"):
        read_package(bytes(data))


def test_compression_option_bits_must_match_in_local_and_central_headers():
    data = bytearray(archive([("one.xml", b"<one/>")], compressed=True))
    central = data.index(b"PK\x01\x02")
    struct.pack_into("<H", data, central + 8, 6)
    with pytest.raises(AdmissionError, match="^zip-local$"):
        read_package(bytes(data))


@pytest.mark.parametrize(
    "name",
    ["/a", "../a", "a/../b", "a//b", "a/", "a.", "a:b", "a\\b", "a%20b", "\u00e9.xml"],
)
def test_ambiguous_package_names_are_rejected(name):
    # ZipInfo normalizes Windows backslashes before writing, so mutate both
    # on-disk names to exercise the actual ambiguous input instead.
    data = archive([(name.replace("\\", "/"), b"x")])
    if "\\" in name:
        data = data.replace(b"a/b", b"a\\b")
    with pytest.raises(AdmissionError, match="^(package-name|zip-file-kind)$"):
        read_package(data)


@pytest.mark.parametrize("names", [("a", "a"), ("a", "A")])
def test_duplicates_are_rejected_even_when_content_is_identical(names):
    with pytest.warns(UserWarning) if names[0] == names[1] else nullcontext():
        data = archive([(name, b"x") for name in names])
    with pytest.raises(AdmissionError, match="^duplicate-part$"):
        read_package(data)


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ("crc", "zip-content"),
        ("local-name", "zip-local"),
        ("method", "zip-feature"),
        ("encrypted", "zip-feature"),
        ("descriptor", "zip-feature"),
        ("local-size", "zip-local"),
        ("offset", "zip-local"),
        ("symlink", "zip-file-kind"),
        ("comment", "zip-directory"),
        ("trailing", "zip-end"),
    ],
)
def test_malformed_zip_envelopes_fail_before_contents_are_returned(change, code):
    data = bytearray(archive([("one.xml", b"<one/>")]))
    central = data.index(b"PK\x01\x02")
    if change == "crc":
        data[37] ^= 1
    elif change == "local-name":
        data[30] = ord("t")
    elif change in {"encrypted", "descriptor"}:
        struct.pack_into("<H", data, central + 8, 1 if change == "encrypted" else 8)
    elif change == "method":
        struct.pack_into("<H", data, central + 10, 12)
    elif change == "local-size":
        struct.pack_into("<I", data, 22, 0)
    elif change == "offset":
        struct.pack_into("<I", data, central + 42, 1)
    elif change == "symlink":
        struct.pack_into("<I", data, central + 38, 0o120777 << 16)
    elif change == "comment":
        struct.pack_into("<H", data, central + 32, 1)
    elif change == "trailing":
        data += b"x"
    with pytest.raises(AdmissionError, match=f"^{code}$"):
        read_package(bytes(data))


@pytest.mark.parametrize("limit", ["entries", "part_bytes", "inflated_bytes"])
def test_declared_inflation_limits_reject_small_boundary_fixtures(limit):
    data = archive([("one", b"123"), ("two", b"456")], compressed=True)
    with pytest.raises(AdmissionError, match="^(entry|inflated)-limit$"):
        read_package(data, limits=replace(Limits(), **{limit: 1}))


def test_deflate_cannot_hide_extra_decompressed_bytes_behind_declared_size():
    data = bytearray(archive([("one", b"123456")], compressed=True))
    central = data.index(b"PK\x01\x02")
    struct.pack_into("<I", data, 22, 2)
    struct.pack_into("<I", data, central + 24, 2)
    with pytest.raises(AdmissionError, match="^zip-(content|deflate)$"):
        read_package(bytes(data))
