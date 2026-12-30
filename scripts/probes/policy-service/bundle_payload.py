"""Assemble reviewed local service inputs; no install, launch or network access."""

import argparse
import hashlib
import json
import shutil
from pathlib import Path

from book_builder.pilot.enrollment_files import ordinary, read_text, unique_object

HERE = Path(__file__).resolve().parent
POSTGRES = json.loads((HERE / "postgresql.json").read_text())
PYTHON = json.loads((HERE / "python-runtime.json").read_text())
FROZEN = {
    "worker": "PilotServiceWorker.exe",
    "report-worker": "PilotReportWorker.exe",
    "enrollment": "PilotBackendEnrollment.exe",
}
FRAMEWORK = {
    "service": (
        "scripts/probes/policy-service/service/bin/Release/net481",
        "Pcmrp.PilotService.exe",
    ),
    "database-service": (
        "scripts/probes/policy-service/database/bin/Release/net481",
        "Pcmrp.PilotDatabase.exe",
    ),
    "report-host": (
        "scripts/probes/policy-service/report-host/bin/Release/net481",
        "Pcmrp.ReportHost.exe",
    ),
    "setup-host": (
        "scripts/probes/policy-service/setup-host/bin/Release/net481",
        "Pcmrp.PilotSetup.exe",
    ),
    "site/bin": (
        "scripts/probes/service-bridge/iis/bin/Release/net481",
        "Pcmrp.BridgeProof.dll",
    ),
}
COMPANION_FROZEN = {
    "worker": "InventoryServiceWorker.exe",
    "view-worker": "InventoryViewWorker.exe",
    "enrollment": "CompanionEnrollment.exe",
}
COMPANION_FRAMEWORK = {
    "service": (
        "scripts/service/service/bin/Release/net481",
        "Pcmrp.CompanionService.exe",
    ),
    "database-service": (
        "scripts/service/database/bin/Release/net481",
        "Pcmrp.CompanionDatabase.exe",
    ),
    "view-host": (
        "scripts/service/inventory-worker/bin/Release/net481",
        "Pcmrp.InventoryViewHost.exe",
    ),
    "setup-host": (
        "scripts/service/setup-host/bin/Release/net481",
        "Pcmrp.CompanionSetup.exe",
    ),
    "site/bin": FRAMEWORK["site/bin"],
}
COMPANION_CAPABILITIES = {
    "library-worker": {
        "executable": "LibraryWorker.exe",
        "host": (
            "library-host",
            "scripts/service/library-worker/bin/Release/net481",
            "Pcmrp.LibraryWorkerHost.exe",
        ),
    },
    "document-worker": {
        "executable": "DocumentWorker.exe",
        "host": (
            "document-host",
            "scripts/service/document-worker/bin/Release/net481",
            "Pcmrp.DocumentWorkerHost.exe",
        ),
    },
}

PROFILES = {
    "pilot": {
        "frozen": FROZEN,
        "framework": FRAMEWORK,
        "locks": HERE,
        "manifest": {"schema": "pilot-payload-1", "synthetic": True},
        "secondary": "report-worker",
    },
    "companion": {
        "frozen": COMPANION_FROZEN,
        "framework": COMPANION_FRAMEWORK,
        "locks": HERE.parents[1] / "service",
        "manifest": {"schema": "companion-payload-1"},
        "secondary": "view-worker",
    },
}


