"""Compatibility entry for the original read-only migration inventory probe."""

from inventory_errors import InventoryError

from book_builder.service.library_inventory import SELECT, LibraryError
from book_builder.service.library_inventory import review_library_capture as _review

__all__ = ["SELECT", "review_library_capture"]


def review_library_capture(raw: bytes) -> dict:
    """Preserve the probe's error contract through the shared runtime owner."""
    try:
        return _review(raw, allow_legacy_metadata=True)
    except LibraryError as exc:
        raise InventoryError(str(exc)) from exc
