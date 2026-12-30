"""File guards shared by disposable Windows runtime fixtures."""

import hashlib
import ntpath
import os
import shutil
import stat
from pathlib import Path


def ordinary(path: Path) -> None:
    """Check ancestors first, including junctions before any child lookup."""
    if (
        not path.is_absolute()
        or ".." in path.parts
        or path.anchor.startswith(("\\\\", "//"))
        or (os.name == "nt" and path.drive.casefold() != os.environ.get("SystemDrive", "").casefold())
        or any(ntpath.isreserved(part) for part in path.parts[1:])
    ):
        raise ValueError("Use an absolute local fixture path")
    for part in (*reversed(path.parents), path):
        try:
            status = part.lstat()
        except FileNotFoundError:
            return
        if stat.S_ISLNK(status.st_mode) or getattr(status, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Refusing linked fixture paths")


def check_destination(installation: Path, target: Path) -> None:
    if target.is_relative_to(installation) or installation.is_relative_to(target):
        raise ValueError("Fixture destination overlaps installation")
    for path in (installation, target):
        ordinary(path)
        if path.resolve() != path:
            raise ValueError("Refusing aliased fixture paths")
    if target.exists():
        raise FileExistsError("Fixture destination must be new")


def file_info(path: Path) -> os.stat_result:
    ordinary(path)
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("Refusing linked or special fixture file")
    return info


def copy_files(
    root: Path,
    target: Path,
    inputs: dict[Path, os.stat_result],
    *,
    hashes: dict[Path, str] | None = None,
) -> None:
    """Create only new files from the preflighted list. Never merge an existing tree."""
    check_destination(root, target)
    target.mkdir(parents=True)
    for path, expected in inputs.items():
        destination = target / path.relative_to(root)
        ordinary(destination.parent)
        destination.parent.mkdir(parents=True, exist_ok=True)
        ordinary(path)
        with path.open("rb") as source:
            actual = os.fstat(source.fileno())
            if (
                not os.path.samestat(actual, expected)
                or actual.st_nlink != 1
                or actual.st_size != expected.st_size
                or actual.st_mtime_ns != expected.st_mtime_ns
            ):
                raise ValueError("Fixture input changed before copying")
            if hashes is None:
                with destination.open("xb") as output:
                    shutil.copyfileobj(source, output)
            else:
                # Stage one bounded pinned member at a time. Its identity and
                # timestamp alone cannot rule out an in-place edit.
                data = source.read(expected.st_size + 1)
                if len(data) != expected.st_size or hashlib.sha256(data).hexdigest().upper() != hashes[path]:
                    raise ValueError("Verified fixture bytes changed before copying")
                with destination.open("xb") as output:
                    output.write(data)
