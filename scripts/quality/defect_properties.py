"""Map historical maintenance work to executable invariants, without inferring a pass from source.

The local scan uses git + an offline GitHub issue inventory. Place generated reports under tmp.
One source case may cover several commits. One commit may require more than one case.
This is an index of claims to review, never a proof that all bugs are known.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import xml.etree.ElementTree as ET
from bisect import bisect_left
from collections import Counter, defaultdict
from pathlib import Path, PurePosixPath
from typing import Iterable

ROOT = Path(__file__).resolve().parents[2]
FIX = re.compile(r"^(fix|bugfix|revert)", re.I)
CLUE = re.compile(
    r"\b(?:fix(?:ed|es|ing)?|regression|bug|incorrect|wrong|crash|deadlock|prevent|repair|restore|avoid|stale|"
    r"duplicate|correct|misleading|lost|missing|race|hangs?)\b",
    re.I,
)
METHODS = {"exhaustive", "model", "generated", "counterexample"}
FIELDS = {"domain", "property", "case", "method", "test", "ids"}
CANDIDATES = ("landed", "other-ref", "issue", "clue")
BLOCKED = {
    "tmp",
    ".git",
    "target",
    "node_modules",
    "data",
    "dist",
    "out",
    ".venv",
    "__pycache__",
}


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def git_history(root, ref=None):
    def git(*args):
        raw = subprocess.check_output(["git", *args], cwd=root)
        return raw.decode("utf-8", errors="replace")

    landed = set(git("rev-list", ref or "HEAD").splitlines())
    records = git(
        "log", ref or "--all", "--no-merges", "--format=%x1e%H%x1f%s", "--name-only"
    )
    history = []
    for entry in records.split("\x1e"):
        if not entry.strip():
            continue
        header, *files = entry.strip().splitlines()
        sha, subject = header.split("\x1f", 1)
        paths = [file.strip() for file in files if file.strip()]
        history.append(
            dict(sha=sha, subject=subject, landed=sha in landed, files=paths)
        )
    return history


def discover(commits, issues):
    result = {}

    def add(key, kind, title, files):
        if key in result:
            raise ValueError(f"repeated historical identifier {key}")
        result[key] = {"kind": kind, "title": title, "files": files}

    for entry in commits:
        key, title = entry["sha"], entry["subject"]
        if not re.fullmatch("[0-9a-f]{40}", key) or type(entry["landed"]) is not bool:
            raise ValueError(f"invalid revision {key}")
        kind = "landed" if entry["landed"] else "other-ref"
        if not FIX.match(title):
            kind = "clue" if CLUE.search(title) else "context"
        add(key, kind, title, entry["files"])
    for entry in issues:
        labels = {item["name"] for item in entry["labels"]}
        add(
            "gh:" + str(entry["number"]),
            "issue" if "bug" in labels else "context",
            entry["title"],
            [],
        )
    return result


def identify(short, catalog, ordered):
    if isinstance(short, str) and short in catalog:
        return short
    if isinstance(short, str) and re.fullmatch("[0-9a-f]{8,39}", short):
        # All keys with this prefix are adjacent. Only the next key can
        # distinguish a unique hit from an ambiguous abbreviation.
        start = bisect_left(ordered, short)
        if start < len(ordered) and ordered[start].startswith(short):
            if start + 1 < len(ordered) and ordered[start + 1].startswith(short):
                raise ValueError(f"ambiguous revision {short}")
            return ordered[start]
    raise ValueError(f"unknown revision or issue {short!r}")


def source_file(base, path):
    parts = PurePosixPath(path).parts
    if (
        not parts
        or ":" in path
        or "\\" in path
        or path.startswith("/")
        or "/".join(parts) != path
        or any(part.lower() in BLOCKED | {".", ".."} for part in parts)
    ):
        raise ValueError(f"invalid test path {path!r}")
    file = base
    for part in parts:
        file = file / part
        if file.is_symlink() or file.is_junction():
            raise ValueError(f"linked test path {path!r}")
    if not file.resolve().is_relative_to(base.resolve()) or not file.is_file():
        raise ValueError(f"missing test {path!r}")
    return file


def _call_option(decorator, name, position=None):
    if not isinstance(decorator, ast.Call):
        return None
    if position is not None and len(decorator.args) > position:
        return decorator.args[position]
    return next((kw.value for kw in decorator.keywords if kw.arg == name), None)


def _mark(decorator):
    function = decorator.func if isinstance(decorator, ast.Call) else decorator
    return getattr(function, "attr", None) or getattr(function, "id", None)


def _parameters(node):
    # Pytest requests arguments lacking a default, including keyword-only ones.
    args = node.args
    positional = args.args[: len(args.args) - len(args.defaults)]
    names = {arg.arg for arg in positional}
    names.update(
        arg.arg
        for arg, default in zip(args.kwonlyargs, args.kw_defaults, strict=True)
        if default is None
    )
    return names


def _fixtures(members):
    fixtures = {}
    for item in members:
        if not isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for mark in item.decorator_list:
            if _mark(mark) != "fixture":
                continue
            alias = _call_option(mark, "name")
            name = (
                alias.value
                if isinstance(alias, ast.Constant) and alias.value
                else item.name
            )
            auto = _call_option(mark, "autouse")
            fixtures[name] = (
                _parameters(item),
                _call_option(mark, "params"),
                isinstance(auto, ast.Constant) and auto.value is True,
            )
    return fixtures


def _names(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return {name.strip() for name in node.value.split(",")}
    if isinstance(node, (ast.List, ast.Tuple)):
        return {name.value for name in node.elts if isinstance(name, ast.Constant)}
    return set()


def _grids(item, marks, fixtures):
    requested = _parameters(item)
    requested.update(key for key, (_, _, auto) in fixtures.items() if auto)
    overridden, direct = set(), set()
    for mark in marks:
        if not isinstance(mark, ast.Call):
            continue
        if _mark(mark) == "usefixtures":
            for arg in mark.args:
                requested.update(_names(arg))
        if _mark(mark) != "parametrize":
            continue
        yield _call_option(mark, "argvalues", 1)
        names = _names(_call_option(mark, "argnames", 0))
        overridden.update(names)
        indirect = _call_option(mark, "indirect", 2)
        if not (isinstance(indirect, ast.Constant) and indirect.value is True):
            direct.update(names - _names(indirect))

    # A fixture reused by several paths contributes once. A direct argument
    # replaces its whole fixture, an indirect one only the default parameters.
    visited = set(direct)
    while requested:
        name = requested.pop()
        if name in visited or name not in fixtures:
            continue
        visited.add(name)
        dependencies, params, _ = fixtures[name]
        requested.update(dependencies)
        if name not in overridden and params is not None:
            if not (isinstance(params, ast.Constant) and params.value is None):
                yield params


def _shared_fixtures(base, path, tree, cache):
    # Read direct named test-to-test imports. Do not execute a module, resolve
    # sys.path or follow arbitrary import chains to discover tests or fixtures.
    imported = {}
    if not path.startswith(("python/tests/", "python/pilot_tests/")):
        return imported
    for statement in tree.body:
        if not isinstance(statement, ast.ImportFrom) or statement.level:
            continue
        module = statement.module or ""
        if not re.fullmatch(r"(?:pilot_tests|tests)\.test_[a-zA-Z0-9_]+", module):
            continue
        key = ("fixtures", module)
        if key not in cache:
            file = source_file(base, "python/" + module.replace(".", "/") + ".py")
            items = ast.parse(file.read_text(encoding="utf-8-sig")).body
            cache[key] = {
                item.name: _fixtures([item])
                for item in items
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))
            }
        for alias in statement.names:
            for name, definition in cache[key].get(alias.name, {}).items():
                public = alias.asname if alias.asname and name == alias.name else name
                imported[public] = definition
    return imported


def _pytest_label(node):
    if isinstance(node, ast.Constant) and type(node.value) in (
        int,
        bool,
        str,
        type(None),
    ):
        return str(node.value)
    if (
        isinstance(node, ast.UnaryOp)
        and isinstance(node.op, (ast.USub, ast.UAdd))
        and isinstance(node.operand, ast.Constant)
        and type(node.operand.value) is int
    ):
        return str(ast.literal_eval(node))
    return None


def _pytest_row_helpers(tree):
    """Collect explicit imports without importing or evaluating the tests."""
    helpers = {"pytest.param"}
    for statement in tree.body:
        if isinstance(statement, ast.Import):
            for alias in statement.names:
                if alias.name == "pytest":
                    helpers.add((alias.asname or alias.name) + ".param")
        elif (
            isinstance(statement, ast.ImportFrom)
            and statement.module == "pytest"
            and statement.level == 0
        ):
            for alias in statement.names:
                if alias.name == "param":
                    helpers.add(alias.asname or alias.name)
    return helpers


def _pytest_titles(name, marks, grids, helpers):
    """Resolve a single dimension of unique, literal pytest IDs without executing tests.

    Prefer a row's pytest.param id, then ids, then the single argument value.
    For duplicate, escaped or computed IDs retain the variant count check.
    """
    if len(grids) != 1 or not isinstance(grids[0], (ast.List, ast.Tuple)):
        return None
    marks = [mark for mark in marks if _mark(mark) == "parametrize"]
    if len(marks) != 1 or _call_option(marks[0], "argvalues", 1) is not grids[0]:
        return None
    if len(_names(_call_option(marks[0], "argnames", 0))) != 1:
        return None
    rows = grids[0].elts
    if not rows or any(keyword.arg is None for keyword in marks[0].keywords):
        return None
    ids = _call_option(marks[0], "ids", 3)
    # Pytest treats None and empty ID sequences like an omitted ids argument.
    if isinstance(ids, ast.Constant) and ids.value is None:
        ids = None
    if ids is not None:
        if not isinstance(ids, (ast.List, ast.Tuple)):
            return None
        if not ids.elts:
            ids = None
        elif len(ids.elts) != len(rows):
            return None
    labels = []
    for index, node in enumerate(rows):
        override = None
        if (
            isinstance(node, ast.Call)
            and ast.unparse(node.func) in helpers
            and len(node.args) == 1
        ):
            if any(keyword.arg is None for keyword in node.keywords):
                return None
            override = _call_option(node, "id")
            node = node.args[0]
        explicit = ids.elts[index] if ids is not None else None
        for choice in (override, explicit):
            if choice is not None and not (
                isinstance(choice, ast.Constant) and choice.value is None
            ):
                node = choice
                break
        label = _pytest_label(node)
        if not label or not re.fullmatch(r"[a-zA-Z0-9_.-]+", label):
            return None
        labels.append(f"{name}[{label}]")
    return labels if len(labels) == len(set(labels)) else None


def python_registrations(base, path, source, cache):
    tree = ast.parse(source)
    helpers = _pytest_row_helpers(tree)
    module_fixtures = _shared_fixtures(base, path, tree, cache) | _fixtures(tree.body)
    for parent in tree.body:
        container = isinstance(parent, ast.ClassDef)
        members = parent.body if container else [parent]
        fixtures = (
            module_fixtures | _fixtures(members) if container else module_fixtures
        )
        for item in members:
            if not isinstance(
                item, (ast.FunctionDef, ast.AsyncFunctionDef)
            ) or not item.name.startswith("test"):
                continue
            marks = (parent.decorator_list if container else []) + item.decorator_list
            if any(
                re.search(
                    r"(?:^|\.)(?:skip|xfail|expectedFailure)(?:\(|$)", ast.unparse(d)
                )
                for d in marks
            ):
                continue
            body = [
                node
                for node in item.body
                if not isinstance(
                    node,
                    (ast.Pass, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef),
                )
                and not (
                    isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)
                )
            ]
            if body:
                grids = list(_grids(item, marks, fixtures))
                yield item.name, grids, _pytest_titles(item.name, marks, grids, helpers)


def expected_variants(grids, supplied):
    """Count literal pytest grids without importing application or test code."""
    size = 1
    dynamic = False
    for values in grids:
        if isinstance(values, (ast.Tuple, ast.List)) and not any(
            isinstance(value, ast.Starred) for value in values.elts
        ):
            size *= len(values.elts)
        else:
            dynamic = True
    if not size:
        raise ValueError("empty parameter grid")
    if dynamic:
        if type(supplied) is not int or supplied < size or supplied % size:
            raise ValueError("specify variants for the complete dynamic parameter grid")
        return supplied
    if supplied is not None:
        raise ValueError("variants must come from the literal parameter grid")
    return size


SCRIPT_SUFFIXES = {".js", ".jsx", ".ts", ".tsx", ".mjs", ".mts", ".cts", ".cjs"}


# Keep glob paths such as '**/*' and URL text inside their quotes. A raw
# block-comment search can swallow every test between two browser routes.
_SCRIPT_TEXT = re.compile(
    r"""'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|\x60(?:\\.|[^\x60\\])*\x60"""
    r"""|//[^\r\n]*|/\*.*?(?:\*/|\Z)""",
    re.S,
)


