"""Protected database target parsing shared by setup and runtime startup."""

import json
import os
from pathlib import Path
from uuid import UUID

from psycopg.conninfo import conninfo_to_dict

from book_builder.pilot.enrollment_files import read_bytes, unique_object
from book_builder.postgres_runtime import TARGET_KEYS

from .database import ServiceRuntimeDatabase
from .library_publication import LibraryPublications
from .library_resources import LibraryResource


def read_database_configuration(enrollment: Path) -> tuple[ServiceRuntimeDatabase, int]:
    """Read the protected target without requiring or starting an app boot."""
    value = json.loads(read_bytes(enrollment / "backend.json", 16384), object_pairs_hook=unique_object)
    if (
        not isinstance(value, dict)
        or set(value) != {"schema", "instance_id", "source_instance_id", "conninfo", "port"}
        or value["schema"] != "companion-host-1"
        or not isinstance(value["conninfo"], str)
        or not 1 <= len(value["conninfo"]) <= 4096
        or type(value["port"]) is not int
        or not 1024 <= value["port"] <= 65535
    ):
        raise ValueError("Invalid service enrollment")
    target = conninfo_to_dict(value["conninfo"])
    if set(target) != TARGET_KEYS or not 32 <= len(target["password"]) <= 256 or target["connect_timeout"] != "5":
        raise ValueError("Complete protected service connection required")
    identities = []
    for key in ("instance_id", "source_instance_id"):
        if not isinstance(value[key], str):
            raise ValueError("Invalid service identity")
        identity = UUID(value[key])
        if not identity.int or str(identity) != value[key]:
            raise ValueError("Invalid service identity")
        identities.append(identity)
    database = ServiceRuntimeDatabase(*identities, value["conninfo"])
    database.connection_options()
    return database, value["port"]


def read_library_configuration(root: Path, instance_id: UUID) -> LibraryPublications | None:
    """Read optional explicit resource enrollment without discovery or creation.

    Host installation must protect this configuration and grant the service
    read-only access to the fixed library root. Acquisition credentials and
    caller-selected paths are not part of this read enrollment.
    """
    path = root / "backend/library.json"
    if not os.path.lexists(path):
        return None
    value = json.loads(read_bytes(path, 8192), object_pairs_hook=unique_object)
    if (
        not isinstance(value, dict)
        or set(value) != {"schema", "instance_id", "resource_id", "drive_id", "folder_id"}
        or value["schema"] != "companion-library-enrollment-1"
        or value["instance_id"] != str(instance_id)
    ):
        raise ValueError("Library read enrollment differs from this service")
    resource = LibraryResource(value["resource_id"], value["drive_id"], value["folder_id"])
    return LibraryPublications(root / "library", instance_id=instance_id, resource=resource)
