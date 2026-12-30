"""Optional workstation-only ESLint reuse. Never substitute a previous exit code."""

from __future__ import annotations

import hashlib
import os
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
from pathlib import Path

# This rule set uses file-local checks only. A new configuration needs a review
# before opting in (in particular, type-aware or cross-file rules).
REVIEWED = "0dca8358087d0404100b5441c3d10bc3516958dff4a4fb653f1aedb3567190f3"
MAX_BYTES = 32 * 1024 * 1024
SOURCE = (".ts", ".tsx", ".js", ".cjs", ".mjs")
CODE = (".js", ".cjs", ".mjs", ".json", ".node", ".wasm")
IGNORED = {
    "dist",
    "coverage",
    "src-tauri/target",
    "src/pilot/generated",
    "src/service/generated",
    "tmp/type-runtime",
    "tmp/type-catalog",
}


def _ordinary(path: Path, *, directory=False):
    info = path.lstat()
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    if (
        not kind(info.st_mode)
        or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise ValueError(f"Unexpected link or file type in {path.name}")


def _folder(root: Path) -> Path:
    directory = root
    for name in ("tmp", "lint-cache"):
        directory /= name
        directory.mkdir(exist_ok=True)
        _ordinary(directory, directory=True)
    return directory


def _item(digest, name: str, fingerprint: bytes):
    digest.update(name.encode("utf-8") + b"\0" + fingerprint)


def _file(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def _paths(directory, *, tools=False, prefix=""):
    # The shared Windows node_modules junction is read-only. Never follow
    # nested directory links, including redirected target or source folders.
    with os.scandir(directory) as items:
        entries = sorted(items, key=lambda entry: entry.name)
    for entry in entries:
        name = entry.name
        key = prefix + name
        if name == ".git":
            continue
        if tools:
            if name in {".bin", ".vite", ".vite-temp", ".cache"}:
                continue
        elif name == "node_modules" or key in IGNORED:
            continue
        if entry.is_symlink() or (
            os.name == "nt"
            and entry.stat(follow_symlinks=False).st_file_attributes
            & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise ValueError("Unverified input path")
        if entry.is_dir(follow_symlinks=False):
            yield from _paths(entry.path, tools=tools, prefix=key + "/")
        elif name.lower().endswith(CODE if tools else SOURCE):
            if not entry.is_file(follow_symlinks=False):
                raise ValueError("Unexpected input file")
            yield key, entry.path


def _inventory(directory, digest, *, tools=False):
    # Limit pressure on shared development workstations even on a cold disk.
    paths = _paths(directory, tools=tools)
    with ThreadPoolExecutor(max_workers=2) as readers:
        while batch := list(islice(paths, 16)):
            digests = readers.map(_file, (path for _, path in batch))
            for (key, _), value in zip(batch, digests, strict=True):
                _item(digest, key, value)


def _snapshot(app, command, env):
    config = app / "eslint.config.js"
    _ordinary(config)
    contents = config.read_bytes()
    if hashlib.sha256(contents.replace(b"\r\n", b"\n")).hexdigest() != REVIEWED:
        raise ValueError("Unreviewed ESLint configuration")
    tools = hashlib.sha256(b"local-eslint-v1\0")
    # Include actual dependencies as well as both locks. A locally edited
    # rule with an unchanged package version must invalidate all old entries.
    receipt = runpy.run_path(str(Path(__file__).with_name("desktop_receipt.py")))
    modules, identity = receipt["local_dependencies"](app)
    node = Path(command[0]).resolve(strict=True)
    _item(tools, str(app), hashlib.sha256(contents).digest())
    _item(tools, str(node), _file(node))
    _ordinary(modules / ".package-lock.json")
    _item(tools, str(identity), _file(modules / ".package-lock.json"))
    for name in ("package.json", "package-lock.json"):
        _ordinary(app / name)
        _item(tools, name, _file(app / name))
    for name in sorted(env):
        if name.startswith(("NODE_", "ESLINT_", "TS_", "TSESTREE_", "BABEL_")):
            _item(tools, name, hashlib.sha256(env[name].encode("utf-8")).digest())
    _inventory(modules, tools, tools=True)
    sources = hashlib.sha256()
    _inventory(app, sources)
    return tools.digest(), sources.digest()


def _seed(path, key):
    try:
        _ordinary(path)
    except FileNotFoundError:
        return b""
    if path.stat().st_size > MAX_BYTES + 64:
        return b""
    data = path.read_bytes()
    if data[:32] == key and data[32:64] == hashlib.sha256(data[64:]).digest():
        return data[64:]
    return b""


def _publish(previous, working, key):
    _ordinary(working)
    if not 0 < working.stat().st_size <= MAX_BYTES:
        raise ValueError("Unusable cache size")
    digest = _file(working)
    with tempfile.NamedTemporaryFile(dir=previous.parent, delete=False) as output:
        staged = Path(output.name)
        try:
            output.write(key + digest)
            with working.open("rb") as source:
                shutil.copyfileobj(source, output)
        except BaseException:
            output.close()
            staged.unlink(missing_ok=True)
            raise
    try:
        os.replace(staged, previous)
    finally:
        staged.unlink(missing_ok=True)


def run(root, app, command, env, flags):
    """Run the real linter inside the existing validation slot with a private working copy."""

    def execute(extra=()):
        return subprocess.run(
            [*command, *extra], cwd=app, env=env, creationflags=flags, check=False
        ).returncode

    if (
        env.get("CI")
        or env.get("NODE_PATH")
        or env.get("ESLINT_USE_FLAT_CONFIG", "true") != "true"
    ):
        return execute()
    try:
        before = _snapshot(app, command, env)
        directory = _folder(root)
        previous = directory / "local.bin"
        data = _seed(previous, before[0])
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
            working = Path(output.name)
    except (ValueError, OSError):
        print("Local cache unavailable. Running ordinary lint.", file=sys.stderr)
        return execute()
    try:
        try:
            if data:
                working.write_bytes(data)
            else:
                working.unlink()
        except OSError:
            return execute()
        print(
            "Checking every lint path with "
            + ("a warm" if data else "a cold")
            + " content cache.",
            flush=True,
        )
        code = execute(
            ["--cache", "--cache-strategy", "content", "--cache-location", str(working)]
        )
        if code:
            return code
        try:
            if before != _snapshot(app, command, env):
                raise ValueError("Inputs changed")
        except (OSError, ValueError):
            print(
                "Could not verify unchanged lint inputs. Run the check again.",
                file=sys.stderr,
            )
            return 75
        try:
            _publish(previous, working, before[0])
        except (OSError, ValueError):
            print("Lint passed without saving reusable results.", file=sys.stderr)
        return 0
    finally:
        try:
            working.unlink(missing_ok=True)
        except OSError:
            print(
                f"Could not remove temporary lint file {working.name}.", file=sys.stderr
            )