def script_body(text):
    def uncomment(match):
        token = match[0]
        if token.startswith("/"):
            return " " + "\n" * token.count("\n")
        return token

    return _SCRIPT_TEXT.sub(uncomment, text)


def declaration_count(file, text, name):
    suffix = file.suffix.lower()
    case = re.escape(name)
    if suffix in SCRIPT_SUFFIXES:
        # Anchor to the test statement. Do not count commented-out tests or test.skip.
        text = script_body(text)
        pattern = (
            r"^\s*(?:it|test)(?:\.(?:concurrent|serial|sequential))?\(\s*([\"\x27\x60])"
            + case
            + r"\1\s*,"
        )
    elif suffix == ".rs":
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
        pattern = (
            r"^\s*#\[(?:\w+::)?test(?:\(.*?\))?\]\s*(?:async\s+)?fn\s+"
            + case
            + r"\s*\("
        )
    elif suffix == ".ps1":
        pattern = r"(?i)^\s*it\s+([\"\x27])" + case + r"\1\s+"
    else:
        raise ValueError(f"unsupported test file type {suffix!r}")
    return len(re.findall(pattern, text, flags=re.MULTILINE))


def pester_titles(file, text, name):
    """Expand only static, single-quoted Pester 3 case grids. Never run a script."""
    clean = re.sub(r"<#.*?#>", "", text, flags=re.S)
    tokens = re.findall(r"<([A-Za-z_]\w*)>", name)
    if (
        not tokens
        or len(tokens) != name.count("<")
        or declaration_count(file, clean, name) != 1
    ):
        raise ValueError("Missing or ambiguous Pester declaration")
    rows = re.findall(
        r"(?im)^[ \t]*It[ \t]+'"
        + re.escape(name)
        + r"'[ \t]+-TestCases\s+@\(([^()]{1,8192})\)\s*\{",
        clean,
    )
    if len(rows) != 1:
        raise ValueError("Expected an active literal Pester grid")
    result = []
    for row in rows[0].split(","):
        fields = {}
        literal = re.fullmatch(r"\s*@\{([^{}]+)\}\s*", row)
        if not literal:
            raise ValueError("Invalid Pester parameter row")
        for item in literal[1].split(";"):
            pair = re.fullmatch(
                r"\s*([a-zA-Z_]\w*)\s*=\s*('[^'\r\n]+'|\$true|\$false|0|[1-9][0-9]{0,8})\s*",
                item,
            )
            if not pair or pair[1].lower() in fields:
                raise ValueError("Expect distinct, static Pester parameters")
            value = pair[2]
            fields[pair[1].lower()] = {"$true": "True", "$false": "False"}.get(
                value, value.strip("'")
            )
        if any(key.lower() not in fields for key in tokens):
            raise ValueError("Missing Pester title parameter")
        title = re.sub(r"<([a-zA-Z_]\w*)>", lambda m: fields[m[1].lower()], name)
        if title in result or declaration_count(file, clean, title):
            raise ValueError("Ambiguous expanded Pester title")
        result.append(title)
    return result


