"""Check operator handoff on disposable capacity directories without launching any worker."""

import ast
import json
from contextlib import contextmanager
from itertools import product
from pathlib import Path
from types import SimpleNamespace

import pytest


def test_fixture_hands_the_same_private_directory_to_the_operator_before_use(tmp_path):
    # The source also loads the full Windows capacity stack. Compile only this
    # context manager. The admin check, access grant and folder owner are fakes.
    path = Path(__file__).with_name("measure_shared_capacity.py")
    source = ast.parse(path.read_text(encoding="utf-8"))
    (definition,) = [
        node for node in source.body if isinstance(node, ast.FunctionDef) and node.name == "private_directory"
    ]
    events = []
    scope = {
        "contextmanager": contextmanager,
        "Path": Path,
        "json": json,
        "fixture_failure": lambda exc: {"exception": type(exc).__name__},
        "print": lambda *_a, **_kw: None,
    }

    def create(*, prefix, delete):
        assert prefix == "companion-capacity-" and delete is False
        events.append(("created", folder))
        return SimpleNamespace(name=str(folder), cleanup=lambda: events.append(("cleanup", folder)))

    def operator_grant(target):
        events.append(("operator", target))
        if outcome == "grant-error":
            raise OSError("synthetic failure")

    scope.update(tempfile=SimpleNamespace(TemporaryDirectory=create), grant_fixture_operator=operator_grant)
    module = ast.Module(body=[definition], type_ignores=[])
    exec(compile(module, str(path), "exec"), scope)
    for platform, admin, outcome in product(("nt", "posix"), (False, True), ("ok", "residual", "grant-error")):
        events.clear()
        grant = platform == "nt" and admin
        folder = tmp_path / f"{platform}_{admin}_{outcome}"
        folder.mkdir()
        scope.update(
            os=SimpleNamespace(name=platform),
            ctypes=SimpleNamespace(
                windll=SimpleNamespace(shell32=SimpleNamespace(IsUserAnAdmin=lambda admin=admin: admin))
            ),
        )
        should_fail = outcome == "residual" or (grant and outcome == "grant-error")
        expected = [("created", folder)]
        if grant:
            expected.append(("operator", folder))
        if outcome == "residual":
            (folder / "owned-iis.json").write_text("{}", encoding="utf-8")
        if should_fail:
            with pytest.raises(RuntimeError if outcome == "residual" else OSError):
                with scope["private_directory"]() as target:
                    assert outcome == "residual"
                    events.append(("used", target))
            if outcome == "residual":
                expected.append(("used", folder))
            assert (folder / "fixture-failure.json").exists()
        else:
            with scope["private_directory"]() as target:
                events.append(("used", target))
            expected.extend([("used", folder), ("cleanup", folder)])
            assert not (folder / "fixture-failure.json").exists()
        assert events == expected
