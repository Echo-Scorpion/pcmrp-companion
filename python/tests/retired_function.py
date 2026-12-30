"""Read reviewed Python definitions from pinned local revisions without starting the old app."""

import __future__

import ast
import builtins
import datetime as dt
import logging
import os
import re
import subprocess
from collections import defaultdict, deque
from functools import lru_cache
from io import BytesIO, StringIO
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]


_PLANS = {
    "d06884536e85d510027d4a499ea10653732012ca": "docs/plans/2026-02-25-production-planning-system-design.md",
    "e26ae8323fdfa869561c6a394df64617f03f6f65": "docs/plans/2026-02-24-audit-remediation-implementation-plan.md",
}


def pinned_blob(commit: str, path: str) -> bytes:
    # Load only local, pinned objects. Never check out, download or run the old app.
    assert re.fullmatch(r"[0-9a-f]{40}", commit)
    assert re.fullmatch(r"python/(pcmrp|book_builder)/[a-z_]+\.py", path) or _PLANS.get(commit) == path
    if not (ROOT / ".git").exists():
        pytest.skip("Local historical objects are required")
    result = subprocess.run(
        ["git", "--no-replace-objects", "cat-file", "--batch"],
        input=f"{commit}:{path}\n{commit}\n".encode("ascii"),
        cwd=ROOT,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1"},
        capture_output=True,
        timeout=20,
        check=True,
    )
    header, delimiter, data = result.stdout.partition(b"\n")
    assert delimiter
    if header == f"{commit}:{path} missing".encode("ascii") and data == f"{commit} missing\n".encode("ascii"):
        pytest.skip(f"Missing local historical commit {commit[:12]}")
    # A wrong file within an available commit must fail the test.
    assert re.fullmatch(rb"[0-9a-f]+ blob [0-9]+", header), header
    size = int(header.split()[-1])
    assert data[size:].startswith(f"\n{commit} commit ".encode("ascii"))
    return data[:size]


@lru_cache
def retired_source(commit, path):
    assert re.fullmatch(r"python/(pcmrp|book_builder)/[a-z_]+\.py", path)
    return ast.parse(pinned_blob(commit, path), filename=f"{commit[:12]}:{path}")


def _reviewed_builtins(label, imports=None, calendar=None):
    """Narrow both loaders to the dependencies used by these reviewed examples.

    This helps catch accidental I/O. It is not a sandbox for untrusted code.
    """
    allow = {
        "__future__",
        "_strptime",  # datetime.strptime imports the standard date parser on first use.
        "csv",
        "datetime",
        "enum",
        "hashlib",
        "json",
        "math",
        "re",
        "threading",
        "time",
        "typing",
        "uuid",
    }

    def reviewed_import(module, *args, **kwargs):
        if imports and module in imports:
            return imports[module]
        if module == "datetime" and calendar is not None:
            return SimpleNamespace(date=calendar, timedelta=dt.timedelta)
        if module == "io":
            return SimpleNamespace(StringIO=StringIO, BytesIO=BytesIO)
        if module not in allow:
            raise AssertionError(f"Unreviewed dependency in {label}: {module}")
        return builtins.__import__(module, *args, **kwargs)

    tools = dict(vars(builtins))
    for item in ("open", "input", "eval", "exec", "compile", "breakpoint"):
        tools.pop(item, None)
    return {**tools, "__import__": reviewed_import}


def retired_functions(commit, path, *names, calendar=None, owner=None, imports=None):
    # Isolate the reviewed function definitions from module startup and application I/O.
    tree = retired_source(commit, path)
    if owner is not None:
        (tree,) = [n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == owner]
    definitions = [item for item in ast.walk(tree) if isinstance(item, ast.FunctionDef) and item.name in names]
    assert sorted(item.name for item in definitions) == sorted(names)
    assert all(not item.decorator_list for item in definitions)
    for fn in definitions:
        for value in [*fn.args.defaults, *fn.args.kw_defaults]:
            if value is not None:
                ast.literal_eval(value)

    env = {
        "__builtins__": _reviewed_builtins(path, imports, calendar),
        "timezone": dt.timezone,
        "date": calendar or dt.date,
        "datetime": dt.datetime,
        "timedelta": dt.timedelta,
        "defaultdict": defaultdict,
        "deque": deque,
        "Any": Any,
        "logger": logging.getLogger(__name__),
    }
    subset = ast.Module(body=definitions, type_ignores=[])
    # Only the body is under test. Do not import a retired database adapter or
    # a live service merely to evaluate a type annotation at definition time.
    code = compile(subset, f"{commit[:12]}:{path}", "exec", flags=__future__.annotations.compiler_flag)
    exec(code, env)
    return SimpleNamespace(**{name: env[name] for name in names})


def retired_model(commit, name, *, imports=None):
    """Run a reviewed in-memory model from a pinned revision with fresh module state."""
    path = f"python/book_builder/{name}.py"
    model = ModuleType(name)
    model.__dict__["__builtins__"] = _reviewed_builtins(name, imports)
    tree = retired_source(commit, path)
    exec(compile(tree, f"{commit[:12]}:{path}", "exec"), vars(model))
    return model