def _literal_list(item, text):
    """Require a nonempty comma-separated list before extracting any values."""
    if not re.fullmatch(rf"\s*{item}(?:\s*,\s*{item})*\s*,?\s*", text):
        raise ValueError("expected comma-separated literals without gaps")
    return re.findall(item, text)


# Decimal integers small enough to retain their exact spelling in JS titles.
_TITLE_NUMBER = r"(?:0|[1-9][0-9]{0,14})"


def _literal_pair_rows(binding, array):
    keys = _literal_list(r"[a-zA-Z_][a-zA-Z_0-9]*", binding[1:-1])
    if len(keys) != 2 or len(set(keys)) != 2:
        raise ValueError("expected two distinct names in each pair")
    row = rf"\[\s*({_TITLE_NUMBER})\s*,\s*({_TITLE_NUMBER})\s*\]"
    for values in _literal_list(row, array):
        yield dict(zip(keys, values, strict=True))


def _literal_object_rows(binding, array, string):
    identifier = r"[a-zA-Z_][a-zA-Z_0-9]*"
    keys = _literal_list(identifier, binding[1:-1])
    fields = set(keys)
    if len(fields) != len(keys) or "__proto__" in fields:
        raise ValueError("expected distinct plain object bindings")
    pair = rf"({identifier})\s*:\s*({string}|{_TITLE_NUMBER})"
    for body in _literal_list(r"\{([^{}]+)\}", array):
        row = {}
        for key, raw in _literal_list(pair, body):
            value = raw[1:-1] if raw[0] in ("'", '"') else raw
            if key in row or value.strip() != value:
                raise ValueError("expected unique keys and trimmed literal values")
            row[key] = value
        if row.keys() != fields:
            raise ValueError("scenario fields must match the loop bindings")
        yield row


