"""Bounded ordinary-file reads shared by enrollment and runtime startup."""

import os
import stat
from pathlib import Path


def ordinary(path: Path):
    if not path.is_absolute():
        raise ValueError("Pilot enrollment requires an absolute path")
    for parent in (path, *path.parents):
        # One non-following lookup checks both link kinds at every level. A Book
        # opens many siblings under the same deep service-owned directory.
        info = parent.lstat()
        if stat.S_ISLNK(info.st_mode) or (os.name == "nt" and info.st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT):
            raise ValueError("Pilot enrollment cannot traverse links")
    if path.resolve(strict=True) != path:
        raise ValueError("Pilot enrollment requires canonical paths")


def read_bytes(path: Path, limit: int, *, flush: bool = False) -> bytes:
    ordinary(path)
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("Pilot enrollment requires an ordinary owned file")
    if not 1 <= info.st_size <= limit:
        raise ValueError("Pilot enrollment exceeds its limit")
    with path.open("rb+" if flush else "rb") as source:
        # Some callers admit up to 64 MiB. Allocate for the file's actual size
        # and still detect short reads and growth beyond the observed endpoint.
        value = source.read(info.st_size + 1)
        if flush:
            os.fsync(source.fileno())
    if len(value) != info.st_size:
        raise ValueError("Pilot enrollment exceeds its limit")
    return value


def read_text(path: Path, limit: int) -> str:
    return read_bytes(path, limit).decode("utf-8-sig")


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate pilot enrollment key")
    return result


def write_new(path: Path, value: bytes):
    """Durably create one new file under an already protected ordinary parent."""
    ordinary(path.parent)
    with path.open("xb") as destination:
        destination.write(value)
        destination.flush()
        os.fsync(destination.fileno())
