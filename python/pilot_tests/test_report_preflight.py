"""A selected native source test must not accidentally run another checkout."""

import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from pilot_tests import report_preflight


def _session(*marked, collect=False):
    def item(required):
        return SimpleNamespace(get_closest_marker=lambda key: required and key == "report_source")

    return SimpleNamespace(
        config=SimpleNamespace(option=SimpleNamespace(collectonly=collect)),
        items=[item(mark) for mark in marked],
    )


def test_only_selected_windows_source_tests_probe_once(monkeypatch, tmp_path):
    calls = []

    def probe(*args, **kwargs):
        calls.append((args, kwargs))
        assert Path(kwargs["cwd"]).is_dir()
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(subprocess, "run", probe)
    monkeypatch.setattr(report_preflight, "HOST", tmp_path / "missing.exe")
    report_preflight.check(_session(True), windows=True)
    monkeypatch.setattr(report_preflight, "HOST", Path(sys.executable))
    report_preflight.check(_session(True), windows=False)
    report_preflight.check(_session(True, collect=True), windows=True)
    report_preflight.check(_session(False, False), windows=True)
    assert calls == []
    report_preflight.check(_session(False, True, True), windows=True)
    ((call, options),) = calls
    assert call[0][0] == sys.executable
    assert not Path(options["cwd"]).exists()
    assert "PYTHONPATH" not in options["env"] and "PYTHONHOME" not in options["env"]
    assert 0 < options["timeout"] <= 20
    assert options["stderr"] == subprocess.DEVNULL


@pytest.mark.parametrize("other_checkout", [False, True])
def test_probe_compares_file_identity_even_when_both_copies_match(tmp_path, other_checkout):
    source = tmp_path / "source"
    other = tmp_path / "other"
    name = Path("book_builder/pilot/report_worker.py")
    for folder in (source, other):
        worker = folder / name
        worker.parent.mkdir(parents=True)
        worker.write_text("raise AssertionError('the probe must never render')", encoding="utf-8")
    launch = "import sys; sys.path.insert(0, sys.argv.pop())\n" + report_preflight._PROBE
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-S", "-c", launch, str(source / name), str(other if other_checkout else source)],
        cwd=tmp_path,
        timeout=15,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )
    assert result.returncode == int(other_checkout)


@pytest.mark.parametrize("failure", ["wrong checkout", "timeout", "unavailable"])
def test_probe_errors_are_setup_failures_without_environment_details(monkeypatch, failure):
    def fail(*args, **kwargs):
        if failure == "timeout":
            raise subprocess.TimeoutExpired(["private"], 1)
        if failure == "unavailable":
            raise OSError("private")
        return subprocess.CompletedProcess(args, 1, stderr=b"private")

    monkeypatch.setattr(report_preflight, "HOST", Path(sys.executable))
    monkeypatch.setattr(subprocess, "run", fail)
    with pytest.raises(pytest.UsageError, match="this checkout") as problem:
        report_preflight.check(_session(True), windows=True)
    assert "private" not in str(problem.value)
