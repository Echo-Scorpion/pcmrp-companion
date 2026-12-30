"""Build only the private sign-in receiver, from the client sources and cached dependencies."""

import json
import shutil
import subprocess
import tomllib
from pathlib import Path
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CLIENT = ROOT / "crates" / "pilot-client"
OUTPUT = ROOT / "tmp" / "identity-chromium"


def build():
    # Keep the production manifest, lock and application binaries untouched.
    with (CLIENT / "Cargo.toml").open("rb") as source:
        versions = tomllib.load(source)["target"]["cfg(windows)"]["dependencies"]
    with TemporaryDirectory() as scratch:
        manifest = Path(scratch) / "Cargo.toml"
        shutil.copyfile(CLIENT / "Cargo.lock", manifest.with_name("Cargo.lock"))
        manifest.write_text(
            "[workspace]\n[package]\nname='identity-callback'\nversion='0.0.0'\nedition='2021'\npublish=false\n"
            "[[bin]]\nname='identity-callback'\n"
            f"path={json.dumps((HERE / 'callback.rs').as_posix(), ensure_ascii=False)}\n"
            f"[dependencies]\nhttparse='{versions['httparse']}'\nurl='{versions['url']}'\n",
            encoding="utf-8",
        )
        subprocess.run(
            [
                "cargo",
                "build",
                "--offline",
                "--manifest-path",
                manifest,
                "--target-dir",
                OUTPUT,
            ],
            check=True,
            cwd=ROOT,
        )


if __name__ == "__main__":
    build()