def _hash(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest().upper()


def _files(root):
    ordinary(root)
    if not root.is_dir():
        raise ValueError("Payload input must be a directory")
    pending, result = [root], []
    while pending:
        directory = pending.pop()
        for path in sorted(directory.iterdir()):
            ordinary(path)
            if path.is_dir():
                pending.append(path)
            elif path.is_file() and path.stat().st_nlink == 1:
                result.append(path)
            else:
                raise ValueError("Payload inputs must be ordinary unaliased files")
            if len(pending) + len(result) > 10000:
                raise ValueError("Payload input exceeds its inventory bound")
    return result


def _postgres_files(stage):
    receipt = json.loads(
        read_text(stage / "staging.json", 1048576), object_pairs_hook=unique_object
    )
    files = _files(stage)
    expected, total = {}, 0
    if (
        not isinstance(receipt, dict)
        or set(receipt) != {"schema", "distribution", "files"}
        or receipt["schema"] != "postgresql-stage-1"
        or receipt["distribution"] != POSTGRES
        or not isinstance(receipt["files"], list)
        or len(receipt["files"]) != POSTGRES["runtimeFiles"]
    ):
        raise ValueError("PostgreSQL stage differs from the pinned distribution")
    for item in receipt["files"]:
        if not isinstance(item, dict) or set(item) != {"path", "bytes", "sha256"}:
            raise ValueError("Invalid PostgreSQL inventory")
        path = item["path"]
        if (
            not isinstance(path, str)
            or not path.startswith("pgsql/")
            or path.casefold() in expected
        ):
            raise ValueError("Invalid PostgreSQL inventory path")
        expected[path.casefold()] = item
        if type(item["bytes"]) is not int or item["bytes"] < 0:
            raise ValueError("Invalid PostgreSQL inventory size")
        total += item["bytes"]
    canonical = json.dumps(
        sorted(receipt["files"], key=lambda item: item["path"]),
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    if (
        hashlib.sha256(canonical).hexdigest().upper()
        != POSTGRES["runtimeInventorySha256"]
    ):
        raise ValueError("PostgreSQL file inventory differs from the reviewed package")
    chosen = []
    for path in files:
        relative = path.relative_to(stage).as_posix()
        if relative == "staging.json":
            continue
        item = expected.pop(relative.casefold(), None)
        if (
            item is None
            or relative != item["path"]
            or path.stat().st_size != item["bytes"]
            or _hash(path) != item["sha256"]
        ):
            raise ValueError("PostgreSQL staged bytes or inventory changed")
        chosen.append(
            (
                "postgres/" + relative.removeprefix("pgsql/"),
                path,
                item["bytes"],
                item["sha256"],
            )
        )
    if expected or total != POSTGRES["runtimeBytes"]:
        raise ValueError("PostgreSQL staged inventory is incomplete")
    return chosen


def bundle(
    repository: Path,
    stage: Path,
    frozen: dict[str, Path],
    output: Path,
    *,
    profile="pilot",
):
    """Manifest records assembled bytes, not a signature or proof of a build commit.

    The caller first rebuilds the inputs with the pinned interpreter and locks.
    A later installation package must add reviewed setup/recovery and enforce
    protected destination ACLs. This payload alone is deliberately not runnable
    as an installer.
    """
    if not isinstance(profile, str) or profile not in PROFILES:
        raise ValueError("Unknown fixed payload profile")
    selected = PROFILES[profile]
    frozen_names, framework, locks = (
        dict(selected["frozen"]),
        dict(selected["framework"]),
        selected["locks"],
    )
    optional_hosts = set()
    if profile == "companion":
        for group, capability in COMPANION_CAPABILITIES.items():
            if group in frozen:
                frozen_names[group] = capability["executable"]
                host_group, directory, executable = capability["host"]
                framework[host_group] = (directory, executable)
                optional_hosts.add(host_group)
    repository, stage, output = (
        repository.absolute(),
        stage.absolute(),
        output.absolute(),
    )
    ordinary(repository)
    ordinary(output.parent)
    if output.exists() or set(frozen) != set(frozen_names):
        raise ValueError("Choose a new payload directory and the fixed worker inputs")
    inputs = [
        ("postgres", stage),
        *[(name, path.absolute()) for name, path in frozen.items()],
    ]
    inputs += [
        (name, repository / directory) for name, (directory, _) in framework.items()
    ]
    for _, path in inputs:
        ordinary(path)
        if output.is_relative_to(path) or path.is_relative_to(output):
            raise ValueError("Payload output must not contain or be inside an input")
    chosen = _postgres_files(stage)
    python_pins = {
        name.casefold(): digest for name, digest in PYTHON["frozenFiles"].items()
    }
    for group, executable in frozen_names.items():
        path = frozen[group].absolute()
        files = _files(path)
        if (
            not (path / executable).is_file()
            or not (path / "_internal/python313.dll").is_file()
        ):
            raise ValueError("Missing fixed frozen worker or Python runtime")
        for file in files:
            size, digest = file.stat().st_size, _hash(file)
            expected = python_pins.get(file.name.casefold())
            if expected is not None and digest != expected:
                raise ValueError(
                    "Frozen CPython component differs from the reviewed runtime"
                )
            chosen.append(
                (group + "/" + file.relative_to(path).as_posix(), file, size, digest)
            )
    for group, (directory, executable) in framework.items():
        path = repository / directory
        files = _files(path)
        if not (path / executable).is_file() or (
            group in optional_hosts and not (path / (executable + ".config")).is_file()
        ):
            raise ValueError("Missing fixed Framework payload")
        for file in files:
            if file.parent != path:
                raise ValueError("Unexpected nested Framework output")
            if file.suffix.lower() in (".exe", ".dll", ".config"):
                chosen.append(
                    (group + "/" + file.name, file, file.stat().st_size, _hash(file))
                )
    if len(chosen) > 10000 or sum(size for _, _, size, _ in chosen) > 1073741824:
        raise ValueError("Payload exceeds its size or inventory limit")
    seen, verified = set(), []
    for relative, path, size, digest in sorted(chosen):
        if relative.casefold() in seen:
            raise ValueError("Duplicate payload path")
        seen.add(relative.casefold())
        ordinary(path)
        if (
            path.stat().st_nlink != 1
            or path.stat().st_size != size
            or _hash(path) != digest
        ):
            raise ValueError("Payload input changed after validation")
        verified.append((relative, path, size, digest))
    # Every input has passed its checks before a new output is created. Retain
    # partial output on later I/O failure; never overwrite an earlier bundle.
    output.mkdir()
    manifest_files = []
    for relative, source, size, digest in verified:
        destination = output / "payload" / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        with source.open("rb") as value, destination.open("xb") as target:
            shutil.copyfileobj(value, target)
        if destination.stat().st_size != size or _hash(destination) != digest:
            raise ValueError("Payload input changed during assembly")
        manifest_files.append({"path": relative, "bytes": size, "sha256": digest})
    manifest = {
        **selected["manifest"],
        "stage": "inputs-only",
        "python": PYTHON,
        "postgresql": POSTGRES,
        "runtimeLockSha256": _hash(locks / "requirements.lock"),
        "buildLockSha256": _hash(locks / "requirements-build.lock"),
        "files": manifest_files,
    }
    path = output / "payload-manifest.json"
    with path.open("x", encoding="utf-8") as destination:
        json.dump(manifest, destination, indent=2)
        destination.write("\n")
    return {
        "schema": manifest["schema"],
        "files": len(manifest_files),
        "bytes": sum(item["bytes"] for item in manifest_files),
        "manifestSha256": _hash(path),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=tuple(PROFILES), default="pilot")
    for name in ("repository", "postgres-stage", "worker", "enrollment", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--report-worker", type=Path)
    parser.add_argument("--view-worker", type=Path)
    parser.add_argument("--library-worker", type=Path)
    parser.add_argument("--document-worker", type=Path)
    args = parser.parse_args()
    secondary_name = PROFILES[args.profile]["secondary"]
    secondary_inputs = {
        name: value
        for name, value in (
            ("report-worker", args.report_worker),
            ("view-worker", args.view_worker),
        )
        if value is not None
    }
    if set(secondary_inputs) != {secondary_name}:
        parser.error("Select only the fixed report or view worker for this profile")
    capabilities = {
        name: value
        for name, value in (
            ("library-worker", args.library_worker),
            ("document-worker", args.document_worker),
        )
        if value is not None
    }
    if capabilities and args.profile != "companion":
        parser.error("Additive library/document workers require the Companion profile")
    print(
        json.dumps(
            bundle(
                args.repository,
                args.postgres_stage,
                {
                    "worker": args.worker,
                    **secondary_inputs,
                    "enrollment": args.enrollment,
                    **capabilities,
                },
                args.output,
                profile=args.profile,
            ),
            indent=2,
        )
    )
