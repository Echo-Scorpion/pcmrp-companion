"""Pure acquisition metadata admission shared by the host and isolated worker.

No certificate access, cloud/PDF imports, process creation or file writes.
"""

import json
import re
from uuid import UUID

from book_builder.pilot.enrollment_files import unique_object

from .library_resources import LibraryError, LibraryResource

FIELDS = {
    "schema",
    "attempt_id",
    "instance_id",
    "resource_id",
    "drive_id",
    "folder_id",
    "download_host",
    "tenant_id",
    "application_id",
    "certificate_thumbprint",
    "certificate_sha256",
    "deadline_seconds",
}


def read_library_request(raw: bytes):
    """Require a complete bounded request; return its values and resource."""
    try:
        if not isinstance(raw, bytes) or not 1 <= len(raw) <= 8192:
            raise ValueError
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
        if not isinstance(value, dict) or set(value) != FIELDS or value["schema"] != "companion-library-request-1":
            raise ValueError
        for key in ("attempt_id", "instance_id", "tenant_id", "application_id"):
            identity = UUID(value[key])
            canonical = identity.hex if key == "attempt_id" else str(identity)
            if not identity.int or canonical != value[key]:
                raise ValueError
        resource = LibraryResource(value["resource_id"], value["drive_id"], value["folder_id"])
        for key, pattern in (
            ("download_host", r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sharepoint\.com"),
            ("certificate_thumbprint", r"[0-9A-F]{40}"),
            ("certificate_sha256", r"[a-f0-9]{64}"),
        ):
            if not isinstance(value[key], str) or re.fullmatch(pattern, value[key]) is None:
                raise ValueError
        if type(value["deadline_seconds"]) is not int or not 1 <= value["deadline_seconds"] <= 1800:
            raise ValueError
        return value, resource
    except (ValueError, TypeError, KeyError, AttributeError):
        raise LibraryError("Invalid library acquisition request") from None
