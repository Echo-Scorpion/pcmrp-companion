"""Injected native failures exercise isolation cleanup without making objects."""

from types import SimpleNamespace

import owned_process
import pytest


def test_restore_failure_attempts_both_restores_and_retains_only_unclosed_handles(monkeypatch):
    calls = []

    def restore_station(handle):
        calls.append(("restore_station", handle))
        return handle != 10  # Selecting the new station succeeds; restoring fails.

    def restore_desktop(handle):
        calls.append(("restore_desktop", handle))
        return False

    def close_desktop(handle):
        calls.append(("close_desktop", handle))
        return False

    def close_station(handle):
        calls.append(("close_station", handle))
        return True

    monkeypatch.setattr(
        owned_process,
        "user",
        SimpleNamespace(
            GetProcessWindowStation=lambda: 10,
            GetThreadDesktop=lambda _thread: 11,
            CreateWindowStationW=lambda *_args: 20,
            SetProcessWindowStation=restore_station,
            CreateDesktopW=lambda *_args: 21,
            SetThreadDesktop=restore_desktop,
            CloseDesktop=close_desktop,
            CloseWindowStation=close_station,
        ),
    )
    monkeypatch.setattr(owned_process, "object_name", lambda _handle: "synthetic-station")

    with pytest.raises(Exception) as raised:
        owned_process.PrivateStation()

    assert calls == [
        ("restore_station", 20),
        ("restore_station", 10),
        ("restore_desktop", 11),
        ("close_desktop", 21),
        ("close_station", 20),
    ]
    assert isinstance(raised.value, owned_process.IsolationSetupUnverified)
    assert raised.value.resources.desktop_handle == 21
    assert raised.value.resources.station_handle is None
    assert len(raised.value.errors) == 3


def test_interruption_restores_original_objects_and_preserves_interrupt(monkeypatch):
    calls = []

    def native_call(name, handle):
        calls.append((name, handle))
        return True

    def interrupt_desktop_creation(*_args):
        raise KeyboardInterrupt("Injected interruption after selecting the private station")

    monkeypatch.setattr(
        owned_process,
        "user",
        SimpleNamespace(
            GetProcessWindowStation=lambda: 10,
            GetThreadDesktop=lambda _thread: 11,
            CreateWindowStationW=lambda *_args: 20,
            SetProcessWindowStation=lambda handle: native_call("restore_station", handle),
            CreateDesktopW=interrupt_desktop_creation,
            SetThreadDesktop=lambda handle: native_call("restore_desktop", handle),
            CloseDesktop=lambda handle: native_call("close_desktop", handle),
            CloseWindowStation=lambda handle: native_call("close_station", handle),
        ),
    )
    monkeypatch.setattr(owned_process, "object_name", lambda _handle: "synthetic-station")

    with pytest.raises(KeyboardInterrupt) as raised:
        owned_process.PrivateStation()

    assert calls == [
        ("restore_station", 20),
        ("restore_station", 10),
        ("restore_desktop", 11),
        ("close_station", 20),
    ]
    assert isinstance(raised.value.__cause__, owned_process.IsolationSetupUnverified)
    assert raised.value.__cause__.resources.desktop_handle is None
    assert raised.value.__cause__.resources.station_handle is None
