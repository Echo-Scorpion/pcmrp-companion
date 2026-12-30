"""A new idle child can finish starting during the next Report selection."""

import json
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Event
from types import SimpleNamespace

import pytest

from book_builder.service import document_standby as supervisor


@pytest.fixture
def starting(tmp_path):
    idle = object.__new__(supervisor.DocumentStandby)
    idle.process = SimpleNamespace(poll=lambda: None)
    idle.slot = tmp_path
    return idle


@pytest.mark.parametrize("condition", ["ready", "foreign", "timeout", "closed", "expired", "stopping", "io"])
def test_wait_for_report_startup_is_bounded_and_rechecks_the_exact_slot(starting, condition, monkeypatch):
    remaining = 0.35 if condition != "expired" else -1
    deadline = datetime.now(UTC) + timedelta(seconds=remaining)
    stop = Event()
    if condition == "stopping":
        stop.set()
    if condition == "closed":
        starting.process.poll = lambda: 64
    waits = []

    @contextmanager
    def changes(path):
        assert condition not in {"expired", "stopping", "closed"}
        assert path == starting.slot
        if condition == "io":
            raise OSError

        def changed(timeout):
            assert 0 < timeout <= 350
            waits.append(timeout)
            if condition == "timeout":
                return False
            if len(waits) == 1:
                return True  # Unrelated notification.
            assert len(waits) == 2
            (path / "ready.json").write_text(json.dumps({"slot": path.name if condition == "ready" else "other"}))
            return True

        yield changed

    monkeypatch.setattr(supervisor, "directory_changes", changes)
    assert starting.ready_for_report(deadline, stop) is (condition == "ready")
    if condition in {"ready", "foreign"}:
        assert len(waits) == 2
    else:
        assert len(waits) == int(condition == "timeout")


def test_wait_for_report_startup_never_restarts_the_budget_or_trusts_a_signal(starting, monkeypatch):
    ticks = iter([0, 0, 1.9, 2.1])
    waits = []

    @contextmanager
    def changes(_path):
        def changed(timeout):
            waits.append(timeout)
            return True

        yield changed

    monkeypatch.setattr(supervisor, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(supervisor, "directory_changes", changes)
    assert not starting.ready_for_report(datetime.now(UTC) + timedelta(seconds=120), Event())
    assert len(waits) == 2 and waits[0] == 2000 and 99 <= waits[1] <= 100


def test_report_startup_checks_marker_that_arrived_while_arming(starting, monkeypatch):
    @contextmanager
    def changes(path):
        (path / "ready.json").write_text(json.dumps({"slot": path.name}))
        yield lambda *_: pytest.fail("Already published")

    monkeypatch.setattr(supervisor, "directory_changes", changes)
    assert starting.ready_for_report(datetime.now(UTC) + timedelta(seconds=120), Event())
