"""Pin an already-built native laptop proof; no network or Windows state changes."""

import argparse
import hashlib
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest().upper()


def quoted(path: Path) -> str:
    return "'" + str(path).replace("'", "''") + "'"


def build(output: Path, certificate: Path, enrollment: dict) -> dict:
    output.mkdir(parents=True, exist_ok=False)
    members = {
        "client": ROOT / "scripts/probes/windows-auth/Test-FromLaptop.ps1",
        "native": ROOT / "scripts/probes/winhttp/target/debug/pcmrp-winhttp-probe.exe",
        "certificate": certificate,
    }
    config = {
        "proof": "PythonBridge",
        "serverAddress": enrollment["serverAddress"],
        "expectedSid": enrollment["expectedSid"],
        "vmAccount": enrollment["vmAccount"],
    }
    for name, source in members.items():
        target = output / ("server.cer" if name == "certificate" else source.name)
        shutil.copyfile(source, target)
        config[name] = {"file": target.name, "sha256": digest(target)}
    runner = output / "Run-BridgeClient.ps1"
    shutil.copyfile(Path(__file__).with_name(runner.name), runner)
    manifest = output / "client-manifest.json"
    manifest.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    wrapper = output / "Start-BridgeCheck.ps1"
    wrapper.write_text(
        "param([ValidateSet('CheckOnly','Launch','Worker')][string]$Mode='Launch')\n"
        "$ErrorActionPreference='Stop'\n"
        f"$runner={quoted(runner)}\n"
        f"if ((Get-FileHash -LiteralPath $runner -Algorithm SHA256).Hash -ne '{digest(runner)}') {{ throw 'Reviewed bridge runner changed.' }}\n"
        f"& $runner -Mode $Mode -ManifestPath {quoted(manifest)} -ExpectedManifestSha256 '{digest(manifest)}'\n",
        encoding="utf-8-sig",
    )
    return {
        "manifestSha256": digest(manifest),
        "runnerSha256": digest(runner),
        "launcherSha256": digest(wrapper),
        "files": config,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--certificate", type=Path, required=True)
    parser.add_argument("--enrollment", type=Path, required=True)
    args = parser.parse_args()
    print(
        json.dumps(
            build(args.output.resolve(), args.certificate, json.loads(args.enrollment.read_text(encoding="utf-8-sig"))),
            indent=2,
        )
    )
