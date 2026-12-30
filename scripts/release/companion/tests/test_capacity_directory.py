"""Model the two Windows tokens without changing an ACL or starting a database."""

import importlib.util
import os
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest


@pytest.mark.skipif(
    os.name != "nt", reason="The detached Windows fixture has a separate token"
)
@pytest.mark.parametrize("elevated", [False, True])
def test_only_a_new_elevated_fixture_grants_the_operator_access(
    tmp_path, monkeypatch, elevated
):
    from book_builder.service import bom_direct_transport, practice_operator

    # Load a private module so later benchmark tests retain their real sampler.
    spec = importlib.util.spec_from_file_location(
        "capacity_fixture", Path(__file__).with_name("measure_shared_capacity.py")
    )
    capacity = importlib.util.module_from_spec(spec)
    with monkeypatch.context() as imports:
        # No process sampling is allowed in a directory-ownership test.
        imports.setitem(sys.modules, "psutil", SimpleNamespace())
        spec.loader.exec_module(capacity)

    fake_sid = "S-1-5-21-1000-1001-1002-1003"
    program = tmp_path / "fake-program"
    run = Mock()
    monkeypatch.setattr(
        capacity,
        "ctypes",
        SimpleNamespace(
            windll=SimpleNamespace(
                shell32=SimpleNamespace(IsUserAnAdmin=lambda: elevated)
            )
        ),
    )
    monkeypatch.setattr(capacity.tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(bom_direct_transport, "local_path", lambda _: program)
    monkeypatch.setattr(practice_operator, "current_sid", lambda: fake_sid)
    monkeypatch.setattr(capacity.subprocess, "run", run)
    with capacity.private_directory() as folder:
        assert folder.parent == tmp_path.resolve()
        assert list(folder.iterdir()) == []
        if elevated:
            run.assert_called_once()
            assert run.call_args.args == (
                [program, folder, "/grant", f"*{fake_sid}:(OI)(CI)F"],
            )
            assert run.call_args.kwargs["check"] is True
            assert run.call_args.kwargs["timeout"] == 10
        else:
            run.assert_not_called()
    assert not folder.exists()
