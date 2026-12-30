"""Shared byte identity and exclusive retention for typed document resources."""

import hashlib
import re
from pathlib import Path
from typing import Any
from uuid import uuid4


def describe_bytes(data: bytes) -> dict[str, Any]:
    return {
        "version": 1,
        "artifact_id": uuid4().hex,
        "sha256": hashlib.sha256(data).hexdigest(),
        "byte_length": len(data),
    }


def valid_byte_description(artifact: Any) -> bool:
    return (
        isinstance(artifact, dict)
        and type(artifact.get("version")) is int
        and artifact["version"] == 1
        and isinstance(artifact.get("artifact_id"), str)
        and re.fullmatch(r"[0-9a-f]{32}", artifact["artifact_id"]) is not None
        and isinstance(artifact.get("sha256"), str)
        and re.fullmatch(r"[0-9a-f]{64}", artifact["sha256"]) is not None
        and type(artifact.get("byte_length")) is int
        and artifact["byte_length"] > 0
    )


def matches_bytes(data: bytes, artifact: dict) -> bool:
    return len(data) == artifact["byte_length"] and hashlib.sha256(data).hexdigest() == artifact["sha256"]


def retain_bytes(data: bytes, artifact: dict, directory: Path, extension: str) -> str:
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{artifact['artifact_id']}.{extension}"
    with target.open("xb") as output:
        output.write(data)
    return str(target)
