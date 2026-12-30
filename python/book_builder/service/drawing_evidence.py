"""Exact identities from the enrolled library, with file work outside the service transaction."""

from dataclasses import asdict, dataclass
from itertools import groupby

from .drawing_review_values import DrawingOriginal, DrawingReference
from .library_catalog import LibraryCatalog
from .library_resources import LibraryError
from .library_selection import LibrarySelection


@dataclass(frozen=True)
class DrawingEvidence:
    selection: LibrarySelection
    catalog: LibraryCatalog
    observed_at: str
    copies: dict[DrawingReference, DrawingOriginal]
    verified: DrawingReference | None

    def current(self, item_id):
        return _original(self.selection, self.catalog, item_id)

    def same_content(self, original):
        current = self.current(original.item_id)
        return (
            current is not None
            and current.resource_id == original.resource_id
            and current.sha256 == original.sha256
            and current.byte_length == original.byte_length
        )


def _original(selection, catalog, item_id):
    item = catalog.reviewed_item(item_id)
    return DrawingOriginal(**selection.model_dump(), **asdict(item)) if item else None


def _matches(original, ref):
    return original is not None and all(getattr(original, key) == value for key, value in ref.model_dump().items())


def prepare_evidence(generation, catalog, retained, query):
    selection = LibrarySelection(resource_id=generation.resource.resource_id, generation_id=generation.generation_id)
    verified = None
    if query.action in ("approve_drawing", "publish_drawing"):
        ref = query.original
        current = _original(selection, catalog, ref.item_id)
        if _matches(current, ref):
            # This hashes the complete retained PDF, even when the client viewed a cached copy.
            generation.read_pdf(ref.item_id)
            verified = ref
        elif (
            query.action == "publish_drawing"
            and ref.resource_id == selection.resource_id
            and ref.generation_id != selection.generation_id
            and current
            and (ref.sha256, ref.byte_length) == (current.sha256, current.byte_length)
        ):
            # An unrelated publication can carry the exact bytes forward. Publish only
            # the pinned original and verify both copies before accepting that decision.
            source = retained(ref.generation_id)
            prior = LibrarySelection(resource_id=ref.resource_id, generation_id=ref.generation_id)
            if _matches(_original(prior, LibraryCatalog(source), ref.item_id), ref):
                source.read_pdf(ref.item_id)
                generation.read_pdf(ref.item_id)
                verified = ref
    copies = {}
    if query.action == "drawing_copies" and (
        query.resource_id == selection.resource_id and query.generation_id == selection.generation_id
    ):
        # Each retained generation is opened once per bounded batch. A missing historical
        # manifest can never make a name-equivalent PDF a valid replacement.
        for key, group in groupby(sorted(query.copies, key=lambda c: c.generation_id), lambda c: c.generation_id):
            try:
                historical = catalog if key == selection.generation_id else LibraryCatalog(retained(key))
                source = LibrarySelection(resource_id=selection.resource_id, generation_id=key)
                for ref in group:
                    original = _original(source, historical, ref.item_id)
                    if _matches(original, ref):
                        copies[ref] = original
            except LibraryError:
                continue
    return DrawingEvidence(selection, catalog, generation.metadata()["observedAtUtc"], copies, verified)
