"""Bounded, private file messages for an owned Inventory calculation process."""

import hashlib
import json
import os
import stat
from contextlib import ExitStack, contextmanager
from pathlib import Path

from book_builder.pilot.enrollment_files import ordinary, unique_object

from .policy_values import PolicyValues

MAX_CONFIGURATION = 17 * 1024 * 1024
MAX_REQUEST = 256 * 1024
MAX_RESPONSE = 17 * 1024 * 1024
_DIRECTIONS = {"request.json", "response.json"}


def _open_published_message(path, flags):
    import _winapi
    import msvcrt

    # The file is visible as soon as it is renamed, while Windows can still
    # hold the publisher's delete-access handle. Share delete as well as the
    # normal read/write access, without following a reparse point.
    share_read_write_delete = 0x7
    open_reparse_point = 0x00200000
    handle = _winapi.CreateFile(
        path, _winapi.GENERIC_READ, share_read_write_delete, 0, _winapi.OPEN_EXISTING, open_reparse_point, 0
    )
    try:
        return msvcrt.open_osfhandle(handle, flags | os.O_BINARY)
    except BaseException:
        _winapi.CloseHandle(handle)
        raise


def _create_buffer(path, _flags):
    import _winapi
    import msvcrt

    # CREATE_NEW, never follow a link. Only this producer may write.
    # The consumer shares delete access, so Windows
    # removes it on the last close, including process termination.
    share_read = 0x1
    create_new = 1
    temporary_delete_on_close = 0x100 | 0x04000000
    open_reparse_point = 0x00200000
    handle = _winapi.CreateFile(
        path, _winapi.GENERIC_WRITE, share_read, 0, create_new, temporary_delete_on_close | open_reparse_point, 0
    )
    try:
        return msvcrt.open_osfhandle(handle, os.O_BINARY | os.O_WRONLY)
    except BaseException:
        _winapi.CloseHandle(handle)
        raise


def _read_bounded(source, before, limit):
    opened = os.fstat(source.fileno())
    if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino) or opened.st_nlink != 1:
        raise ValueError("View message identity changed")
    if not 1 <= opened.st_size <= limit:
        raise ValueError("View message exceeds its bound")
    source.seek(0)
    encoded = source.read(opened.st_size + 1)
    if len(encoded) != opened.st_size:
        raise ValueError("View message size changed")
    return encoded


def _ordinary_file(path):
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("View message is not ordinary")
    return before


class _Exchange:
    """Serialized duplex IPC inside the enrolled worker directory.

    A writer owns its buffer until exit. The existence of an empty marker
    transfers the complete message to the reader until it removes that marker.
    There is exactly one outstanding request per worker.
    """

    def __init__(self, handles, outgoing):
        self.handles = handles
        self.outgoing = outgoing
        self.writer = handles.enter_context(
            open(outgoing.with_suffix(".data"), "xb", buffering=0, opener=_create_buffer)
        )
        self.reader = None

    def publish(self, marker, encoded, limit):
        if marker != self.outgoing:
            raise ValueError("Wrong Inventory exchange direction")
        if not 1 <= len(encoded) <= limit:
            raise ValueError("View message exceeds its bound")
        if marker.exists():
            raise FileExistsError("Previous Inventory message is still pending")
        self.writer.seek(0)
        if self.writer.write(encoded) != len(encoded):
            raise ValueError("Incomplete Inventory message")
        self.writer.truncate()
        # Directory notifications are hints. Only this atomic publication
        # allows the other process to read, even if the buffer is already open.
        pending = marker.with_suffix(".pending")
        with pending.open("xb"):
            pass
        pending.rename(marker)

    def receive(self, marker, limit):
        if marker == self.outgoing:
            raise ValueError("Wrong Inventory exchange direction")
        signal = _ordinary_file(marker)
        if signal.st_size or signal.st_nlink != 1:
            raise ValueError("Unexpected Inventory exchange marker")
        path = marker.with_suffix(".data")
        before = _ordinary_file(path)
        if self.reader is None:
            self.reader = self.handles.enter_context(open(path, "rb", buffering=0, opener=_open_published_message))
        return _read_bounded(self.reader, before, limit)


class ViewMessages:
    """Messages inside one host-protected, identity-pinned attempt directory.

    Ancestors are checked at enrollment, not rescanned for every page request.
    The installer must deny untrusted writes/renames to the workspace and its
    ancestors. Each operation still checks this directory's identity and the
    opened file; this is not an arbitrary-path reader.
    """

    def __init__(self, root: Path):
        ordinary(root)
        self.root = root
        self._identity = self._directory_identity()
        self._exchange = None

    @contextmanager
    def exchange(self, outgoing):
        if self._exchange is not None or outgoing not in _DIRECTIONS:
            raise ValueError("Invalid Inventory exchange")
        with ExitStack() as handles:
            self._exchange = _Exchange(handles, self._path(outgoing))
            try:
                yield
            finally:
                self._exchange = None

    def _directory_identity(self):
        info = self.root.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("View directory is not ordinary")
        return info.st_dev, info.st_ino

    def _path(self, name):
        if name not in {"ready.json", "request.json", "response.json", "process.json", "stop.request", "policy.json"}:
            raise ValueError("Unknown view message")
        if self._directory_identity() != self._identity:
            raise ValueError("View directory identity changed")
        return self.root / name

    def read(self, name, limit):
        if self._exchange is not None and name in _DIRECTIONS:
            return _decode(self._exchange.receive(self._path(name), limit))
        return _decode(self._read_bytes(name, limit))

    def read_policy(self, expected_digest: str, *, previous=None) -> PolicyValues:
        encoded = self._read_bytes("policy.json", MAX_CONFIGURATION)
        if hashlib.sha256(encoded).hexdigest() != expected_digest:
            raise ValueError("Wrong replacement Inventory policy")
        values = PolicyValues.from_revision(encoded, previous=previous)
        # A parsed object with duplicate fields or alternate spellings must
        # never pass as the byte-exact canonical policy.
        if values.encoded() != encoded:
            raise ValueError("Noncanonical replacement Inventory policy")
        return values

    def write_policy(self, values: PolicyValues):
        _write_bytes(self._path("policy.json"), values.encoded(), MAX_CONFIGURATION)

    def _read_bytes(self, name, limit):
        path = self._path(name)
        before = _ordinary_file(path)
        with open(path, "rb", opener=_open_published_message) as source:
            return _read_bounded(source, before, limit)

    def write(self, name, value, limit):
        if self._exchange is not None and name in _DIRECTIONS:
            self._exchange.publish(self._path(name), _encode(value), limit)
            return
        _write(self._path(name), value, limit)


def _decode(encoded):
    value = json.loads(encoded, object_pairs_hook=unique_object)
    if not isinstance(value, dict):
        raise ValueError("Expected an owned view message")
    return value


def write_message(path: Path, value, limit: int):
    ordinary(path.parent)
    _write(path, value, limit)


def _encode(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False).encode()


def _write(path, value, limit):
    _write_bytes(path, _encode(value), limit)


def _write_bytes(path, encoded, limit):
    if not 1 <= len(encoded) <= limit:
        raise ValueError("View message exceeds its bound")
    temporary = path.with_suffix(".pending")
    # Transient IPC, not durable publication. Atomic rename exposes only a
    # complete message; neither existing requests nor responses are replaced.
    with temporary.open("xb") as output:
        output.write(encoded)
    temporary.rename(path)