def _each_rows(array):
    """Read quoted strings and small integers without running the test module."""
    string = r"""(?:'[^'\\\r\n]*'|"[^"\\\r\n]*")"""
    if not array.lstrip().startswith("["):
        return [[value] for value in _literal_list(string, array)]
    rows = [
        _literal_list(rf"(?:{string}|{_TITLE_NUMBER})", values)
        for values in _literal_list(r"\[([^\[\]]+)\]", array)
    ]
    if len({len(row) for row in rows}) != 1:
        raise ValueError("test.each rows have different sizes")
    return rows


def each_titles(file, text, name):
    """Match the exact Vitest names for a literal list or a fixed-width table."""
    tokens = re.findall(r"%[sd]", name)
    if not tokens or name.count("%") != len(tokens) or re.search(r"[\\\x60\r\n]", name):
        raise ValueError("expected plain %s and %d slots")
    source = script_body(text)
    pattern = (
        r"^[ \t]*(?:it|test)\.each\(\s*\[((?:[^\[\]]|\[[^\[\]]{1,1024}\]){1,8192})\]"
        r"(?:\s+as\s+const)?\s*\)\s*\(\s*(['\x22])" + re.escape(name) + r"\2\s*,"
    )
    grids = re.findall(pattern, source, flags=re.M)
    if len(grids) != 1 or declaration_count(file, source, name):
        raise ValueError("expected one unambiguous literal test.each registration")
    titles = []
    for row in _each_rows(grids[0][0]):
        if len(row) < len(tokens):
            raise ValueError("not enough columns for each test title")
        values = []
        for i, token in enumerate(tokens):
            literal = row[i]
            quoted = literal[0] in ("'", '"')
            if quoted != (token == "%s"):
                raise ValueError("test.each placeholder type mismatch")
            value = literal[1:-1] if quoted else literal
            if not value or value.strip() != value or " > " in value:
                raise ValueError("expected a plain scenario value")
            values.append(value)
        fields = iter(values)
        titles.append(re.sub(r"%[sd]", lambda _: next(fields), name))
    if len(set(titles)) != len(titles):
        raise ValueError("test.each rows must have distinct names")
    if any(declaration_count(file, source, title) for title in titles):
        raise ValueError("test.each row collides with a literal test")
    return titles


