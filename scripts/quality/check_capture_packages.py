"""Compare desktop-provided ZIPs with reviewed sources before a local browser exercise.

Run with a disposable directory produced by the desktop's ignored recorder test.
No browser, network, extension registration or installed app is touched here.
"""

import argparse
import json
import re
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "apps" / "companion-capture"
COMMON = (
    "record.html",
    "record.css",
    "record.mjs",
    "format.mjs",
    "limits.mjs",
    "session.mjs",
)


def expected_files(*, guided: bool) -> dict[str, bytes]:
    """Build an independent, closed set. A new extension permission also needs review."""
    files = {name: (SOURCE / name).read_bytes() for name in COMMON}
    base = json.loads((SOURCE / "manifest.json").read_bytes())
    expected = {"activeTab", "scripting", "tabCapture"} if guided else set()
    if guided:
        base.update(json.loads((SOURCE / "guided" / "variant.json").read_bytes()))
        files["launch.js"] = (SOURCE / "guided" / "launch.js").read_bytes()
        files["mode.mjs"] = b"export { createGuide } from './guided/mode.mjs';\n"
        for name in ("guided/mode.mjs", "guided/observe.mjs", "guided/actions.mjs"):
            files[name] = (SOURCE / name).read_bytes()
    else:
        for name in ("launch.js", "mode.mjs"):
            files[name] = (SOURCE / name).read_bytes()
    if set(base.get("permissions", ())) != expected or any(
        key in base
        for key in (
            "optional_permissions",
            "optional_host_permissions",
            "host_permissions",
            "content_scripts",
            "externally_connectable",
        )
    ):
        raise ValueError("Review recorder permissions before launching a local test.")
    files["manifest.json"] = json.dumps(base, ensure_ascii=False, indent=2).encode()
    return files


def verify(source: Path, *, guided: bool) -> dict[str, bytes]:
    expected = expected_files(guided=guided)
    if (
        source.is_symlink()
        or not source.is_file()
        or source.stat().st_size > 512 * 1024
    ):
        raise ValueError("Expected the small recorder ZIP.")
    with ZipFile(source) as archive:
        if sorted(archive.namelist()) != sorted(expected):
            raise ValueError("The ZIP has unexpected, missing or repeated files.")
        result = {}
        for name, original in expected.items():
            info = archive.getinfo(name)
            if info.compress_type != ZIP_STORED or info.file_size > 128 * 1024:
                raise ValueError("Unexpected entry size or compression.")
            actual = archive.read(info)
            valid = actual == original
            if name == "manifest.json":
                valid = json.loads(actual) == json.loads(original)
            if not valid:
                raise ValueError(f"Recorder file differs from the checkout, {name}")
            result[name] = actual
        return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sample")
    name = parser.parse_args().sample
    if not re.fullmatch(
        r"capture-proof-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", name
    ):
        raise ValueError("Use the sample name printed by the native test.")
    root = ROOT / "tmp" / name
    if not root.is_dir() or root.resolve() != root:
        raise ValueError("Use the original local directory from the native test.")
    bundles = {
        "standard": verify(root / "Companion Capture.zip", guided=False),
        "guided": verify(root / "Companion Capture Guided.zip", guided=True),
    }
    # Only the fixed, verified names above can be written. Never extract arbitrary paths.
    target = root / "review"
    target.mkdir()
    for folder, files in bundles.items():
        for member, data in files.items():
            path = target / folder / member
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as output:
                output.write(data)
        print(f"{folder} verified and staged {len(files)} recorder files")


if __name__ == "__main__":
    main()
