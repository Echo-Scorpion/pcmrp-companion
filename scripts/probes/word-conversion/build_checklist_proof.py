"""Build a fresh standalone proof bundle under this worktree's ignored tmp only."""

import argparse
import json
import os
import stat
import subprocess
import sys
from pathlib import Path

from checklist_probe import SOURCE_NAMES
from libreoffice_live import digest


def input_hashes(source, workspace):
    return {
        **{name: digest(source / name) for name in SOURCE_NAMES},
        "checklist_manager.py": digest(workspace / "python/book_builder/checklist_manager.py"),
        "build_checklist_proof.py": digest(source / "build_checklist_proof.py"),
    }


def verify_inputs(source, workspace, before):
    if input_hashes(source, workspace) != before:
        raise RuntimeError("Build inputs changed during packaging; discard this bundle and retain diagnostics")


def build(folder):
    source = Path(__file__).resolve().parent
    workspace = source.parents[2]
    output = folder.absolute()
    for ancestor in (output, *output.parents):
        if ancestor.exists() and ancestor.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Build output may not use reparse points")
    output = output.resolve()
    if not output.is_relative_to(workspace / "tmp") or output == workspace / "tmp" or output.exists():
        raise ValueError("Choose a new build directory within this worktree's tmp")
    output.mkdir(parents=True)
    before = input_hashes(source, workspace)
    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onedir",
        "--noupx",
        "--name",
        "ChecklistContentProof",
        "--paths",
        str(workspace / "python"),
        "--distpath",
        str(output / "dist"),
        "--workpath",
        str(output / "build"),
        "--specpath",
        str(output),
    ]
    for name in SOURCE_NAMES:
        command += ["--add-data", str(source / name) + os.pathsep + "proof-sources"]
    command += [
        "--add-data",
        str(workspace / "python/book_builder/checklist_manager.py") + os.pathsep + "proof-sources",
    ]
    for name in ("libreoffice_content_model.py", "libreoffice_content_contract.py", "libreoffice_witness_model.py"):
        # Vendor Python must not search the application bundle's 3.13 .pyd files.
        command += ["--add-data", str(source / name) + os.pathsep + "vendor-helper"]
    command.append(str(source / "checklist_probe.py"))
    with (output / "build.log").open("xb") as log:
        completed = subprocess.run(
            command,
            stdout=log,
            stderr=subprocess.STDOUT,
            cwd=workspace,
            timeout=600,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
    if completed.returncode:
        raise RuntimeError("Proof build failed; retained build.log has diagnostics")
    verify_inputs(source, workspace, before)
    executable = output / "dist/ChecklistContentProof/ChecklistContentProof.exe"
    receipt = {
        "executable": str(executable),
        "sha256": digest(executable),
        "python": sys.version,
        "source": before,
        "inputsUnchangedDuringBuild": True,
    }
    (output / "build-result.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
    print(json.dumps({"executable": str(executable), "sha256": receipt["sha256"]}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    build(parser.parse_args().folder)