def literal_titles(file, text, name):
    """Expand a directly enclosing literal loop without evaluating test code."""
    tokens = re.findall(r"\$\{([a-zA-Z_]\w*)\}", name)
    if (
        not tokens
        or name.count("${") != len(tokens)
        or re.search(r"[\\\x60\r\n]", name)
    ):
        raise ValueError("expected plain named placeholders")
    pattern = (
        r"^[ \t]*for\s*\(\s*const\s+([a-zA-Z_]\w*|\{[^{}]{1,512}\}|\[[^\[\]]{1,128}\])"
        r"\s+of\s*\[((?:[^\[\]]|\[[^\[\]]{1,64}\]){1,8192})\](\s+as\s+const)?"
        r"\s*\)\s*\{\s*(?:it|test)\(\s*`" + re.escape(name) + r"`\s*,"
    )
    arrays = re.findall(pattern, text, flags=re.M)
    if len(arrays) != 1:
        raise ValueError("expected a directly enclosing literal loop")
    binding, array, as_const = arrays[0]
    string = r"""(?:'[^'\\\r\n]+'|"[^"\\\r\n]+")"""
    if binding.startswith("[") or (binding.startswith("{") and as_const):
        rows = (
            _literal_pair_rows(binding, array)
            if binding.startswith("[")
            else _literal_object_rows(binding, array, string)
        )
        titles = []
        for row in rows:
            if any(token not in row for token in tokens):
                raise ValueError("title refers to an unbound scenario field")
            title = name
            for token in tokens:
                title = title.replace("${" + token + "}", row[token])
            titles.append(title)
    elif tokens == [binding]:
        values = [s[1:-1] for s in _literal_list(string, array)]
        if any(v.strip() != v for v in values):
            raise ValueError("expected trimmed scenarios")
        titles = [name.replace("${" + binding + "}", v) for v in values]
    else:
        raise ValueError(
            "expected literal strings, numeric pairs or plain objects as const"
        )
    if len(titles) != len(set(titles)):
        raise ValueError("generated scenario titles must be distinct")
    if any(declaration_count(file, text, title) for title in titles):
        raise ValueError("generated case collides with a literal declaration")
    return titles


