"""Stage local language data and seal the frozen worker after publisher signing.

This build helper never downloads code, runs the staged program or opens a key.
All paths come from the release job or the repository's checked asset list.
"""

from __future__ import annotations

import argparse
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import shutil
import stat

FORMAT = "companion-ct2-v1"
LIMIT = 2_097_152
MEMBER = re.compile(r"[a-zA-Z0-9_+.-]+")
RESERVED = re.compile(r"(?:CON|NUL|PRN|AUX|COM\d|LPT\d)(?:\..*)?", re.I)


def member(rel: str) -> str:
    parts = rel.split("/")
    if (
        not rel
        or len(rel) > 470
        or len(parts) > 16
        or any(
            not MEMBER.fullmatch(p) or p.endswith(".") or RESERVED.fullmatch(p)
            for p in parts
        )
    ):
        raise ValueError("Invalid model package member")
    return rel


def valid_object(path: Path, folder: bool):
    attrs = path.lstat()
    if (
        getattr(attrs, "st_file_attributes", 0) & 0x400
        or (folder and not stat.S_ISDIR(attrs.st_mode))
        or (not folder and (not stat.S_ISREG(attrs.st_mode) or attrs.st_nlink != 1))
    ):
        raise ValueError("Links, hardlinks or special files are not allowed")


def local(root: Path):
    if (
        not root.is_absolute()
        or ".." in root.parts
        or (os.name == "nt" and root.drive.lower() != os.environ["SystemDrive"].lower())
    ):
        raise ValueError("Use an absolute local staging directory on the system drive")
    for node in (*reversed(root.parents), root):
        valid_object(node, True)


def digest(path: Path) -> str:
    valid_object(path, False)
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def copy_assets(source: Path, root: Path, models: dict[str, str]):
    local(root)
    local(source)
    if (root / "manifest.json").exists():
        raise FileExistsError("Use an unsealed staging directory")
    for key, expected in models.items():
        file = source / member(key)
        local(file.parent)
        if digest(file) != expected:
            raise ValueError("Unexpected model file " + key)
    for key, expected in models.items():
        location = root
        for part in Path(key).parts[:-1]:
            location = location / part
            location.mkdir(exist_ok=True)
            valid_object(location, True)
        with (source / key).open("rb") as src, (root / key).open("xb") as dest:
            shutil.copyfileobj(src, dest)
        if digest(root / key) != expected:
            raise ValueError("Model changed while copying " + key)


def inventory(root: Path, models: dict[str, str]):
    local(root)
    files = {}
    seen = set()
    total = 0

    def visit(folder: Path):
        nonlocal total
        for path in folder.iterdir():
            key = member(path.relative_to(root).as_posix())
            folded = key.casefold()
            if folded in seen or len(seen) >= 8192:
                raise ValueError("Too many or ambiguous package members")
            seen.add(folded)
            if key == "manifest.json":
                valid_object(path, False)
                continue
            if stat.S_ISDIR(path.lstat().st_mode):
                valid_object(path, True)
                visit(path)
                continue
            if (
                key not in models
                and key not in ("translate.exe", "NOTICE.txt")
                and not key.startswith(("_internal/", "notices/"))
            ):
                raise ValueError("Unlisted package member " + key)
            if (
                folded.endswith(
                    (
                        ".exe",
                        ".ps1",
                        ".cmd",
                        ".bat",
                        ".com",
                        ".vbs",
                        ".lnk",
                        ".msi",
                        ".scr",
                    )
                )
                and key != "translate.exe"
            ):
                raise ValueError("Additional executable in package")
            valid_object(path, False)
            total += path.stat().st_size
            if total > 1_400_000_000:
                raise ValueError("Oversized package")
            files[key] = digest(path)

    visit(root)
    if (
        not {"translate.exe", "NOTICE.txt"}.issubset(files)
        or not any(key.startswith("_internal/") for key in files)
        or any(files.get(k) != v for k, v in models.items())
    ):
        raise ValueError("Missing runtime or changed model data")
    return {"format": FORMAT, "files": dict(sorted(files.items()))}


def manifest(root: Path, models: dict[str, str]):
    data = (json.dumps(inventory(root, models), separators=(",", ":")) + "\n").encode(
        "utf-8"
    )
    if len(data) > LIMIT:
        raise ValueError("Manifest too large")
    return data


def seal(root: Path, models: dict[str, str]):
    data = manifest(root, models)
    with (root / "manifest.json").open("xb") as output:
        output.write(data)
    return sha256(data).hexdigest()


def check(root: Path, pin: str, models: dict[str, str]):
    local(root)
    path = root / "manifest.json"
    if digest(path) != pin or path.stat().st_size > LIMIT:
        raise ValueError("Unexpected manifest")
    data = manifest(root, models)
    if sha256(data).hexdigest() != pin:
        raise ValueError("Package changed after signing")
    return json.loads(data)


def resources(root: Path, pin: str, models: dict[str, str], target: Path):
    """Keep the signed executable out of the bundler's second signing pass."""
    local(target.parent)
    member(target.name)
    if target == root or root in target.parents:
        raise ValueError("Use a separate release directory")
    receipt = check(root, pin, models)
    members = {**receipt["files"], "manifest.json": pin}
    target.mkdir()
    valid_object(target, True)
    mapping = {}
    for index, (name, expected) in enumerate(sorted(members.items())):
        resource = f"{index:04}.resource"
        source = root / name
        local(source.parent)
        valid_object(source, False)
        with source.open("rb") as src, (target / resource).open("xb") as dest:
            shutil.copyfileobj(src, dest)
        if digest(target / resource) != expected:
            raise ValueError("Pack changed during staging")
        mapping[resource] = name
    return mapping


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("folder", type=Path)
    action = ap.add_mutually_exclusive_group(required=True)
    action.add_argument("--copy", type=Path, metavar="MODEL_DIRECTORY")
    action.add_argument("--seal", action="store_true")
    action.add_argument("--check", metavar="MANIFEST_SHA256")
    ap.add_argument("--resources", type=Path, metavar="FRESH_DIRECTORY")
    args = ap.parse_args()
    if args.resources and not args.check:
        ap.error("--resources requires --check")
    folder = args.folder.absolute()
    models = json.loads(
        Path(__file__).with_name("assets.json").read_text(encoding="utf-8")
    )
    if args.copy:
        copy_assets(args.copy.absolute(), folder, models)
    elif args.seal:
        print(seal(folder, models))
    else:
        if args.resources:
            print(
                json.dumps(
                    resources(folder, args.check, models, args.resources.absolute())
                )
            )
            return
        check(folder, args.check, models)
        print("Offline worker and models match the complete release manifest.")


if __name__ == "__main__":
    main()
