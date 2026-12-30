"""Bounded embedded raster admission; extensions and opaque payloads fail closed."""

import hashlib
import io
import struct
import warnings
import zlib

from docx_envelope import AdmissionError
from PIL import Image


def _dimensions(width, height, limits):
    if (
        not 1 <= width <= limits.image_dimension
        or not 1 <= height <= limits.image_dimension
        or width * height > limits.image_pixels
    ):
        raise AdmissionError("image-dimension-limit")


def _png(data, limits):
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise AdmissionError("image-format")
    cursor, chunks, compressed = 8, [], []
    width = height = channels = 0
    while cursor < len(data):
        if cursor + 12 > len(data):
            raise AdmissionError("image-structure")
        size, kind = struct.unpack_from(">I4s", data, cursor)
        stop = cursor + 12 + size
        if stop > len(data) or kind not in {b"IHDR", b"IDAT", b"IEND"}:
            raise AdmissionError("image-structure")
        payload = data[cursor + 8 : stop - 4]
        if zlib.crc32(kind + payload) != struct.unpack_from(">I", data, stop - 4)[0]:
            raise AdmissionError("image-structure")
        if kind == b"IHDR":
            if chunks or size != 13:
                raise AdmissionError("image-structure")
            width, height, depth, color, compression, filtering, interlace = struct.unpack(">2I5B", payload)
            _dimensions(width, height, limits)
            if depth != 8 or color not in {2, 6} or compression or filtering or interlace:
                raise AdmissionError("image-feature")
            channels = 3 if color == 2 else 4
        elif kind == b"IDAT":
            if not chunks or chunks[-1] not in {b"IHDR", b"IDAT"}:
                raise AdmissionError("image-structure")
            compressed.append(payload)
        elif size or not compressed or stop != len(data):
            raise AdmissionError("image-structure")
        chunks.append(kind)
        cursor = stop
    if not chunks or chunks[-1] != b"IEND":
        raise AdmissionError("image-structure")
    stride = width * channels + 1
    expected = height * stride
    inflater = zlib.decompressobj()
    try:
        scanlines = inflater.decompress(b"".join(compressed), expected + 1)
    except zlib.error:
        raise AdmissionError("image-structure") from None
    if len(scanlines) != expected or not inflater.eof or inflater.unused_data or inflater.unconsumed_tail:
        raise AdmissionError("image-structure")
    if any(scanlines[index] > 4 for index in range(0, expected, stride)):
        raise AdmissionError("image-structure")
    return width, height


def _jpeg(data, limits):
    if not data.startswith(b"\xff\xd8"):
        raise AdmissionError("image-format")
    cursor, dimensions, frame, tables, app = 2, None, False, set(), False
    while cursor < len(data):
        if cursor + 4 > len(data) or data[cursor] != 255:
            raise AdmissionError("image-structure")
        marker, length = data[cursor + 1], struct.unpack_from(">H", data, cursor + 2)[0]
        stop = cursor + 2 + length
        if length < 2 or stop > len(data) or marker not in {0xE0, 0xDB, 0xC4, 0xC0, 0xDA}:
            raise AdmissionError("image-feature")
        payload = data[cursor + 4 : stop]
        if marker == 0xE0:
            if app or cursor != 2 or len(payload) != 14 or payload[:5] != b"JFIF\0" or payload[-2:] != b"\0\0":
                raise AdmissionError("image-feature")
            app = True
        elif marker in {0xDB, 0xC4}:
            tables.add(marker)
        elif marker == 0xC0:
            if frame or len(payload) < 6:
                raise AdmissionError("image-structure")
            depth, height, width, components = struct.unpack_from(">B2HB", payload)
            _dimensions(width, height, limits)
            if depth != 8 or components not in {1, 3} or len(payload) != 6 + 3 * components:
                raise AdmissionError("image-feature")
            dimensions, frame = (width, height), True
        elif marker == 0xDA:
            if not frame or tables != {0xDB, 0xC4}:
                raise AdmissionError("image-structure")
            # One baseline scan; no progressive/extension scans, comments, EXIF,
            # embedded thumbnails or trailing payload. Decode entropy below.
            cursor = stop
            while cursor < len(data):
                if data[cursor] != 255:
                    cursor += 1
                    continue
                if cursor + 1 >= len(data):
                    break
                next_byte = data[cursor + 1]
                if next_byte == 0 or 0xD0 <= next_byte <= 0xD7:
                    cursor += 2
                    continue
                if next_byte == 0xD9 and cursor + 2 == len(data):
                    return dimensions
                raise AdmissionError("image-structure")
            raise AdmissionError("image-structure")
        cursor = stop
    raise AdmissionError("image-structure")


def image_inventory(data, kind, *, limits):
    width, height = _png(data, limits) if kind == "png" else _jpeg(data, limits)
    # Only the narrowly admitted format and dimensions reach Pillow. Fully
    # decode to reject broken entropy/image data, without changing any bytes.
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=["PNG" if kind == "png" else "JPEG"]) as picture:
                if picture.size != (width, height) or picture.get_format_mimetype() != "image/" + kind:
                    raise AdmissionError("image-format")
                picture.load()
    except (OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise AdmissionError("image-decode") from None
    return {"width": width, "height": height, "kind": kind, "sha256": hashlib.sha256(data).hexdigest()}