def _checked(base, data, catalog, ordered, cache):
    if not isinstance(data, dict) or set(data) - {"variants"} != FIELDS:
        raise ValueError(f"expected {sorted(FIELDS)}")
    if "variants" in data and type(data["variants"]) is not int:
        raise ValueError("variants must be a positive integer")
    for key in FIELDS - {"ids"}:
        if (
            not isinstance(data[key], str)
            or not data[key].strip()
            or data[key].strip() != data[key]
        ):
            raise ValueError(f"invalid {key}")
    if not isinstance(data["ids"], list) or data["method"] not in METHODS:
        raise ValueError("invalid ids or method")
    ids = [identify(short, catalog, ordered) for short in data["ids"]]
    if len(ids) != len(set(ids)):
        raise ValueError("aliases of same identifier on one claim")
    case = check_case(base, data["test"], data["case"], cache, data.get("variants"))
    return {**data, "ids": ids, **case}


def check_case(base, path, name, cache, variants=None):
    """Bind a named result to an active declaration and all of its inputs."""
    if not all(
        isinstance(item, str) and item and item.strip() == item for item in (path, name)
    ):
        raise ValueError("Expected a test path and case name")
    if variants is not None and (type(variants) is not int or variants < 1):
        raise ValueError("variants must be a positive integer")
    # Never reuse a checked path outside the same audit. The cache already
    # holds this exact spelling's declarations from the first validated read.
    if path not in cache:
        file = source_file(base, path)
        source = file.read_text(encoding="utf-8-sig")
        if file.suffix.lower() == ".py":
            definitions = defaultdict(list)
            for case, grids, labels in python_registrations(base, path, source, cache):
                definitions[case].append((grids, labels))
            cache[path] = definitions
        else:
            cache[path] = source
    else:
        file = PurePosixPath(path)
    grids = []
    titles = None
    if file.suffix.lower() == ".py":
        declarations = cache[path].get(name, [])
        count = len(declarations)
        if count == 1:
            grids, titles = declarations[0]
    elif file.suffix.lower() in SCRIPT_SUFFIXES and re.search(r"%[sd]", name):
        titles = each_titles(file, cache[path], name)
        count = 1
    else:
        count = declaration_count(file, cache[path], name)
    if count != 1:
        raise ValueError(f"{path} defines {count} active cases named {name!r}")
    variants = expected_variants(grids, variants)
    result = {"test": path, "case": name, "variants": variants}
    if file.suffix.lower() in SCRIPT_SUFFIXES and "${" in name:
        titles = literal_titles(file, script_body(cache[path]), name)
    elif file.suffix.lower() == ".ps1" and "<" in name:
        titles = pester_titles(file, cache[path], name)
    if titles is not None:
        result.update(titles=titles, variants=len(titles))
    return result


def audit(base, catalog):
    claims = []
    errors = []
    seen = set()
    cache = {}
    ordered = sorted(catalog)
    for file in sorted((base / "docs/quality/properties").glob("*.json")):
        if file.is_symlink():
            raise ValueError(f"invalid index {file.name}")
        entries = load_json(file)
        if not isinstance(entries, list) or not entries:
            raise ValueError(f"empty or malformed index {file.name}")
        for index, record in enumerate(entries, 1):
            try:
                claim = _checked(base, record, catalog, ordered, cache)
                key = (claim["test"], claim["case"], claim["property"])
                if key in seen:
                    raise ValueError(f"duplicate property {key}")
                claims.append({**claim, "scope": file.stem})
                seen.add(key)
            except (ValueError, SyntaxError) as exc:
                errors.append(f"{file.name} {index} - {exc}")
    if errors:
        raise ValueError("\n".join(errors))
    return claims


