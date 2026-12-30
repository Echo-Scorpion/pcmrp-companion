"""Protected host publication of immutable original drawing generations.

The host owns ACLs, package/enrollment verification and an exclusive operation
lock covering every call to publish. Readers have no write permission. This is
host resource state, separate from shared domain policy and Inventory events.
No credentials, cloud calls, deletion, scheduling or client paths live here.
"""

import json
import os
import re
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, unique_object, write_new

from .library_catalog import LibraryCatalog
from .library_completion import verify_library_completion
from .library_resources import LibraryError, LibraryResource, PreparedLibraryGeneration
from .library_selection import LibrarySelection


def _digest(value):
    if not isinstance(value, str) or re.fullmatch(r"[a-f0-9]{64}", value) is None:
        raise LibraryError("Invalid retained library generation")
    return value


def _read(path):
    return json.loads(read_bytes(path, 8192), object_pairs_hook=unique_object)


def _encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


class LibraryPublications:
    """Read retained publications; mutate only under the host's exclusive lock."""

    def __init__(self, root: Path, *, instance_id: UUID, resource: LibraryResource):
        if not isinstance(instance_id, UUID) or not instance_id.int or not isinstance(resource, LibraryResource):
            raise LibraryError("Explicit library enrollment required")
        for path in (root, root / "generations", root / "publications"):
            ordinary(path)
            if not path.is_dir():
                raise LibraryError("Missing protected library directory")
        self.root = root
        self.instance_id = instance_id
        self.resource = resource
        self._verified: PreparedLibraryGeneration | None = None

    def _selection(self, generation_id, publication_id):
        if not isinstance(publication_id, UUID) or not publication_id.int:
            raise LibraryError("Invalid library publication identity")
        return {
            "schema": "companion-library-publication-1",
            "instance_id": str(self.instance_id),
            "resource_id": self.resource.resource_id,
            "generation_id": _digest(generation_id),
            "publication_id": str(publication_id),
        }

    def _read_selection(self, path):
        value = _read(path)
        try:
            if value != self._selection(value["generation_id"], UUID(value["publication_id"])):
                raise ValueError
        except (ValueError, TypeError, KeyError, AttributeError):
            raise LibraryError("Library selection differs from enrollment") from None
        return value

    def _active(self):
        path = self.root / "active.json"
        try:
            path.lstat()
        except FileNotFoundError:
            ordinary(self.root)
            return None
        return self._read_selection(path)

    def current(self) -> PreparedLibraryGeneration | None:
        """An absent initial selection is explicit; damaged state never falls back."""
        selected = self.current_selection()
        return self.retained(selected.generation_id) if selected is not None else None

    def current_selection(self) -> LibrarySelection | None:
        """Read the enrolled host's atomically published identity; retained() verifies its generation."""
        value = self._active()
        if value is None:
            return None
        return LibrarySelection(resource_id=value["resource_id"], generation_id=value["generation_id"])

    def retained(self, generation_id: str) -> PreparedLibraryGeneration:
        """Only an explicitly published identity can resolve beneath this root."""
        directory = self.root / "generations" / _digest(generation_id)
        selection = self._read_selection(directory / "published.json")
        if selection["generation_id"] != generation_id:
            raise LibraryError("Retained library publication differs")
        if self._active() != selection:
            # A prepared marker alone is not publication authority. The active
            # pointer permits reads after a lost completion acknowledgement;
            # historical generations require their committed journal instead.
            journal = self.root / "publications" / UUID(selection["publication_id"]).hex
            complete = _read(journal / "complete.json")
            if (
                not isinstance(complete, dict)
                or set(complete) != set(selection) | {"attempt_id", "request_sha256", "expected_generation"}
                or any(complete[key] != value for key, value in selection.items())
                or _read(journal / "started.json") != complete
            ):
                raise LibraryError("Retained library publication is not confirmed")
        generation = PreparedLibraryGeneration(directory / "generation", generation_id, self.resource)
        # Never cache publication authority or skip the byte check. The same
        # digest, directory and enrollment only need to be decoded once.
        if generation == self._verified:
            generation.verified_manifest_bytes()
        else:
            generation.metadata()
            self._verified = generation
        return generation

    def publish(
        self,
        attempt: Path,
        request_sha256: str,
        *,
        publication_id: UUID,
        expected_generation: str | None,
    ) -> PreparedLibraryGeneration:
        """Verify stopped work, stage once, then compare-and-select atomically.

        Complete replays return their retained result without rolling back a
        newer selection. Any unresolved pending marker blocks a fresh attempt;
        recovery is a separate reviewed host action, never an automatic retry.
        """
        if not isinstance(publication_id, UUID) or not publication_id.int:
            raise LibraryError("Invalid library publication identity")
        if expected_generation is not None:
            _digest(expected_generation)
        candidate = verify_library_completion(
            attempt, request_sha256, instance_id=self.instance_id, resource=self.resource
        )
        selection = self._selection(candidate.generation_id, publication_id)
        command = {
            **selection,
            "attempt_id": attempt.name,
            "request_sha256": request_sha256,
            "expected_generation": expected_generation,
        }
        journal = self.root / "publications" / publication_id.hex
        complete = journal / "complete.json"
        if os.path.lexists(complete):
            if _read(complete) != command or _read(journal / "started.json") != command:
                raise LibraryError("Library publication command changed")
            retained = self.retained(candidate.generation_id)
            retained.verify_content()
            return retained
        pending = self.root / "pending.json"
        if os.path.lexists(pending) or os.path.lexists(journal):
            raise LibraryError("Unresolved library publication requires inspection")
        previous = self.current()
        if (previous.generation_id if previous is not None else None) != expected_generation:
            raise LibraryError("Current library generation changed")
        directory = self.root / "generations" / candidate.generation_id
        if os.path.lexists(directory):
            raise LibraryError("Library generation already retained; replay its original publication")
        # The pending marker is durable before any new directory/content. A
        # lost acknowledgement leaves evidence and prevents another attempt.
        write_new(pending, _encoded(command))
        journal.mkdir()
        write_new(journal / "started.json", _encoded(command))
        directory.mkdir()
        retained = candidate.copy_to(directory / "generation")
        LibraryCatalog(retained)
        write_new(directory / "published.json", _encoded(selection))
        # The caller's operation lock excludes other publishers. Recheck the
        # expected selection after copying as additional changed-state evidence.
        current = self.current()
        if (current.generation_id if current is not None else None) != expected_generation:
            raise LibraryError("Library selection changed during staging")
        next_path = journal / "active.next"
        write_new(next_path, _encoded(selection))
        os.replace(next_path, self.root / "active.json")
        if self.current().generation_id != candidate.generation_id:
            raise LibraryError("Library publication was not confirmed")
        write_new(complete, _encoded(command))
        if read_bytes(pending, 8192) != _encoded(command):
            raise LibraryError("Library pending publication changed")
        pending.unlink()
        return retained
