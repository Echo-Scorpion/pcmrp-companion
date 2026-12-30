"""Authorized retained-library reads; never a cloud or publication entry point."""

import base64
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import asdict
from threading import BoundedSemaphore, Lock
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, Field

from .library_catalog import LibraryCatalog
from .library_inventory import MAX_ITEMS
from .library_publication import LibraryPublications
from .library_resources import CONTENT_CHUNK_BYTES, MAX_FILE_BYTES, LibraryError
from .library_selection import GenerationIdentity, LibrarySelection
from .library_selection import ResourceIdentity as ResourceIdentity
from .policy_values import Model
from .store import ServiceDatabase, ServiceStore, authorize


def _query(value):
    if any(ord(char) < 32 for char in value):
        raise ValueError("Invalid library query")
    return value


class LibraryStatusQuery(Model):
    """Read the host's selected resource; callers cannot discover arbitrary roots."""


class LibraryQuery(LibrarySelection):
    query: Annotated[str, Field(max_length=256), AfterValidator(_query)] = ""
    offset: Annotated[int, Field(ge=0, le=MAX_ITEMS)] = 0
    limit: Annotated[int, Field(ge=1, le=500)] = 100


class LibraryContentQuery(LibrarySelection):
    item_id: Annotated[str, Field(min_length=1, max_length=512), AfterValidator(_query)]
    sha256: GenerationIdentity
    offset: Annotated[int, Field(ge=0, lt=MAX_FILE_BYTES, multiple_of=CONTENT_CHUNK_BYTES)] = 0


class LibraryCapacity(RuntimeError):
    """At most two reads/hash buffers; no queued transfer sessions."""


class LibraryReadService:
    def __init__(self, database: ServiceDatabase, *, source_instance: UUID, publications: LibraryPublications | None):
        if publications is not None and (
            not isinstance(publications, LibraryPublications) or publications.instance_id != database.instance_id
        ):
            raise LibraryError("Library and authorization instance differ")
        self._store = ServiceStore(database, source_instance=source_instance)
        self._publications = publications
        self._requests = BoundedSemaphore(2)
        self._catalogs = OrderedDict()
        self._observation = (None, None)
        self._lock = Lock()

    def _authorize(self, actor):
        with self._store.transaction() as connection:
            self._store.state(connection)
            authorize(connection, actor)

    @contextmanager
    def _read(self, actor):
        if not self._requests.acquire(blocking=False):
            raise LibraryCapacity("Library read capacity occupied")
        try:
            self._authorize(actor)
            yield
            # File/hash work never holds a database lease. Recheck revocation
            # before releasing even a cached or historical result.
            self._authorize(actor)
        finally:
            self._requests.release()

    def status(self, actor, _query: LibraryStatusQuery | None = None):
        with self._read(actor):
            if self._publications is None:
                return {"configured": False, "resource_id": None, "generation_id": None, "observed_at": None}
            generation = self._generation()
            previous, observed = self._observation
            if previous != generation:
                observed = generation.metadata()["observedAtUtc"] if generation is not None else None
                self._observation = (generation, observed)
            return {
                "configured": True,
                "resource_id": self._publications.resource.resource_id,
                "generation_id": generation.generation_id if generation is not None else None,
                "observed_at": observed,
            }

    def _selected(self, query):
        if self._publications is None or query.resource_id != self._publications.resource.resource_id:
            raise LibraryError("Library resource selection differs")
        return self._generation(query.generation_id)

    def _generation(self, generation_id=None):
        try:
            return self._publications.current() if generation_id is None else self._publications.retained(generation_id)
        except (OSError, ValueError):
            raise LibraryError("Selected library publication is unavailable") from None

    def _catalog(self, generation):
        with self._lock:
            catalog = self._catalogs.get(generation.generation_id)
            if catalog is None:
                catalog = LibraryCatalog(generation)
                self._catalogs[generation.generation_id] = catalog
            self._catalogs.move_to_end(generation.generation_id)
            while len(self._catalogs) > 2:
                self._catalogs.popitem(last=False)
        return catalog

    def drawing_review(self, actor, query):
        """Pin and verify the active library before opening the Engineering transaction."""
        from .drawing_evidence import prepare_evidence

        with self._read(actor):
            generation = self._generation() if self._publications else None
            if generation is None:
                return None
            return prepare_evidence(generation, self._catalog(generation), self._generation, query)

    def current_review(self, evidence):
        return bool(self._publications and evidence and self._publications.current_selection() == evidence.selection)

    def query(self, actor, query: LibraryQuery):
        query = LibraryQuery.model_validate_json(query.model_dump_json())
        with self._read(actor):
            generation = self._selected(query)
            catalog = self._catalog(generation)
            page = catalog.browse(
                generation_id=query.generation_id, query=query.query, offset=query.offset, limit=query.limit
            )
            return {"resource_id": query.resource_id, **asdict(page)}

    def content(self, actor, query: LibraryContentQuery):
        query = LibraryContentQuery.model_validate_json(query.model_dump_json())
        with self._read(actor):
            generation = self._selected(query)
            chunk = generation.read_chunk(query.item_id, sha256=query.sha256, offset=query.offset)
            return {
                "resource_id": query.resource_id,
                "generation_id": chunk.generation_id,
                "item_id": chunk.item_id,
                "sha256": chunk.sha256,
                "byte_length": chunk.byte_length,
                "offset": chunk.offset,
                "next_offset": chunk.next_offset,
                "data_base64": base64.b64encode(chunk.data).decode("ascii"),
            }
