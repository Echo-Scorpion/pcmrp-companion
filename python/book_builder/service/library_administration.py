"""Fixed, stopped-host drawing publication through the native setup owner.

The caller owns package/ACL verification, the lifecycle lock and stopped
services. Sources are either retained service attempts or administrator-imported
attempts beneath fixed directories. No cloud access or arbitrary path is accepted.
"""

import hashlib
import json
import re
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import read_bytes, unique_object

from .host_configuration import read_library_configuration
from .library_completion import verify_library_completion
from .library_resources import LibraryError


def publish_library(root: Path, request_id: str):
    request = UUID(hex=request_id)
    if not request.int or request.hex != request_id:
        raise LibraryError("Invalid library setup request")
    operation = root / "admin/operations" / request_id
    if read_bytes(operation / "setup.launch", 64) != b"companion-setup-1":
        raise LibraryError("Missing native library setup ownership")
    raw = read_bytes(root / "admin/library-publication.json", 8192)
    digest = hashlib.sha256(raw).hexdigest()
    if read_bytes(operation / "selection.sha256", 64) != digest.encode():
        raise LibraryError("Library publication selection changed")
    value = json.loads(raw, object_pairs_hook=unique_object)
    instance_text = read_bytes(root / "admin/service.id", 36).decode()
    instance = UUID(instance_text)
    if (
        not instance.int
        or str(instance) != instance_text
        or read_bytes(root / "backend/instance.id", 36) != instance_text.encode()
    ):
        raise LibraryError("Library publication service identity differs")
    publications = read_library_configuration(root, instance)
    fields = {
        "schema",
        "instance_id",
        "resource_id",
        "attempt_id",
        "attempt_origin",
        "request_sha256",
        "generation_id",
        "expected_generation",
    }
    if (
        publications is None
        or not isinstance(value, dict)
        or set(value) != fields
        or value["schema"] != "companion-library-publish-1"
        or value["instance_id"] != instance_text
        or value["resource_id"] != publications.resource.resource_id
        or value["attempt_origin"] not in ("imported", "service")
        or not isinstance(value["attempt_id"], str)
        or re.fullmatch(r"[a-f0-9]{32}", value["attempt_id"]) is None
        or not int(value["attempt_id"], 16)
        or any(
            not isinstance(value[key], str) or re.fullmatch(r"[a-f0-9]{64}", value[key]) is None
            for key in ("request_sha256", "generation_id")
        )
        or (
            value["expected_generation"] is not None
            and (
                not isinstance(value["expected_generation"], str)
                or re.fullmatch(r"[a-f0-9]{64}", value["expected_generation"]) is None
            )
        )
    ):
        raise LibraryError("Invalid exact library publication selection")
    parent = "admin/library/attempts" if value["attempt_origin"] == "imported" else "runtime/library/attempts"
    attempt = root / parent / value["attempt_id"]
    candidate = verify_library_completion(
        attempt, value["request_sha256"], instance_id=instance, resource=publications.resource
    )
    if candidate.generation_id != value["generation_id"]:
        raise LibraryError("Selected library generation differs from the completed attempt")
    retained = publications.publish(
        attempt, value["request_sha256"], publication_id=request, expected_generation=value["expected_generation"]
    )
    count, size = retained.verify_content()
    return {
        "schema": "companion-library-published-1",
        "instanceId": instance_text,
        "resourceId": publications.resource.resource_id,
        "requestId": request_id,
        "selectionSha256": digest,
        "generationId": retained.generation_id,
        "pdfCount": count,
        "pdfBytes": size,
    }