def _check_pester_sources(report):
    # The input digest covers suite names. Only attribute a passing example
    # to the exact script named by its direct parent, even in a combined run.
    for suite in report:
        path = suite.get("name")
        if (
            suite.tag != "testsuite"
            or not path
            or not len(suite)
            or suite.get("tests") != str(len(suite))
            or any(
                case.tag != "testcase"
                or len(case)
                or case.get("file") != path
                or case.get("classname") != path
                for case in suite
            )
        ):
            raise ValueError(
                "Expected an exact detached Pester script path for each case"
            )


def evidence(files: Iterable[Path], claims):
    """Read current JUnit results from local checks. No fuzzy basename match.

    Explicit relative file names win. Standard pytest xunit2 uses a dotted classname
    instead. Multiple matches, skipped cases and conflicting results do not verify.
    """
    candidates = defaultdict(set)
    required = {}
    declarations = {}
    expanded = set()
    for claim in claims:
        key = (claim["test"], claim["case"])
        if "titles" in claim:
            expanded.add(key)
        for title in claim.get("titles", [claim["case"]]):
            candidates[title].add(claim["test"])
            if declarations.setdefault((claim["test"], title), key) != key:
                raise ValueError("ambiguous runtime case")
        total = claim.get("variants", 1)
        if required.setdefault(key, total) != total:
            raise ValueError("conflicting variants for one case")
    results = defaultdict(list)
    observed = defaultdict(set)
    pester_reports = []
    for file in files:
        raw = file.read_text(encoding="utf-8-sig")
        if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", raw, re.I):
            raise ValueError("DTD declarations not supported in local test reports")
        suite = ET.fromstring(raw)
        if suite.tag not in {"testsuites", "testsuite"}:
            raise ValueError("expected JUnit report")
        pester = suite.get("format") == "companion-pester-1"
        if pester:
            _check_pester_sources(suite)
            pester_reports.append(suite)
        for item in suite.iter("testcase"):
            source = item.get("file") or item.get("classname") or ""
            if source.lower().endswith(".ps1") or pester:
                if not pester:
                    raise ValueError("Expected a verified detached Pester result")
                # A literal and an expanded case must not satisfy one another.
                # Require a verified path and full title, never a pytest suffix.
                target = declarations.get((source, item.get("name")))
                if target is None or item.get("parameterized") != (
                    "yes" if target in expanded else "no"
                ):
                    continue
            name = item.get("name") or ""
            if (
                name not in candidates
                and " > " in name
                and item.get("classname", "").endswith(
                    (".ts", ".tsx", ".js", ".jsx", ".mjs")
                )
            ):
                name = name.rsplit(" > ", 1)[-1]
            if name not in candidates and item.get("classname", "").endswith(
                (".ts", ".tsx", ".js", ".jsx", ".mjs")
            ):
                continue
            title = name
            if name not in candidates:
                name = re.sub(r"\[.*\]\Z", "", name)
            if name not in candidates:
                continue
            paths = candidates[name]
            if item.get("file"):
                tag = item.get("file").replace("\\", "/").removeprefix("./")
                matches = [
                    p
                    for p in paths
                    if tag
                    in {
                        p,
                        p.removeprefix("python/"),
                        p.removeprefix("apps/aerial-book-builder/"),
                    }
                ]
            else:
                tag = item.get("classname", "").replace("\\", "/").removeprefix("./")
                matches = []
                for path in paths:
                    if path.endswith(".py"):
                        module = (
                            path.removeprefix("python/")
                            .removesuffix(".py")
                            .replace("/", ".")
                        )
                        if any(
                            re.fullmatch(re.escape(prefix) + r"(?:\.Test\w*)?", tag)
                            for prefix in (module, "python." + module)
                        ):
                            matches.append(path)
                    elif tag in {path, path.removeprefix("apps/aerial-book-builder/")}:
                        matches.append(path)
            if len(matches) == 1:
                passed = item.get("status", "run") in {"run", "passed"} and all(
                    part.tag in {"system-out", "system-err", "properties"}
                    for part in item
                )
                key = declarations[matches[0], name]
                if key in expanded:
                    if title == name:
                        results[key].append(passed)
                        observed[key].add(name)
                    continue
                results[key].append(passed)
                reported_name = item.get("name", "")
                # Rerunning a subset cannot fill in an unseen input.
                if required[key] == 1 or reported_name != name:
                    observed[key].add(reported_name if required[key] > 1 else name)
                else:
                    results[key].append(False)
    if pester_reports:
        # Verify the source snapshot after reading every report and before
        # crediting any claim. Isolated Python needs an explicit script path.
        import runpy

        adapter = runpy.run_path(str(Path(__file__).with_name("pester_results.py")))
        adapter["verify_batch"](ROOT, pester_reports)
    return {
        key
        for key, passed in results.items()
        if all(passed) and len(observed[key]) == required[key]
    }


