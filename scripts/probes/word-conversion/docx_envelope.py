"""Strict, bounded ZIP envelope for the standalone checklist content proof.

This is not general ZIP compatibility or a hostile-document sandbox. Unsupported
container variations fail before any general document parser receives bytes.
No member is extracted to a filesystem path.
"""

import hashlib
import re
import struct
import zlib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType


class AdmissionError(ValueError):
    """Stable reason code only; do not disclose arbitrary document content."""

    def __init__(self, code):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class Limits:
    archive_bytes: int = 16 * 1024 * 1024
    entries: int = 512
    inflated_bytes: int = 64 * 1024 * 1024
    part_bytes: int = 16 * 1024 * 1024
    xml_bytes: int = 4 * 1024 * 1024
    xml_depth: int = 128
    xml_elements: int = 100_000
    xml_attributes: int = 64
    xml_characters: int = 16 * 1024 * 1024
    name_characters: int = 256
    attribute_characters: int = 4096
    relationships: int = 2048
    field_characters: int = 128
    image_pixels: int = 16_000_000
    image_dimension: int = 8192

    def __post_init__(self):
        if any(not isinstance(value, int) or value < 1 for value in vars(self).values()):
            raise ValueError("Admission limits must be positive integers")


@dataclass(frozen=True)
class Package:
    data: bytes
    sha256: str
    parts: Mapping[str, bytes]


def part_name(name):
    """One ASCII package-name grammar, independent of Windows path semantics."""
    if len(name) > 256 or not re.fullmatch(r"[A-Za-z0-9_\-./\[\]]+", name):
        raise AdmissionError("package-name")
    if any(segment in {"", ".", ".."} or segment.endswith(".") for segment in name.split("/")):
        raise AdmissionError("package-name")
    return name


def _unpack(fmt, data, offset, code):
    size = struct.calcsize(fmt)
    if offset < 0 or offset + size > len(data):
        raise AdmissionError(code)
    return struct.unpack_from(fmt, data, offset)


def _local_padding(data):
    """Only the OPC growth hint, with its entire declared padding zero-filled."""
    if not data:
        return
    # APPNOTE 6.3.10 section 4.6.10. The initial padding value is historical;
    # it need not equal the current padding size after a package edit.
    tag, size, signature, _initial = _unpack("<4H", data, 0, "zip-local-extra")
    if tag != 0xA220 or size != len(data) - 4 or signature != 0xA028 or any(data[8:]):
        raise AdmissionError("zip-local-extra")


def read_package(data, *, limits=Limits()):
    """Validate the complete ordinary ZIP envelope and retain exact input bytes."""
    if not isinstance(data, bytes):
        raise TypeError("Package admission requires immutable bytes")
    if len(data) > limits.archive_bytes:
        raise AdmissionError("archive-limit")
    end = len(data) - 22
    signature, disk, central_disk, disk_count, count, size, start, comment = _unpack("<4s4H2IH", data, end, "zip-end")
    if signature != b"PK\x05\x06" or disk or central_disk or disk_count != count or comment:
        raise AdmissionError("zip-end")
    if not 1 <= count <= min(limits.entries, 65534):
        raise AdmissionError("entry-limit")
    if start + size != end:
        raise AdmissionError("zip-directory")
    cursor, total = start, 0
    members, seen = [], set()
    for _ in range(count):
        header = _unpack("<4s6H3I5H2I", data, cursor, "zip-directory")
        sig, made, needed, flags, method, clock, date, crc, compressed, inflated = header[:10]
        name_size, extra, note, member_disk, _, external, offset = header[10:]
        next_cursor = cursor + 46 + name_size + extra + note
        if sig != b"PK\x01\x02" or next_cursor > end or extra or note or member_disk:
            raise AdmissionError("zip-directory")
        # No ZIP64, descriptors, encryption, unknown flags or special file kinds.
        # APPNOTE 6.3.10 section 4.4.4: bits 1/2 select a Deflate
        # compression option, not a different decoder or document behavior.
        allowed_flags = 0x806 if method == 8 else 0x800
        if needed not in {10, 20} or flags & ~allowed_flags or method not in {0, 8}:
            raise AdmissionError("zip-feature")
        if made >> 8 not in {0, 3} or external & 0x10 or (external >> 16) & 0o170000 not in {0, 0o100000}:
            raise AdmissionError("zip-file-kind")
        raw_name = data[cursor + 46 : cursor + 46 + name_size]
        try:
            name = part_name(raw_name.decode("ascii"))
        except UnicodeDecodeError:
            raise AdmissionError("package-name") from None
        if name.casefold() in seen:
            raise AdmissionError("duplicate-part")
        seen.add(name.casefold())
        total += inflated
        if inflated > limits.part_bytes or compressed > limits.archive_bytes or total > limits.inflated_bytes:
            raise AdmissionError("inflated-limit")
        local = _unpack("<4s5H3I2H", data, offset, "zip-local")
        local_extra = local[-1]
        expected = (
            b"PK\x03\x04",
            needed,
            flags,
            method,
            clock,
            date,
            crc,
            compressed,
            inflated,
            name_size,
            local_extra,
        )
        if local != expected or data[offset + 30 : offset + 30 + name_size] != raw_name:
            raise AdmissionError("zip-local")
        extra_start = offset + 30 + name_size
        payload_start = extra_start + local_extra
        payload_end = payload_start + compressed
        if payload_end > start:
            raise AdmissionError("zip-ranges")
        _local_padding(data[extra_start:payload_start])
        members.append((offset, payload_start, payload_end, name, method, inflated, crc))
        cursor = next_cursor
    if cursor != end:
        raise AdmissionError("zip-directory")
    previous = 0
    for offset, _, stop, *_ in sorted(members):
        if offset != previous:
            raise AdmissionError("zip-ranges")
        previous = stop
    if previous != start:
        raise AdmissionError("zip-ranges")
    parts = {}
    for _, begin, stop, name, method, inflated, crc in members:
        payload = data[begin:stop]
        if method == 8:
            inflater = zlib.decompressobj(-15)
            try:
                payload = inflater.decompress(payload, inflated + 1)
            except zlib.error:
                raise AdmissionError("zip-deflate") from None
            if not inflater.eof or inflater.unused_data or inflater.unconsumed_tail:
                raise AdmissionError("zip-deflate")
        if len(payload) != inflated or zlib.crc32(payload) != crc:
            raise AdmissionError("zip-content")
        parts[name] = payload
    return Package(data, hashlib.sha256(data).hexdigest(), MappingProxyType(parts))


def read_package_file(path, *, limits=Limits()):
    """Bound the actual read, even if a file grows after metadata inspection."""
    with Path(path).open("rb") as stream:
        data = stream.read(limits.archive_bytes + 1)
    return read_package(data, limits=limits)
