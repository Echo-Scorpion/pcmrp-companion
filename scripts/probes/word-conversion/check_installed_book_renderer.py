"""Read the existing renderer without sending an installer or starting a document."""

import argparse
import base64
import hashlib
import json
import re
import sys
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parent
sys.path.insert(0, str(DIRECTORY.parent / "remote-inspection"))
from inspection_transport import inspect_ssh  # noqa: E402


def pinned(path, digest, limit):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Expected a bounded ordinary release input.")
    content = path.read_bytes()
    if hashlib.sha256(content).hexdigest() != digest.lower():
        raise ValueError(f"Unapproved {path.name} digest.")
    return content


def prepare(source, reference):
    expected = json.loads(reference)
    if set(expected) != {
        "host",
        "instance",
        "serviceSid",
        "build",
        "rendererSha256",
        "templateSha256",
        "productCode",
        "featureStates",
        "officeDefaults",
    }:
        raise ValueError("The renderer baseline fields differ.")
    guid = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
    if not (
        re.fullmatch(r"[A-Za-z0-9-]{1,63}", expected["host"])
        and re.fullmatch(guid, expected["instance"])
        and re.fullmatch(r"S-1-5-(?:[0-9]+-){1,13}[0-9]+", expected["serviceSid"])
        and re.fullmatch(r"\{" + guid + r"\}", expected["productCode"])
        and re.fullmatch(r"[0-9a-f]{40}", expected["build"])
        and all(
            re.fullmatch(r"[0-9a-f]{64}", expected[k])
            for k in ("rendererSha256", "templateSha256")
        )
    ):
        raise ValueError("Invalid baseline identity.")
    features = expected["featureStates"]
    if (
        not isinstance(features, dict)
        or not 1 <= len(features) <= 512
        or not all(
            re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,71}", name)
            and type(state) is int
            and state in (2, 3)
            for name, state in features.items()
        )
    ):
        raise ValueError("Invalid baseline MSI feature selection.")
    office = expected["officeDefaults"]
    if set(office) != {
        ".doc",
        ".docx",
        ".xls",
        ".xlsx",
        ".ppt",
        ".pptx",
        ".rtf",
    } or not all(
        re.fullmatch(r"[A-Za-z0-9.]{1,64}", value) for value in office.values()
    ):
        raise ValueError("Invalid baseline Office defaults.")
    encoded = base64.b64encode(reference)
    return (
        source
        + b"\n$ErrorActionPreference='Stop'\nTest-InstalledBookRenderer "
        + b"([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"
        + encoded
        + b"')) | ConvertFrom-Json)\n"
    )


def verify_observation(observation, reference):
    expected = json.loads(reference)
    required = {
        "schema": "existing-book-renderer-1",
        "verified": True,
        "rendererSha256": expected["rendererSha256"],
        "vendorFiles": 7,
        "templates": 8,
        "featureStates": len(expected["featureStates"]),
        "officeDefaults": 14,
        "vendorRegistrationChecks": 12,
        "serviceIdentityMatched": True,
        "session": 0,
    }
    if any(
        type(observation.get(k)) is not type(v) or observation[k] != v
        for k, v in required.items()
    ):
        raise ValueError("Renderer observation differs from the approved scope.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ssh-config", required=True, type=Path)
    parser.add_argument("--host-alias", required=True)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--reference-sha256", required=True)
    parser.add_argument("--probe-sha256", required=True)
    parser.add_argument("--receipt", required=True, type=Path)
    args = parser.parse_args()
    source = pinned(
        DIRECTORY / "Test-InstalledBookRenderer.ps1", args.probe_sha256, 32 * 1024
    )
    reference = pinned(args.reference, args.reference_sha256, 32 * 1024)
    program = prepare(source, reference)
    digest = hashlib.sha256(program).hexdigest()
    with args.receipt.open("x", encoding="utf-8") as output:
        proof = {
            "referenceSha256": args.reference_sha256,
            "probeSha256": args.probe_sha256,
            "scriptSha256": digest,
        }
        try:
            result = inspect_ssh(
                args.ssh_config,
                args.host_alias,
                program,
                sha256_pin=digest,
                execution_seconds=40,
            )
            proof["exitCode"] = result.returncode
            if result.returncode:
                raise RuntimeError(
                    result.stderr.decode("utf-8", errors="replace")[:8192]
                )
            observation = json.loads(result.stdout)
            verify_observation(observation, reference)
            proof["observation"] = observation
        except Exception as error:
            proof["error"] = str(error)
            raise
        finally:
            json.dump(proof, output, indent=2)
    print(
        "Existing renderer, checklist sources, Windows registration and service account verified."
    )


if __name__ == "__main__":
    main()
