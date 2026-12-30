"""Local detached Vite build evidence. The serial runner owns the validation lock."""

import hashlib
import json
import os
import re
import stat
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, suppress
from dataclasses import dataclass
from functools import wraps
from html.parser import HTMLParser
from itertools import islice
from pathlib import Path
from time import perf_counter


# Tailwind scans beyond the import graph, including tests and the other web entries.
# Skip only top-level generated areas. Inspect npm separately, never the entire install.
_EXCLUDE = set(
    ".git .vite build coverage dist dist-ssr node_modules playwright-report src-tauri "
    "test-results tmp batch-eslint.json eslint-errors.txt eslint-out.txt".split()
)
_REQUIRED = set(
    "index.html package.json package-lock.json vite.config.ts src/main.tsx src/index.css "
    "src/localization/catalog.ts scripts/compact-catalog.mjs scripts/interface-catalog.mjs "
    "scripts/capture-vocabulary.mjs tsconfig.json tsconfig.app.json "
    "tsconfig.catalog.json tsconfig.runtime.json tsconfig.tests.json tsconfig.node.json".split()
)
_PDF = ("cmaps", "standard_fonts", "wasm", "iccs")
_PLUGINS = (
    "vite",
    "@vitejs/plugin-react",
    "@tailwindcss/vite",
    "babel-plugin-react-compiler",
)
_FAILURE = "Desktop preview missing or stale. Run serial_check.py build --compact."
_ERRORS = (OSError, ValueError, LookupError, TypeError, AttributeError, RecursionError)


def _guard(function):
    @wraps(function)
    def checked(*args, **kwargs):
        try:
            return function(*args, **kwargs)
        except _ERRORS:
            # Paths, dotenv contents and dependency metadata stay out of diagnostics.
            raise ValueError(_FAILURE) from None

    return checked


def _require(condition):
    if not condition:
        raise ValueError(_FAILURE)


