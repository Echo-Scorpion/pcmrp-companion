"""Run the renderer's real image-count check on synthetic job records without starting the renderer."""

import ast
import itertools
import os
from pathlib import Path
from types import SimpleNamespace

import pytest


def controller():
    # Only the nested observation predicate and its two standard-library imports.
    # No native setup, process discovery, rendering or document operations run.
    source = Path(__file__).with_name("checklist_native.py")
    tree = ast.parse(source.read_text(encoding="utf-8"), filename=str(source))
    imports = [
        item
        for item in tree.body
        if (isinstance(item, ast.Import) and [a.name for a in item.names] == ["os"])
        or (
            isinstance(item, ast.ImportFrom)
            and item.module == "collections"
            and [a.name for a in item.names] == ["Counter"]
        )
    ]
    (render,) = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "render"]
    (predicate,) = [n for n in render.body if isinstance(n, ast.FunctionDef) and n.name == "observe_controller"]
    assert len(imports) == 2, "The renderer must import path normalization and counting."
    scope = {
        "root": Path("fake-renderer"),
        "console": Path("test-windows") / "console.exe",
        "jobs": {"controller": SimpleNamespace(handle=object())},
        "deadline": 1,
        "observe_members": lambda *args, **kwargs: None,
        "observations": {"controller": {}},
    }
    module = ast.Module(body=[*imports, predicate], type_ignores=[])
    exec(compile(module, str(source), "exec"), scope)

    def inspect(images, total, complete):
        scope["observations"]["controller"] = {
            i: SimpleNamespace(record=lambda name=name: {"image": name}) for i, name in enumerate(images)
        }
        scope["win32job"] = SimpleNamespace(
            JobObjectBasicAccountingInformation=1, QueryInformationJobObject=lambda *_: {"TotalProcesses": total}
        )
        scope["result"] = {}
        scope["observe_controller"](complete=complete)
        return scope["result"]["controllerTotalProcesses"]

    return inspect


def test_observed_controller_images_match_the_exact_completion_model():
    check = controller()
    allowed = [
        "fake-renderer/program/python.exe",
        "fake-renderer/program/python-core-3.12.14/bin/python.exe",
        "test-windows/console.exe",
    ]
    candidates = [str(Path(n)) for n in allowed] + ["unexpected.exe"]
    if os.name == "nt":
        candidates.append(allowed[0].upper())
    for length in range(4):
        for seq in itertools.product(range(len(candidates)), repeat=length):
            images = [candidates[i] for i in seq]
            codes = [i if i < 4 else 0 for i in seq]
            for total, complete in itertools.product((length, length + 1), (False, True)):
                ok = (
                    total <= 3
                    and 3 not in codes
                    and len(set(codes)) == len(codes)
                    and (not complete or (total == length and {0, 1} <= set(codes)))
                )
                if ok:
                    assert check(images, total, complete) == total
                else:
                    with pytest.raises(RuntimeError, match="content-controller"):
                        check(images, total, complete)
