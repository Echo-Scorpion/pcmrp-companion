"""Package already-built proof binaries; never install or contact a machine."""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import re
import shutil
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def digest(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest().upper()


def ordinary(path: Path):
    for parent in (path, *path.parents):
        if parent.is_symlink() or parent.is_junction():
            raise ValueError("package inputs cannot contain links or junctions")


def build(worker: Path, output: Path):
    if output.exists() or output.with_suffix(".zip").exists():
        raise ValueError("choose a new package output path")
    service = HERE / "service/bin/Release/net481"
    handler = HERE / "iis/bin/Release/net481"
    for entry in (
        worker / "BridgePythonWorker.exe",
        service / "Pcmrp.BridgeService.exe",
        handler / "Pcmrp.BridgeProof.dll",
    ):
        ordinary(entry)
        if not entry.is_file():
            raise ValueError("required built entry point is missing")
    members = [(p, "worker/" + p.relative_to(worker).as_posix()) for p in worker.rglob("*") if p.is_file()]
    members += [(p, "service/" + p.name) for p in service.iterdir() if p.suffix in (".exe", ".config")]
    members += [(p, "site/bin/" + p.name) for p in handler.glob("*.dll")]
    output.mkdir(parents=True)
    ordinary(output)
    files = []
    for source, relative in sorted(members, key=lambda member: member[1]):
        ordinary(source)
        target = output / "payload" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        files.append({"path": relative, "bytes": target.stat().st_size, "sha256": digest(target)})
    sources = []
    for source in sorted(HERE.rglob("*")):
        relative = source.relative_to(HERE)
        if (
            source.is_file()
            and not set(relative.parts) & {"bin", "obj", "__pycache__"}
            and source.suffix in (".py", ".cs", ".csproj", ".ps1", ".json", ".lock", ".in")
        ):
            sources.append({"path": relative.as_posix(), "sha256": digest(source)})
    manifest = output / "payload-manifest.json"
    for relative in (
        "python/book_builder/bridge_assertions.py",
        "python/book_builder/bridge_runtime.py",
        "scripts/probes/policy-service/bridge/PilotRequest.cs",
        "scripts/probes/policy-service/bridge/PilotHandler.cs",
    ):
        shared_source = HERE.parents[2] / relative
        ordinary(shared_source)
        sources.append({"path": relative, "sha256": digest(shared_source)})
    manifest.write_text(
        json.dumps({"schema": "bridge-package-1", "synthetic": True, "files": files, "sources": sources}, indent=2)
        + "\n",
        encoding="utf-8",
    )
    shutil.copyfile(HERE / "Set-UpBridge.ps1", output / "Set-UpBridge.ps1")
    archive = output.with_suffix(".zip")
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as bundle:
        for path in sorted(output.rglob("*")):
            if path.is_file():
                bundle.write(path, path.relative_to(output).as_posix())
    return {
        "manifestSha256": digest(manifest),
        "installerSha256": digest(output / "Set-UpBridge.ps1"),
        "archiveSha256": digest(archive),
        "archiveBytes": archive.stat().st_size,
        "payloadFiles": len(files),
        "sourceFiles": len(sources),
        "synthetic": True,
    }


def launcher(output: Path, receipt: dict, host: dict):
    for name in ("address", "client"):
        if str(ipaddress.IPv4Address(host[name])) != host[name] or not ipaddress.IPv4Address(host[name]).is_private:
            raise ValueError("enrollment requires canonical private IPv4 addresses")
    if not re.fullmatch(r"S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}", host["allowedSid"]):
        raise ValueError("enrollment requires a personal Windows SID")
    archive_name = output.with_suffix(".zip").name
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", archive_name):
        raise ValueError("choose a simple package filename")
    values = {**receipt, **host, "archiveName": archive_name}
    script = (
        "#requires -Version 5.1\n[CmdletBinding()]\n"
        "param([ValidateSet('Install','Start','Disable','Status')][string]$Mode='Status')\n"
        "$ErrorActionPreference='Stop'\nSet-StrictMode -Version Latest\n"
        + (HERE / "PackageLauncher.ps1").read_text(encoding="utf-8-sig")
        + "\n$enrollment=@'\n"
        + json.dumps(values, indent=2)
        + "\n'@ | ConvertFrom-Json\n"
        + "Invoke-ProofPackage -Mode $Mode -Values $enrollment\n"
    )
    path = output.parent / "SetUpPythonBridgeProof.ps1"
    with path.open("x", encoding="utf-8-sig") as destination:
        destination.write(script)
    receipt["launcherSha256"] = digest(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--host", type=Path, help="optional local-only host metadata for the pinned launcher")
    args = parser.parse_args()
    receipt = build(args.worker.resolve(strict=True), args.output.absolute())
    if args.host:
        launcher(args.output.absolute(), receipt, json.loads(args.host.read_text(encoding="utf-8-sig")))
    print(json.dumps(receipt, indent=2))