def _directory(info):
    if os.name == "nt":
        _require(not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    _require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
    return stat.S_ISDIR(info.st_mode)


def _local(path):
    # Check the volume and each component before resolving any linked target.
    _require(path.is_absolute() and ".." not in path.parts and path.anchor != "//")
    if os.name == "nt":
        import ctypes

        _require(len(path.drive) == 2)
        _require(ctypes.windll.kernel32.GetDriveTypeW(path.anchor) == 3)  # Fixed disk.
    for parent in reversed(path.parents):
        _require(_directory(parent.lstat()))
    info = path.lstat()
    _require(_directory(info))
    return str(path.resolve(strict=True)), info.st_dev, info.st_ino


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def _content(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(131072), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _files(directory, skip=()):
    _require(_directory(directory.lstat()))
    with os.scandir(directory) as entries:
        for entry in entries:
            if entry.name in skip:
                continue
            path = Path(entry.path)
            if _directory(entry.stat(follow_symlinks=False)):
                yield from _files(path)
            else:
                yield path


def _inventory(directory, skip=(), *, output=False):
    def selected():
        for file in _files(directory, skip):
            name = file.relative_to(directory).as_posix()
            # The separate guide recorder writes only these two media types here.
            # Still reject redirections and account for every other new output.
            if output and re.fullmatch(
                r"companion-guides/[a-z0-9-]+\.(?:jpg|webm)", name
            ):
                continue
            yield name, file

    def read(item):
        name, file = item
        return name, _content(file)

    batch_size = 16
    with closing(selected()) as paths:
        batch = list(islice(paths, batch_size))
        if len(batch) < batch_size:
            return dict(map(read, batch))

        files = {}
        with ThreadPoolExecutor(max_workers=2) as readers:
            while batch:
                # Consume in traversal order before selecting any more files.
                files.update(readers.map(read, batch))
                batch = list(islice(paths, batch_size))
        return files


def _optional_tree(files, directory, prefix, skip=()):
    # Check the directory itself rather than following a link to see if it exists.
    try:
        directory.lstat()
    except FileNotFoundError:
        return
    for name, digest in _inventory(directory, skip).items():
        files[prefix + name] = digest


def _related_sources(app, files):
    # Tailwind also scans source text that is outside JavaScript's import graph.
    _optional_tree(
        files,
        app / "src-tauri",
        "src-tauri/",
        {"target", "release-build", "gen", "resources", "node_modules"},
    )
    _optional_tree(
        files,
        app.parent / "companion-capture",
        "../companion-capture/",
        {"node_modules", "dist", "tmp"},
    )
    # Node can resolve the scanner from a parent in a shared checkout.
    overlay = app.parent / "node_modules"
    try:
        info = overlay.lstat()
    except FileNotFoundError:
        return
    _require(_directory(info))
    _optional_tree(files, overlay / "jsqr", "../node_modules/jsqr/")


class _EntryFiles(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = set()
        self.styles = set()

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == "script" and fields.get("src"):
            self.scripts.add(fields["src"].removeprefix("/"))
        if tag == "link" and fields.get("rel") in {"stylesheet", "modulepreload"}:
            self.styles.add(fields["href"].removeprefix("/"))


def local_dependencies(app):
    """Verify the fixed-disk modules directory before any tool walks its contents."""
    modules = app / "node_modules"
    # The shared Windows tool junction is the sole permitted link.
    if (
        os.name == "nt"
        and getattr(modules.lstat(), "st_reparse_tag", 0)
        == stat.IO_REPARSE_TAG_MOUNT_POINT
    ):
        modules = Path(os.readlink(modules).removeprefix("\\\\?\\"))
        _require(modules.name == "node_modules")
    return modules, _local(modules)


def _dependencies(app, files, copies):
    modules, identity = local_dependencies(app)
    pdf = modules / "pdfjs-dist"
    _require(_directory(pdf.lstat()))
    for name in (".package-lock.json", "pdfjs-dist/package.json"):
        path = modules / name
        _require(not _directory(path.lstat()))
        files["node_modules/" + name] = _content(path)

    # The installed lock omits platform-specific and uninstalled packages.
    # Compare the installed subset. Vite still resolves all actual imports.
    def read(path):
        return json.loads(path.read_bytes())

    declared = read(app / "package.json")
    locked = read(app / "package-lock.json")["packages"]
    installed = read(modules / ".package-lock.json")["packages"]
    for name, entry in installed.items():
        pin = locked[name]
        _require(not entry.get("link") and entry["version"] == pin["version"])
        _require(entry.get("integrity") == pin.get("integrity"))
    packages = declared["dependencies"] | declared.get("devDependencies", {})
    for name in _PLUGINS:
        if name in packages:
            _require("node_modules/" + name in installed)
    version = installed["node_modules/pdfjs-dist"]["version"]
    _require(version == packages["pdfjs-dist"] == read(pdf / "package.json")["version"])

    # vite.config.ts copies these files outside Vite's ordinary module graph.
    for resource in _PDF:
        assets = _inventory(pdf / resource)
        _require(assets and all("/" not in name for name in assets))
        for name, digest in assets.items():
            copies[f"drawing-assets/{resource}/{name}"] = digest
    return identity


# Only the detached wrapper verifies that case files are outside the desktop
# module graph, watched assets and Tailwind scan. Keep every filename, link
# check and read, including files used by the browser and recording scripts.
_GUARDED_BUILD = (
    "node_modules/vite/bin/vite.js",
    "build",
    "--config",
    "../../scripts/quality/desktop.config.mjs",
    "--configLoader",
    "runner",
    "--outDir",
    "../../tmp/skills-web",
)
_BROWSER_CASE = re.compile(
    r"tests/e2e/[-a-zA-Z0-9_]+(?:Cases|\.spec)\.ts"
    r"|src/(?:[-a-zA-Z0-9_]+/)*[-a-zA-Z0-9_.]+(?:\.test\.tsx?|\.browser\.mjs)"
)


def _profile(argv, env):
    command = tuple(map(os.fspath, argv))
    _require(command[1:3] == ("node_modules/vite/bin/vite.js", "build"))
    _require(command.count("--outDir") == 1)
    index = command.index("--outDir")
    _require(command[index + 1 : index + 2] == ("../../tmp/skills-web",))
    _require(not any(arg.startswith("--outDir=") for arg in command))
    compiler_settings = {
        "NODE_ENV",
        "NODE_OPTIONS",
        "NODE_PATH",
        "UV_THREADPOOL_SIZE",
        "GOMAXPROCS",
        "GOMEMLIMIT",
        "GOGC",
    }
    relevant = {
        key: value
        for key, value in env.items()
        if key.startswith(("VITE_", "BROWSERSLIST", "TAURI_ENV_"))
        or key in compiler_settings
    }
    return _digest((command, relevant)), command[0], command[1:] == _GUARDED_BUILD


def _runtime(binary):
    node = Path(binary)
    if not node.is_absolute():
        return binary
    parent = node.parent
    # nvm-windows selects the current version with a directory symlink.
    # Inspect that single hop before opening anything through it.
    if parent.name.lower() == "nodejs" and node.name.lower() == "node.exe":
        _local(parent.parent)
        if parent.is_symlink():
            target = os.readlink(parent)
            if os.name == "nt":
                target = target.removeprefix("\\\\?\\")
            parent = Path(target)
    identity = _local(parent)
    resolved = parent / node.name
    _require(not _directory(resolved.lstat()))
    return identity, _content(resolved)


def _inputs(root, profile):
    app = root / "apps/aerial-book-builder"
    _require(_directory(app.parent.lstat()))
    files = _inventory(app, _EXCLUDE)
    _require(_REQUIRED <= files.keys())
    _related_sources(app, files)
    # The detached server loads a standalone config outside the desktop tree.
    preview = root / "scripts/quality/preview.config.mjs"
    _local(preview.parent)
    _require(not _directory(preview.lstat()))
    files["/preview"] = _content(preview)
    if profile[2]:
        guard = preview.with_name("desktop.config.mjs")
        _require(not _directory(guard.lstat()))
        files["/guard"] = _content(guard)
        for name in files:
            if _BROWSER_CASE.fullmatch(name):
                files[name] = "separate-browser-input"
    files["/compiler"] = _digest(_runtime(profile[1]))
    copies = {
        name.removeprefix("public/"): digest
        for name, digest in files.items()
        if name.startswith("public/")
    }
    tools = _dependencies(app, files, copies)
    return _digest((str(root), tools, profile, files, copies)), copies


def _receipt(root, start=False):
    _local(root)
    tmp = root / "tmp"
    if start:
        with suppress(FileExistsError):
            tmp.mkdir()
    _require(_directory(tmp.lstat()))
    return tmp / "skills-web.receipt.json"


def _record(inputs, outputs):
    return json.dumps({"version": 1, "inputs": inputs, "outputs": outputs}).encode()


def _saved_inputs(saved):
    # Reject outdated inputs before opening output assets. A match still
    # requires the entire output scan and the final comparison in verify().
    value = json.loads(saved)
    _require(isinstance(value, dict))
    for key in ("inputs", "outputs"):
        digest = value[key]
        _require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest))
    _require(saved == _record(value["inputs"], value["outputs"]))
    return value["inputs"]


def _evidence(root, profile, expected=None):
    start = perf_counter()
    inputs, copies = _inputs(root, profile)
    middle = perf_counter()
    _require(expected is None or inputs == expected)
    output = root / "tmp/skills-web"
    outputs = _inventory(output, output=True)
    empty = hashlib.sha256().hexdigest()
    _require(outputs["index.html"] != empty and copies.items() <= outputs.items())
    entries = _EntryFiles()
    entries.feed((output / "index.html").read_text(encoding="utf-8"))
    entries.close()
    _require(entries.scripts)
    for name in entries.scripts | entries.styles:
        _require(name.startswith("assets/") and outputs[name] != empty)
    data = _record(inputs, _digest(outputs))
    return data, middle - start, perf_counter() - middle


@dataclass(frozen=True, repr=False)
class _Attempt:
    root: Path
    profile: tuple[str, str, bool]
    inputs: str
    previous: Path | None = None


def _archive(output):
    # The desktop runner already holds the workstation lock. A new sibling
    # on the same volume keeps prior assets and guide recordings recoverable.
    _local(output)
    archive = Path(tempfile.mkdtemp(dir=output.parent, prefix="skills-web-previous-"))
    _local(archive)
    _require(archive.parent == output.parent)
    previous = archive / "previous"
    print(f"Keeping the old preview at tmp/{archive.name}/previous.", flush=True)
    output.rename(previous)
    return previous


def _restore(attempt):
    previous = attempt.previous
    if previous is None:
        return
    output = attempt.root / "tmp/skills-web"
    _require(previous.parent.parent == output.parent and previous.name == "previous")
    _local(previous)
    # Never discard or follow a partial tree. If redirected after launch,
    # fail closed and leave the previous folder at the printed recovery path.
    try:
        output.lstat()
    except FileNotFoundError:
        pass
    else:
        _local(output)
        for _ in _files(output):
            pass
        output.rename(previous.parent / "incomplete")
    previous.rename(output)


@_guard
def begin_build(root, argv, env, *, archive_previous=False):
    """Invalidate previous evidence before inspecting the next build's inputs."""
    root = Path(root)
    receipt = _receipt(root, start=True)
    with suppress(FileNotFoundError):
        _require(not _directory(receipt.lstat()))
        receipt.unlink()
    output = root / "tmp/skills-web"
    try:
        output.lstat()
    except FileNotFoundError:
        archive_previous = False
    else:
        # Vite may write into an existing output tree. Reject redirection first.
        for _ in _files(output):
            pass
    profile = _profile(argv, env)
    inputs, _ = _inputs(root, profile)
    previous = _archive(output) if archive_previous else None
    return _Attempt(root, profile, inputs, previous)


@_guard
def finish_build(attempt, returncode):
    """Only successful builds with stable inputs publish a new receipt."""
    published = False
    try:
        if returncode != 0:
            return
        receipt = _receipt(attempt.root)
        data, _, _ = _evidence(attempt.root, attempt.profile, attempt.inputs)
        staged = tempfile.NamedTemporaryFile(dir=receipt.parent, delete=False)
        try:
            with staged:
                staged.write(data)
            os.replace(staged.name, receipt)
            published = True
        finally:
            Path(staged.name).unlink(missing_ok=True)
    finally:
        if not published:
            _restore(attempt)


@_guard
def verify(root, argv, env):
    """Use the build command and its environment, never the Playwright invocation."""
    root = Path(root)
    receipt = _receipt(root)
    info = receipt.lstat()
    _require(not _directory(info) and info.st_size < 512)
    saved = receipt.read_bytes()
    data, inputs, outputs = _evidence(root, _profile(argv, env), _saved_inputs(saved))
    _require(saved == data)
    print(
        f"Desktop verified in {inputs + outputs:.2f}s "
        f"(inputs {inputs:.2f}s, outputs {outputs:.2f}s).",
        flush=True,
    )
