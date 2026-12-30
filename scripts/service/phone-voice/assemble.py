"""Build the optional staff-site English dictation folder from reviewed local files.

This offline operation never reads user recordings or contacts a package server.
Only the pinned upstream release and accompanying license texts are accepted.
"""

import argparse
import gzip
import json
import tarfile
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCES = json.loads((HERE / "sources.json").read_text("utf-8"))
BASE = "sherpa-onnx-wasm-main-vad-asr"
ASSETS = {
    BASE + ".js": (
        87131,
        "13d937870158994d10b3ea12db52c946433ce5680f467f1e31c3d1cfe8eff514",
    ),
    "sherpa-onnx-asr.js": (
        56075,
        "b95d619a9f857e412c964c1c3184d341f926a6d2afa1879f0bd627dcbd6f62bc",
    ),
    BASE + ".wasm": (
        15051560,
        "bcdb4f39353785f1848cd8cf4a5cd6ada6cb017ed6a142b442f34d16fe0b32ad",
    ),
    BASE + ".data": (
        104271045,
        "ce010517b662fd226ed3842e1efc899fdd20e930926f38e926883cc1fc52f16b",
    ),
}
OUTPUT = {BASE + ".wasm": "engine.bin", BASE + ".data": "english.bin"}


def checked(path, manifest):
    if (
        not path.is_file()
        or path.is_symlink()
        or path.stat().st_size > manifest.get("size", 2 * 1024 * 1024)
    ):
        raise ValueError("Missing or invalid source: " + path.name)
    with path.open("rb") as source:
        digest = sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != manifest["sha256"]:
        raise ValueError("Unapproved source: " + path.name)
    return path


def notices(folder):
    parts = [
        b"Companion optional English dictation worker\n",
        b"The unmodified ASR interface and packaged runtime are combined into one worker.\n"
        b"The runtime is enclosed in loadVendorRuntime to accept verified passive inputs in memory.\n"
        b"English Whisper and Silero data are losslessly compressed for transport.\n",
        SOURCES["archive"]["url"].encode(),
    ]
    for name, spec in SOURCES["licenses"].items():
        parts.extend([spec["url"].encode(), checked(folder / name, spec).read_bytes()])
    return b"\n\n".join(parts)


def save_data(source, target, size, expected):
    digest = sha256()
    total = 0
    with (
        target.open("xb") as output,
        gzip.GzipFile(
            filename="", mode="wb", fileobj=output, mtime=0, compresslevel=7
        ) as zipped,
    ):
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
            total += len(block)
            if total > size:
                raise ValueError("Unexpected model length")
            zipped.write(block)
    if total != size or digest.hexdigest() != expected:
        raise ValueError("Unexpected model data")


def assemble_worker(library, runtime):
    if (
        sha256(library).hexdigest() != ASSETS["sherpa-onnx-asr.js"][1]
        or sha256(runtime).hexdigest() != ASSETS[BASE + ".js"][1]
    ):
        raise ValueError("Unexpected runtime")
    return b"\n".join(
        [
            b"// See NOTICES.txt. Vendor runtime enclosed for explicit offline initialization.",
            library,
            b"function loadVendorRuntime(Module) {",
            runtime,
            b"}",
            (HERE / "recognizer.js").read_bytes(),
        ]
    )


def build(folder, target):
    manifest = SOURCES["archive"]
    archive = checked(folder / manifest["name"], manifest)
    license_text = notices(folder)
    # The operator stages to an empty, new folder outside of any active web root.
    target.mkdir(exist_ok=False)
    included = set()
    scripts = {}
    with tarfile.open(archive, mode="r|bz2", bufsize=1024 * 1024) as tar:
        for item in tar:
            name = item.name.rsplit("/", 1)[-1]
            if name not in ASSETS:
                continue
            size, expected = ASSETS[name]
            if name in included or not item.isfile() or item.size != size:
                raise ValueError("Unexpected archive member")
            included.add(name)
            # Never extract a path from the distribution archive.
            with tar.extractfile(item) as source:
                if name in OUTPUT:
                    save_data(source, target / OUTPUT[name], size, expected)
                else:
                    scripts[name] = source.read()
    if included != set(ASSETS):
        raise ValueError("Incomplete voice pack")
    worker = assemble_worker(scripts["sherpa-onnx-asr.js"], scripts[BASE + ".js"])
    for name, data in (
        ("NOTICES.txt", license_text),
        ("web.config", (HERE / "web.config").read_bytes()),
        ("recognizer.js", worker),
    ):
        with (target / name).open("xb") as out:
            out.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "sources", type=Path, help="Directory with the files named in sources.json"
    )
    parser.add_argument(
        "target",
        type=Path,
        help="New local staging directory for the optional voice folder",
    )
    args = parser.parse_args()
    build(args.sources, args.target)
