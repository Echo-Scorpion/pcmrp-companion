"""Private IPC retains file bounds and identity after directory admission."""

import ctypes
import os
import tracemalloc
from ctypes import wintypes

import pytest

from book_builder.service.view_protocol import MAX_RESPONSE, ViewMessages

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows private message file metadata")


@pytest.fixture
def messages(tmp_path):
    root = tmp_path / "attempt"
    root.mkdir()
    return ViewMessages(root)


def test_messages_round_trip_and_refuse_replacement(messages):
    messages.write("request.json", {"id": "one"}, 100)
    assert messages.read("request.json", 100) == {"id": "one"}
    with pytest.raises(FileExistsError):
        messages.write("request.json", {"id": "two"}, 100)
    assert messages.read("request.json", 100) == {"id": "one"}


@pytest.mark.parametrize("share_read", [True, False])
def test_reader_respects_sharing_while_rename_handle_is_open(messages, share_read):
    pending = messages.root / "response.pending"
    pending.write_bytes(b'{"id":"published"}')
    kernel = ctypes.WinDLL("kernel32.dll", winmode=0x800, use_last_error=True)
    create_file = kernel.CreateFileW
    create_file.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    create_file.restype = wintypes.HANDLE
    close_handle = kernel.CloseHandle
    close_handle.argtypes = [wintypes.HANDLE]
    close_handle.restype = wintypes.BOOL
    delete_access = 0x00010000
    share_write_delete = 0x6
    share_read_access = 0x1 if share_read else 0
    open_existing = 3
    handle = create_file(
        str(pending), delete_access, share_write_delete | share_read_access, None, open_existing, 0, None
    )
    assert handle != ctypes.c_void_p(-1).value
    try:
        pending.rename(messages.root / "response.json")
        if share_read:
            assert messages.read("response.json", 100) == {"id": "published"}
        else:
            with pytest.raises(PermissionError) as error:
                messages.read("response.json", 100)
            assert error.value.winerror == 32
    finally:
        assert close_handle(handle)


@pytest.mark.parametrize("encoded", [b"[]", b'{"id":1,"id":2}', b"{}" * 60, b""])
def test_invalid_or_oversized_message_refused(messages, encoded):
    (messages.root / "request.json").write_bytes(encoded)
    with pytest.raises(ValueError):
        messages.read("request.json", 100)


def test_hard_link_message_is_refused(messages):
    original = messages.root / "original.json"
    original.write_text("{}", encoding="utf-8")
    (messages.root / "request.json").hardlink_to(original)
    with pytest.raises(ValueError, match="identity changed"):
        messages.read("request.json", 100)


def test_changed_directory_is_refused(messages, tmp_path):
    source, saved = messages.root.resolve(), (tmp_path / "saved").resolve()
    assert source.is_relative_to(tmp_path.resolve()) and saved.is_relative_to(tmp_path.resolve())
    source.rename(saved)
    source.mkdir()
    with pytest.raises(ValueError, match="directory identity changed"):
        messages.write("request.json", {"id": "one"}, 100)
    assert not list(source.iterdir())


def test_no_arbitrary_message_path(messages):
    with pytest.raises(ValueError, match="Unknown view message"):
        messages.read("../other.json", 100)


def test_oversized_write_does_not_publish(messages):
    with pytest.raises(ValueError, match="exceeds its bound"):
        messages.write("request.json", {"value": "x" * 101}, 100)
    assert not list(messages.root.iterdir())


def test_small_response_does_not_allocate_the_maximum_message_bound(messages):
    value = {"rows": ["x" * 100 for _ in range(100)]}
    messages.write("response.json", value, MAX_RESPONSE)
    tracing = tracemalloc.is_tracing()
    tracemalloc.start()
    try:
        baseline = tracemalloc.get_traced_memory()[0]
        tracemalloc.reset_peak()
        assert messages.read("response.json", MAX_RESPONSE) == value
        peak = tracemalloc.get_traced_memory()[1] - baseline
    finally:
        if not tracing:
            tracemalloc.stop()
    # A small response must not reserve the entire 17 MiB protocol allowance.
    assert peak < 1024 * 1024


@pytest.mark.parametrize("before,after", [(b"{}", b'{"value":1}'), (b'{"value":1}', b"{}")])
def test_message_size_change_after_open_is_refused(messages, monkeypatch, before, after):
    path = messages.root / "response.json"
    path.write_bytes(before)
    original = os.fstat

    def changed(fileno):
        info = original(fileno)
        path.write_bytes(after)
        return info

    monkeypatch.setattr(os, "fstat", changed)
    with pytest.raises(ValueError, match="size changed"):
        messages.read("response.json", MAX_RESPONSE)


@pytest.mark.parametrize(
    ("outgoing", "incoming"), [("request.json", "response.json"), ("response.json", "request.json")]
)
def test_exchange_pins_buffers_and_hands_off_only_complete_pages(messages, outgoing, incoming, monkeypatch):
    from book_builder.service import view_protocol

    peer = ViewMessages(messages.root)
    opens = []
    original = view_protocol._open_published_message

    def observed(path, flags):
        opens.append(path)
        return original(path, flags)

    monkeypatch.setattr(view_protocol, "_open_published_message", observed)
    with messages.exchange(outgoing), peer.exchange(incoming):
        for size in (8500, 12, 300, 1):
            data = {"payload": "a" * size}
            messages.write(outgoing, data, 9000)
            with pytest.raises(FileExistsError):
                messages.write(outgoing, {"payload": "overwritten"}, 9000)
            with pytest.raises(ValueError, match="bound"):
                peer.read(outgoing, size)
            assert peer.read(outgoing, 9000) == data
            (messages.root / outgoing).unlink()
            with pytest.raises(FileNotFoundError):
                peer.read(outgoing, 9000)
            peer.write(incoming, {"id": size}, 100)
            assert messages.read(incoming, 100) == {"id": size}
            (messages.root / incoming).unlink()
        assert len(opens) == 2
        with pytest.raises(PermissionError):
            (messages.root / outgoing).with_suffix(".data").write_bytes(b"wrong")
        with pytest.raises(ValueError):
            messages.write(incoming, {}, 10)
        with pytest.raises(ValueError):
            messages.read(outgoing, 100)
        with pytest.raises(ValueError, match="bound"):
            messages.write(outgoing, {"wrong": "too long"}, 4)
        assert not (messages.root / outgoing).exists()
    assert not list(messages.root.iterdir())


def test_exchange_rejects_an_unexpected_marker_and_a_preexisting_buffer(messages):
    peer = ViewMessages(messages.root)
    with messages.exchange("request.json"), peer.exchange("response.json"):
        (messages.root / "response.json").write_bytes(b'{"id":"wrong"}')
        with pytest.raises(ValueError, match="marker"):
            messages.read("response.json", 128)
    data = messages.root / "request.data"
    data.write_bytes(b"do not change")
    with pytest.raises(FileExistsError), messages.exchange("request.json"):
        pytest.fail("a pre-existing buffer must not be overwritten")
    assert data.read_bytes() == b"do not change"
