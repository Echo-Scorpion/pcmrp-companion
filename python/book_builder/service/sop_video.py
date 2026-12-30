"""Check bounded, finalized MP4 and WebM containers before storing a procedure clip.

The desktop also has to decode a video frame. No server codecs, file paths or URLs.
"""

import math
import struct


def _boxes(data):
    """Iterate immediate ISO base media file boxes, without descending into arbitrary data."""
    pos = 0
    for _ in range(2048):
        if pos == len(data):
            return
        length, tag = struct.unpack_from(">I4s", data, pos)
        header = 8
        if length == 1:
            length = struct.unpack_from(">Q", data, pos + 8)[0]
            header = 16
        elif length == 0:
            length = len(data) - pos
        if length < header or pos + length > len(data):
            raise ValueError
        yield tag, data[pos + header : pos + length]
        pos += length
    raise ValueError


def _mp4(data):
    boxes = dict(_boxes(data))
    if data[4:8] != b"ftyp" or not boxes.get(b"mdat"):
        raise ValueError
    movie = tuple(_boxes(boxes[b"moov"]))
    if not any(
        kind == b"trak" and dict(_boxes(dict(_boxes(track))[b"mdia"]))[b"hdlr"][8:12] == b"vide"
        for kind, track in movie
    ):
        raise ValueError
    header = dict(movie)[b"mvhd"]
    if header[0] == 1:
        scale, duration = struct.unpack_from(">IQ", header, 20)
    elif header[0] == 0:
        scale, duration = struct.unpack_from(">II", header, 12)
    else:
        raise ValueError
    if not scale:
        raise ValueError
    return 1000 * duration / scale


def _vint(data, pos, *, size=False):
    length = 9 - data[pos].bit_length()
    if length > (8 if size else 4) or pos + length > len(data):
        raise ValueError
    value = int.from_bytes(data[pos : pos + length])
    return value - (1 << (7 * length)) if size else value, pos + length


def _elements(data):
    pos = 0
    for _ in range(4096):
        if pos == len(data):
            return
        key, pos = _vint(data, pos)
        size, pos = _vint(data, pos, size=True)
        if pos + size > len(data):
            raise ValueError
        yield key, data[pos : pos + size]
        pos += size
    raise ValueError


def _webm(data):
    root = dict(_elements(data))
    if dict(_elements(root[0x1A45DFA3]))[0x4282] != b"webm":
        raise ValueError
    segment = dict(_elements(root[0x18538067]))
    if not segment.get(0x1F43B675) or not any(
        tag == 0xAE and dict(_elements(track)).get(0x83) == b"\x01" for tag, track in _elements(segment[0x1654AE6B])
    ):
        raise ValueError
    info = dict(_elements(segment[0x1549A966]))
    duration = info[0x4489]
    scale = info.get(0x2AD7B1)
    if scale is not None and len(scale) > 8:
        raise ValueError
    nanoseconds = int.from_bytes(scale) if scale is not None else 1_000_000
    return struct.unpack(">d" if len(duration) == 8 else ">f", duration)[0] * nanoseconds / 1_000_000


def valid_clip(mime, raw, expected_ms):
    try:
        duration = (_mp4 if mime == "video/mp4" else _webm)(memoryview(raw))
        return math.isfinite(duration) and 0 < duration < 60_000 and abs(expected_ms - duration) <= 250
    except (ValueError, KeyError, IndexError, struct.error):
        return False
