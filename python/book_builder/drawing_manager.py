"""Drawing manager for locating part drawing PDFs."""

import json
import logging
import re
from collections.abc import Iterable
from pathlib import Path

logger = logging.getLogger("sidecar")

# Known AutoCAD Batch Plot suffixes (case-insensitive).
# Matches one or more trailing segments like -Layout2, -Page 1, -Drawing,
# -Instructions-Layout, and chains like -Layout3-Layout2.
_AUTOCAD_SUFFIX_RE = re.compile(
    r"(?:"
    r"\s*-\s*"
    r"(?:"
    r"Layout\d*"
    r"|Page\s+\d+"
    r"|Drawing"
    r"|Instructions[-\s]*Layout\d*"
    r")"
    r")+"
    r"$",
    re.IGNORECASE,
)


def extract_part_number(filename_stem: str) -> str:
    """Strip AutoCAD Batch Plot suffixes to extract the clean part number.

    Examples:
        >>> extract_part_number("434910-Layout2")
        '434910'
        >>> extract_part_number("701-0868-Layout2")
        '701-0868'
        >>> extract_part_number("700282-Page 1")
        '700282'
        >>> extract_part_number("702526 - Instructions-Layout")
        '702526'
    """
    stem = filename_stem.strip()
    result = _AUTOCAD_SUFFIX_RE.sub("", stem).strip()
    return result if result else stem


def drawing_order(path: Path):
    """Stable natural drawing order with instruction sheets last."""
    suffix = _AUTOCAD_SUFFIX_RE.search(path.stem)
    instructions = bool(suffix and re.search(r"Instructions[-\s]*Layout", suffix.group(), re.IGNORECASE))
    name = path.name.casefold()
    natural = tuple((1, int(run)) if run.isdigit() else (0, run) for run in re.split(r"(\d+)", name))
    return instructions, natural, name, path.name


def drawing_index(paths: Iterable[Path]) -> dict[str, Path | list[Path]]:
    """Index admitted PDF names without reading a directory or file contents.

    Exact stems are installed first, then AutoCAD associations accumulate in
    the approved natural order. Callers own file admission and cache lifetime.
    """
    index: dict[str, Path | list[Path]] = {}
    pdfs = sorted(paths, key=drawing_order)
    for pdf in pdfs:
        index.setdefault(pdf.stem.upper(), pdf)
    for pdf in pdfs:
        part_number = extract_part_number(pdf.stem).upper()
        if part_number != pdf.stem.upper():
            existing = index.get(part_number)
            if existing is None:
                index[part_number] = pdf
            elif isinstance(existing, list):
                if pdf not in existing:
                    existing.append(pdf)
            elif existing != pdf:
                index[part_number] = [existing, pdf]
    return index


class DrawingManager:
    """Manages a directory of PDF drawings, keyed by part number.

    Builds a lazy case-insensitive index of PDF files on first access.
    """

    def __init__(self, drawings_path: str | None):
        self._drawings_path: Path | None = None
        if drawings_path is not None:
            p = Path(drawings_path)
            try:
                if p.exists() and p.is_dir():
                    self._drawings_path = p
            except OSError:
                # Network/permission failures are unavailable roots, not a
                # reason to prevent Catalog applying explicit exclusion first.
                pass
        self._index: dict[str, Path | list[Path]] | None = None

    def _build_index(self) -> dict[str, Path | list[Path]]:
        """Scan the drawings directory and build an uppercase part-number -> Path map.

        Two-tier indexing:
        1. Exact stem match (e.g. "UTLN34085" from "UTLN34085.pdf")
        2. AutoCAD suffix-stripped match using ``extract_part_number``
           (e.g. "701-0868" from "701-0868-Layout2.pdf")

        When multiple files map to the same part number (multi-page drawings),
        the value is stored as a list of Paths.
        """
        if self._drawings_path is None:
            return {}
        return drawing_index(
            pdf for pdf in self._drawings_path.iterdir() if pdf.suffix.lower() == ".pdf" and pdf.is_file()
        )

    def _ensure_index(self) -> dict[str, Path | list[Path]]:
        """Lazily build the index on first access."""
        if self._index is None:
            self._index = self._build_index()
        return self._index

    @property
    def available(self) -> bool:
        return self._drawings_path is not None and self._drawings_path.is_dir()

    def find_file(self, filename: str) -> Path | None:
        """Resolve one explicit filename, never its suffix-derived associations."""
        stem = filename[:-4] if filename.lower().endswith(".pdf") else filename
        result = self.find_drawing(stem)
        matches = result if isinstance(result, list) else [result] if result else []
        return next((path for path in matches if path.stem.upper() == stem.upper()), None)

    @staticmethod
    def file_problem(path: Path) -> str | None:
        """Inspect readable pages without retaining bytes or claiming later stability."""
        from pypdf import PdfReader
        from pypdf.errors import PyPdfError

        try:
            with path.open("rb") as source:
                reader = PdfReader(source)
                if not reader.pages:
                    return "unreadable_file"
        except FileNotFoundError:
            return "file_missing"
        except (OSError, PyPdfError, ValueError):
            return "unreadable_file"
        return None

    def find_drawing(self, part_number: str) -> Path | list[Path] | None:
        """Find PDF drawing(s) for the given part number.

        Args:
            part_number: The part number to look up (case-insensitive).

        Returns:
            A single Path if one file matches, a list of Paths for multi-page
            drawings, or None if nothing is found.
        """
        if self._drawings_path is None:
            return None

        index = self._ensure_index()
        result = index.get(part_number.upper())
        if result is None:
            logger.info(json.dumps({"event": "drawing_miss", "part": part_number.upper(), "reason": "not_in_index"}))
        return result

    def has_drawing(self, part_number: str) -> bool:
        """Check whether a drawing exists for the given part number.

        Convenience wrapper around find_drawing.
        """
        return self.find_drawing(part_number) is not None
