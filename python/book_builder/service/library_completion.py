"""Verify a stopped library attempt before a host considers its publication.

The caller owns protected paths, package/request enrollment and exclusive access
after native cleanup. Receipts are evidence from that trusted owner, not signed
client input. This read-only check never grants credentials or publishes files.
"""

import hashlib
import json
import re
from datetime import datetime
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, unique_object

from .library_catalog import LibraryCatalog
from .library_inventory import LibraryError
from .library_resources import LibraryResource, PreparedLibraryGeneration


def _object(raw):
    value = json.loads(raw, object_pairs_hook=unique_object)
    if not isinstance(value, dict):
        raise LibraryError("Invalid library completion record")
    return value


def _record(root, name):
    return _object(read_bytes(root / name, 8192))


def _exact(value, expected):
    return value == expected and all(type(value[key]) is type(item) for key, item in expected.items())


def _time(value):
    result = datetime.fromisoformat(value)
    if result.utcoffset() is None:
        raise LibraryError("Library completion requires an explicit time zone")
    return result


def verify_library_completion(
    root: Path, request_sha256: str, *, instance_id: UUID, resource: LibraryResource
) -> PreparedLibraryGeneration:
    """Require normal empty-Job completion and unchanged original content.

    No missing/failed receipt or damaged candidate can fall back to another
    attempt. The returned candidate still has no active-publication authority.
    """
    try:
        ordinary(root)
        if (
            not isinstance(instance_id, UUID)
            or not instance_id.int
            or not isinstance(resource, LibraryResource)
            or not isinstance(request_sha256, str)
            or re.fullmatch(r"[a-f0-9]{64}", request_sha256) is None
            or UUID(root.name).hex != root.name
            or not UUID(root.name).int
        ):
            raise LibraryError("Invalid library completion enrollment")
        raw = read_bytes(root / "request.json", 8192)
        if hashlib.sha256(raw).hexdigest() != request_sha256:
            raise LibraryError("Library completion request changed")
        request = _object(raw)
        deadline = request["deadline_seconds"]
        if (
            request["schema"] != "companion-library-request-1"
            or request["attempt_id"] != root.name
            or request["instance_id"] != str(instance_id)
            or request["resource_id"] != resource.resource_id
            or request["drive_id"] != resource.drive_id
            or request["folder_id"] != resource.folder_id
            or type(deadline) is not int
            or not 1 <= deadline <= 1800
        ):
            raise LibraryError("Library completion differs from enrollment")
        if any((root / name).exists() or (root / name).is_symlink() for name in ("failed.json", "process.pending")):
            raise LibraryError("Library attempt has unresolved failure evidence")
        identity = {
            "attempt_id": root.name,
            "instance_id": str(instance_id),
            "configuration_sha256": request_sha256,
        }
        if _record(root, "started.json") != {"schema": "companion-library-started-1", **identity}:
            raise LibraryError("Library startup receipt differs")
        process_identity = {
            "schema": "companion-library-process-1",
            "attempt_id": root.name,
            "configuration_sha256": request_sha256,
            "deadline_seconds": deadline,
            "maximum_memory_bytes": 2147483648,
        }
        if not _exact(_record(root, "launch.json"), process_identity):
            raise LibraryError("Library launch receipt differs")
        process = _record(root, "process.json")
        expected_process = {
            **process_identity,
            "worker_started": True,
            "job_empty": True,
            "forced_stop": False,
            "exit_code": 0,
            "deadline_expired": False,
            "cancelled": False,
        }
        if not _exact(process, expected_process):
            raise LibraryError("Library worker did not complete normally with an empty Job")
        completed = _record(root, "completed.json")
        if (
            completed["schema"] != "companion-library-completed-1"
            or any(completed[key] != value for key, value in identity.items())
            or completed["resource_id"] != resource.resource_id
            or completed["published"] is not False
            or type(completed["pdf_count"]) is not int
            or type(completed["pdf_bytes"]) is not int
            or not isinstance(completed["generation_id"], str)
            or re.fullmatch(r"[a-f0-9]{64}", completed["generation_id"]) is None
        ):
            raise LibraryError("Library completion receipt differs")
        generation = PreparedLibraryGeneration(root / "generation", completed["generation_id"], resource)
        metadata = generation.metadata()
        if (
            not _time(metadata["observedAtUtc"])
            <= _time(metadata["completedAtUtc"])
            <= _time(completed["completed_at"])
        ):
            raise LibraryError("Library completion observations differ")
        if generation.verify_content() != (completed["pdf_count"], completed["pdf_bytes"]):
            raise LibraryError("Library retained content total differs")
        LibraryCatalog(generation)
        return generation
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise LibraryError("Library completion cannot be verified") from None