def fix_rows(catalog, claims, passed=(), *, kinds=CANDIDATES):
    by_id = defaultdict(list)
    for item in claims:
        for key in item["ids"]:
            by_id[key].append(item)
    rows = []
    for key, info in catalog.items():
        if info["kind"] not in kinds:
            continue
        links = by_id[key]
        cases = {(item["test"], item["case"]) for item in links}
        rows.append(
            {
                "id": key,
                **info,
                "cases": len(cases),
                "verified": bool(cases) and cases.issubset(passed),
                "scopes": sorted({item["scope"] for item in links}),
                "links": sorted({f"{path}::{name}" for path, name in cases}),
            }
        )
    return rows


def coverage_by_scope(rows, claims, passed):
    """Count distinct runnable cases and fully verified links for each review area."""
    related = defaultdict(list)
    for row in rows:
        for scope in row["scopes"]:
            related[scope].append(row)
    grouped = defaultdict(list)
    for claim in claims:
        grouped[claim["scope"]].append((claim["test"], claim["case"]))
    result = {}
    for scope, properties in sorted(grouped.items()):
        cases = set(properties)
        summary = {
            "properties": len(properties),
            "passed": sum(key in passed for key in properties),
            "cases": len(cases),
            "cases_passed": len(cases.intersection(passed)),
        }
        for kind, key in (("landed", "landed"), ("issue", "issues")):
            links = [row for row in related[scope] if row["kind"] == kind]
            summary[key] = len(links)
            summary[key + "_verified"] = sum(row["verified"] for row in links)
        result[scope] = summary
    return result


def list_counts(rows, claims):
    totals = {}
    for kind in CANDIDATES:
        group = [row for row in rows if row["kind"] == kind]
        mapped = sum(bool(row["cases"]) for row in group)
        totals[kind] = {
            "total": len(group),
            "linked": mapped,
            "unlinked": len(group) - mapped,
            "all_links_passed": sum(row["verified"] for row in group),
        }
    scopes = Counter(item["scope"] for item in claims)
    print(
        json.dumps(
            {"inventory": totals, "properties": len(claims), "by_scope": scopes},
            indent=2,
        )
    )
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--issues",
        type=Path,
        required=True,
        help="Local GitHub issue export with labels",
    )
    parser.add_argument(
        "--history",
        type=Path,
        help="Optional frozen history instead of current git refs",
    )
    parser.add_argument(
        "--junit", type=Path, required=False, action="append", default=[]
    )
    parser.add_argument(
        "--report", type=Path, help="Write detailed review JSON to a new local file"
    )
    parser.add_argument(
        "--complete",
        action="store_true",
        help="Require passing evidence for every candidate",
    )
    args = parser.parse_args()
    history = load_json(args.history) if args.history else git_history(ROOT)
    catalog = discover(history, load_json(args.issues))
    claims = audit(ROOT, catalog)
    passed = evidence(args.junit, claims)
    rows = fix_rows(catalog, claims, passed)
    totals = list_counts(rows, claims)
    if args.report:
        with args.report.open("x", encoding="utf-8", newline="\n") as out:
            json.dump(
                {
                    "counts": totals,
                    "coverage_by_scope": coverage_by_scope(rows, claims, passed),
                    "rows": rows,
                    "claims": [
                        {**claim, "passed": (claim["test"], claim["case"]) in passed}
                        for claim in claims
                    ],
                },
                out,
                ensure_ascii=False,
                indent=2,
            )
            out.write("\n")
    if args.complete and (
        not rows
        or not all(row["verified"] for row in rows)
        or any((item["test"], item["case"]) not in passed for item in claims)
    ):
        raise SystemExit(
            "Missing properties or passing evidence. See the review report."
        )


if __name__ == "__main__":
    main()
