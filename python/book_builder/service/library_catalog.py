"""Rebuildable Catalog associations pinned to one retained drawing generation."""

from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from book_builder.drawing_manager import drawing_index, drawing_order
from pcmrp.search import SearchQuery

from .library_inventory import LibraryError
from .library_resources import PreparedLibraryGeneration


@dataclass(frozen=True)
class LibraryDrawing:
    """Original content identity; contains no host or device storage path."""

    item_id: str
    filename: str
    sha256: str
    byte_length: int
    page_count: int


@dataclass(frozen=True)
class LibraryPage:
    """A bounded page from one immutable generation, without storage paths."""

    generation_id: str
    items: tuple[LibraryDrawing, ...]
    total: int
    next_offset: int | None


class LibraryCatalog:
    """One generation's disposable index; never retarget an existing instance.

    Publication must create/select another instance for a different generation.
    Retained preparations keep their old identity and original verified bytes.
    """

    def __init__(self, generation: PreparedLibraryGeneration, *, _files=None):
        self._generation = generation
        self._drawings = {}
        for record in generation.metadata()["files"] if _files is None else _files:
            filename = Path(record["relativePath"]).name
            # Flat Catalog names cannot choose between same-name files in two
            # subfolders. Refuse ambiguity instead of silently choosing a PDF.
            key = filename.upper()
            if key in self._drawings:
                raise LibraryError("Library drawing filename is ambiguous")
            artifact = record["artifact"]
            self._drawings[key] = LibraryDrawing(
                record["itemId"], filename, artifact["sha256"], artifact["byte_length"], artifact["page_count"]
            )

    @cached_property
    def _by_id(self):
        index = {drawing.item_id: drawing for drawing in self._drawings.values()}
        if len(index) != len(self._drawings):
            raise LibraryError("Library item identity is ambiguous")
        return index

    def reviewed_item(self, item_id: str) -> LibraryDrawing | None:
        """Resolve an identity inside an already verified, fixed-generation review."""
        return self._by_id.get(item_id)

    def print_basis(self, part_number: str, print_file: str, item_id: str) -> str:
        """Explain the lookup policy without changing the packet's separate inclusion decision."""
        matches = self._exact_matches(print_file) if print_file else self._matches(part_number)
        if not matches:
            return "not_matched"
        if all(item.item_id != item_id for item in matches):
            return "different_file"
        if len(matches) > 1:
            return "multiple_matches"
        return "custom_file" if print_file else "part_match"

    @cached_property
    def _index(self):
        return drawing_index(Path(drawing.filename) for drawing in self._drawings.values())

    @cached_property
    def _stems(self):
        return tuple((Path(drawing.filename).stem.lower(),) for drawing in self._ordered)

    @cached_property
    def _ordered(self):
        return tuple(sorted(self._drawings.values(), key=lambda drawing: drawing_order(Path(drawing.filename))))

    @property
    def generation_id(self) -> str:
        return self._generation.generation_id

    def find(self, part_number: str) -> tuple[LibraryDrawing, ...]:
        """Use Catalog matching; verify the pinned manifest before cached reads."""
        self._generation.verified_manifest_bytes()
        return self._matches(part_number)

    def _matches(self, part_number: str) -> tuple[LibraryDrawing, ...]:
        value = self._index.get(part_number.upper())
        paths = value if isinstance(value, list) else [value] if value is not None else []
        return tuple(self._drawings[path.name.upper()] for path in paths)

    def find_file(self, filename: str) -> LibraryDrawing | None:
        """Resolve an explicit filename without returning its associations."""
        self._generation.verified_manifest_bytes()
        return next(iter(self._exact_matches(filename)), None)

    def _exact_matches(self, filename: str) -> tuple[LibraryDrawing, ...]:
        stem = filename[:-4] if filename.lower().endswith(".pdf") else filename
        return tuple(drawing for drawing in self._matches(stem) if Path(drawing.filename).stem.upper() == stem.upper())

    @classmethod
    def capture_document(cls, generation, selections, selected_files, retain):
        """Resolve and retain against one digest-checked manifest, then recheck it."""
        files = generation.metadata()["files"]
        catalog = cls(generation, _files=files)
        matches = {
            (number, filename): catalog._exact_matches(filename) if filename else catalog._matches(number)
            for number, filename in dict.fromkeys(selections)
        }
        needed = dict.fromkeys(
            drawing.item_id
            for drawings in matches.values()
            for drawing in drawings
            if drawing.item_id not in selected_files
        )
        for record, data in generation._read_selected_pdfs(needed, files):
            selected_files[record["itemId"]] = retain(record, data)
        generation.verified_manifest_bytes()
        return matches

    def browse(self, *, generation_id: str, query: str = "", offset: int = 0, limit: int = 100) -> LibraryPage:
        """Page natural filename matches without following a newer generation.

        The caller must retain the returned generation for later pages/content.
        Search applies to the retained filename stem and never resolves a caller path.
        Authorization and selecting the published Catalog belong to the host.
        """
        if (
            generation_id != self.generation_id
            or not isinstance(query, str)
            or len(query) > 256
            or any(ord(char) < 32 for char in query)
            or type(offset) is not int
            or not 0 <= offset <= len(self._ordered)
            or type(limit) is not int
            or not 1 <= limit <= 500
        ):
            raise LibraryError("Invalid library page selection")
        self._generation.verified_manifest_bytes()
        matcher = SearchQuery(query)
        selected = self._ordered
        if matcher.patterns:
            selected = tuple(
                drawing for drawing, stem in zip(self._ordered, self._stems, strict=True) if matcher.matches_lower(stem)
            )
        items = selected[offset : offset + limit]
        end = offset + len(items)
        return LibraryPage(self.generation_id, items, len(selected), end if end < len(selected) else None)
