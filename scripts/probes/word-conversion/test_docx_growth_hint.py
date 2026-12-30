"""Word's passive OPC growth padding must not bypass the strict ZIP envelope."""

import struct

import pytest
from docx_envelope import AdmissionError, read_package
from test_docx_envelope import archive


def with_local_extra(data, extra):
    """Insert an extra field into the first of two ordinary local headers."""
    data = bytearray(data)
    insertion = 30 + struct.unpack_from("<H", data, 26)[0]
    old_central = struct.unpack_from("<I", data, len(data) - 6)[0]
    data[insertion:insertion] = extra
    struct.pack_into("<H", data, 28, len(extra))
    cursor = old_central + len(extra)
    struct.pack_into("<I", data, len(data) - 6, cursor)
    while data[cursor : cursor + 4] == b"PK\x01\x02":
        offset = struct.unpack_from("<I", data, cursor + 42)[0]
        if offset:
            struct.pack_into("<I", data, cursor + 42, offset + len(extra))
        name, extra_size, comment = struct.unpack_from("<3H", data, cursor + 28)
        cursor += 46 + name + extra_size + comment
    return bytes(data)


@pytest.mark.parametrize("padding", [0, 32, 256, 512, 1024])
def test_opc_growth_hint_retains_bytes_and_all_member_contents(padding):
    original = archive([("one.xml", b"<one/>"), ("two.xml", b"<two/>")], compressed=True)
    # Deliberately different initial/current values: the hint is not a length.
    extra = struct.pack("<4H", 0xA220, padding + 4, 0xA028, 2048) + bytes(padding)
    data = with_local_extra(original, extra)
    package = read_package(data)
    assert package.data == data
    assert package.parts == read_package(original).parts


@pytest.mark.parametrize(
    "extra",
    [
        b"x",
        struct.pack("<4H", 0xA220, 4, 0xA028, 0)[:-1],
        struct.pack("<4H", 0xCAFE, 4, 0xA028, 0),
        struct.pack("<4H", 0xA220, 5, 0xA028, 0),
        struct.pack("<4H", 0xA220, 4, 0xA029, 0),
        struct.pack("<4H", 0xA220, 5, 0xA028, 0) + b"x",
        struct.pack("<4H", 0xA220, 4, 0xA028, 0) * 2,
    ],
)
def test_unknown_malformed_nonzero_or_duplicate_extra_is_rejected(extra):
    data = with_local_extra(archive([("one.xml", b"<one/>")]), extra)
    with pytest.raises(AdmissionError, match="^zip-local-extra$"):
        read_package(data)


def test_growth_hint_cannot_extend_into_central_directory():
    data = bytearray(with_local_extra(archive([("one.xml", b"<one/>")]), b""))
    struct.pack_into("<H", data, 28, 65535)
    with pytest.raises(AdmissionError, match="^zip-ranges$"):
        read_package(bytes(data))
