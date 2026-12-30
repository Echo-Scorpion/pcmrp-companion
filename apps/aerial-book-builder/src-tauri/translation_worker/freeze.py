"""Assemble an unsigned, CPU-only language worker for the signed release process.

Use the exact win64 environment. Never install packages, download weights, read
shop documents, sign binaries, or execute the staged program from this helper.
"""

from __future__ import annotations

import argparse
from importlib import metadata
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import sysconfig

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import pack  # noqa: E402

FORBIDDEN = re.compile(
    r"^(cudnn|cublas|nvcuda|cudart|onnxruntime_providers_(?:cuda|tensorrt))", re.I
)


def versions():
    return dict(
        re.findall(
            r"^([\w-]+)==([\w.]+) --hash=sha256:[0-9a-f]{64}",
            (HERE / "requirements-win64.txt").read_text(encoding="utf8"),
            re.M,
        )
    )


def confirm_versions(lookup=metadata.version):
    expected = versions()
    if (
        not {
            "ctranslate2",
            "sentencepiece",
            "numpy",
            "onnxruntime",
            "tokenizers",
            "pyinstaller",
        }
        <= expected.keys()
    ):
        raise ValueError("Incomplete worker requirements")
    for package, version in expected.items():
        if lookup(package) != version:
            raise ValueError("Unpinned worker package " + package)


def arguments(target: Path, lib: Path):
    cmd = [
        sys.executable,
        "-I",
        "-B",
        "-m",
        "PyInstaller",
        "--console",
        "--onedir",
        "--noupx",
        "--name",
        "translate",
        "--distpath",
        str(target / "dist"),
        "--specpath",
        str(target),
        "--workpath",
        str(target / "work"),
        "--paths",
        str(HERE),
    ]
    for name in (
        "requests",
        "huggingface_hub",
        "fsspec",
        "torch",
        "transformers",
        "tqdm",
        "scipy",
        "pandas",
        "sklearn",
        "tokenizers.implementations.download",
        "pip",
        "setuptools",
        "tkinter",
    ):
        cmd.extend(["--exclude-module", name])
    for name in ("ctranslate2.dll", "libiomp5md.dll"):
        cmd.extend(["--add-binary", str(lib / "ctranslate2" / name) + ":ctranslate2"])
    cmd.extend(
        ["--add-binary", str(lib / "sentencepiece.libs") + ":sentencepiece.libs"]
    )
    cmd.extend(["--collect-binaries", "onnxruntime"])
    cmd.append(str(HERE / "worker.py"))
    return cmd


def require_cpu(root):
    for file in (root / "_internal").rglob("*"):
        if FORBIDDEN.match(file.name):
            raise ValueError("Unexpected GPU library " + file.name)


def notices(folder: Path):
    pack.local(folder)
    texts = {}
    pins = json.loads((HERE / "notices.json").read_text(encoding="utf8"))
    for name, source in pins.items():
        path = folder / pack.member(name)
        if pack.digest(path) != source["sha256"]:
            raise ValueError("Unexpected upstream notice " + name)
        texts[name] = path.read_bytes()
    return texts


def add_notices(folder, root):
    content = notices(folder)
    content["python.txt"] = (Path(sys.base_prefix) / "LICENSE.txt").read_bytes()
    for package in (
        "numpy",
        "onnxruntime",
        "packaging",
        "tokenizers",
        "pyyaml",
        "protobuf",
        "flatbuffers",
        "typing-extensions",
    ):
        dist = metadata.distribution(package)
        matches = [
            p
            for p in dist.files or []
            if "license" in p.name.lower() or "notice" in p.name.lower()
        ]
        if not matches:
            raise ValueError("Missing license for " + package)
        for index, entry in enumerate(sorted(matches, key=str), 1):
            content[f"{package}-{index:02}.txt"] = entry.read_binary()
    target = root / "notices"
    target.mkdir()
    for key, body in content.items():
        with (target / pack.member(key)).open("xb") as stream:
            stream.write(body)
    with (root / "NOTICE.txt").open("xb") as out:
        out.write((HERE / "NOTICE.txt").read_bytes())


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--output", required=True, type=Path)
    ap.add_argument("--models", required=True, type=Path)
    ap.add_argument("--writer", required=True, type=Path)
    ap.add_argument("--notices", required=True, type=Path)
    args = ap.parse_args()
    if (
        sysconfig.get_platform() != "win-amd64"
        or sys.version_info[:2] != (3, 13)
        or sys.prefix == sys.base_prefix
        or not sys.flags.isolated
    ):
        raise ValueError(
            "Use an isolated CPython 3.13 Windows x64 virtual environment with -I"
        )
    confirm_versions()
    target = args.output.absolute()
    pack.local(target.parent)
    notices(args.notices.absolute())
    pack.local(args.models.absolute())
    pack.local(args.writer.absolute())
    target.mkdir()
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.upper().startswith(("PYTHON", "PIP_"))
    }
    env.update(
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        OPENBLAS_NUM_THREADS="1",
        OMP_NUM_THREADS="1",
        TOKENIZERS_PARALLELISM="false",
    )
    cmd = arguments(target, Path(sysconfig.get_path("purelib")))
    subprocess.run(
        cmd,
        cwd=target,
        env=env,
        check=True,
        timeout=900,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    root = target / "dist" / "translate"
    pack.local(root)
    require_cpu(root)
    add_notices(args.notices.absolute(), root)
    models = json.loads((HERE / "assets.json").read_text(encoding="utf8"))
    standard = {k: v for k, v in models.items() if not k.startswith("writer/")}
    writer = {
        k.removeprefix("writer/"): v
        for k, v in models.items()
        if k.startswith("writer/")
    }
    pack.copy_assets(args.models.absolute(), root, standard)
    (root / "writer").mkdir()
    pack.copy_assets(args.writer.absolute(), root / "writer", writer)
    manifest = pack.inventory(root, models)
    print(
        "Checked",
        len(manifest["files"]),
        "files. Sign translate.exe first and seal with pack.py.",
    )


if __name__ == "__main__":
    main()
