"""Render retained synthetic canonical rows with the existing Report generator."""

from dataclasses import dataclass, field
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

from pypdf import PdfReader

from book_builder.make_report import generate_make_report


@dataclass(frozen=True)
class RenderedReport:
    content: bytes = field(repr=False)
    sha256: str
    size: int
    pages: int


def render_report(capture: dict) -> RenderedReport:
    """Pure document work; job ownership and publication are separate concerns."""
    if (
        capture.get("mode") != "canonical"
        or capture.get("authoritative_path") != "canonical"
        or capture.get("writes_permitted") is not False
        or not capture.get("items")
    ):
        raise ValueError("Canonical Report capture required")
    revision = capture["policy_revision"]
    days = capture["classification_default_days"]
    metadata = {
        "snapshot_id": capture["snapshot_id"],
        "as_of_date": capture["as_of_date"],
        "policy_version": f"{capture['policy_version']}; classification revision {revision}; "
        f"PILOT_FAB {days} days; source {capture['source_generation']}",
    }
    with TemporaryDirectory(prefix="pcmrp-pilot-report-") as directory:
        path = Path(
            generate_make_report(
                [],
                [f"Synthetic trial - Revision {revision}, PILOT_FAB {days} days"],
                directory,
                output_filename="report.pdf",
                production_order_items=capture["items"],
                planning_metadata=metadata,
            )
        )
        if not 1 <= path.stat().st_size <= 1024 * 1024:
            raise ValueError("Pilot Report exceeds its artifact bound")
        content = path.read_bytes()
    pdf = PdfReader(BytesIO(content), strict=True)
    pages = len(pdf.pages)
    if not 1 <= pages <= 4:
        raise ValueError("Pilot Report exceeds its page bound")
    return RenderedReport(content, sha256(content).hexdigest(), len(content), pages)
