"""Verify the approved originals and select this Book's Production Checklists."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path, PurePosixPath

from book_builder.checklist_manager import ChecklistManager
from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import ordinary, read_bytes

APPROVED_MANIFEST = "e7194615169cb2cc5666e5f692151d9f7542267e511ae1453af6dc0824ed4e8c"
MAX_TEMPLATE_BYTES = 16 * 1024 * 1024


def approved_manifest(path: Path) -> dict:
    raw = read_bytes(path, 64 * 1024)
    if sha256(raw).hexdigest() != APPROVED_MANIFEST:
        raise ValueError("The Book checklist manifest differs from the approved source")
    manifest = read_object(raw)
    if (
        manifest["schema"] != "pcmrp-approved-book-checklist-source-1"
        or manifest["shortageSource"] != "generated_blank"
        or manifest["externalAuditAvailable"] is not False
    ):
        raise ValueError("The approved Book template manifest is unsupported")
    return manifest


@dataclass(frozen=True)
class ApprovedBookTemplates:
    directory: Path
    manifest: Path

    def selected(self, models) -> dict[str, tuple[Path, bytes]]:
        """Read and verify the complete pinned set and return the selected original bytes."""
        ordinary(self.directory)
        manifest = approved_manifest(self.manifest)

        entries = {}
        for row in manifest["files"]:
            relative = PurePosixPath(row["relativePath"])
            if (
                relative.is_absolute()
                or len(relative.parts) != 2
                or relative.parts[0] != "Production Checklists"
                or relative.name in entries
                or relative.suffix.casefold() not in {".docx", ".doc"}
                or not 1 <= row["bytes"] <= MAX_TEMPLATE_BYTES
            ):
                raise ValueError("The approved Book template path differs")
            entries[relative.name] = (self.directory.joinpath(*relative.parts), row)
        if len(entries) != 8 or sum(row["selectable"] for _, row in entries.values()) != 7:
            raise ValueError("The approved Book checklist set differs")

        required = {ChecklistManager.base_filename(model) for model in models}

        def verified(entry):
            path, row = entry
            data = read_bytes(path, row["bytes"])
            if len(data) != row["bytes"] or sha256(data).hexdigest() != row["sha256"]:
                raise ValueError("An approved Book checklist original changed")
            return (path, data) if row["selectable"] and path.stem in required else None

        with ThreadPoolExecutor(max_workers=4) as pool:
            selected = {}
            for item in pool.map(verified, entries.values()):
                if item is not None:
                    path, data = item
                    selected[path.stem] = (path, data)
            return selected
