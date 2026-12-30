"""Shared closed values for Production cards, procedures and training."""

import base64
import io
import json
from datetime import date
from functools import lru_cache
from typing import Annotated, Literal

from PIL import Image
from pydantic import AfterValidator, Field, StringConstraints, model_validator
from reportlab.graphics.barcode.qrencoder import QRCode, QRErrorCorrectLevel

from .api_contract import Cursor, Revision, ServiceContext
from .policy_values import Model

LeanErrorCode = Literal[
    "stale_lean",
    "lean_transition",
    "lean_open_pull",
    "kanban_pending",
    "kanban_review",
    "kanban_policy",
    "kanban_patch",
    "kanban_supply",
    "kanban_quantity",
    "kanban_assigned",
    "lean_not_approved",
    "lean_reviewed",
    "lean_check",
    "lean_hold",
    "lean_operation",
    "lean_skill_date",
    "lean_skill_retraining",
    "lean_skill_identity",
    "lean_missing",
    "sop_media",
    "sop_media_limit",
    "sop_approver",
    "sop_owner",
    "sop_tags",
    "sop_unassigned",
    "sop_assignee",
    "sop_route",
    "sop_site",
    "sop_transfer",
    "sop_order_conflict",
    "sop_author",
    "sop_author_only",
    "sop_team",
    "sop_stage",
    "sop_link",
    "sop_start",
    "sop_pair",
    "sop_capture",
    "sop_output",
    "sop_access_changed",
    "sop_members",
    "sop_print",
    "sop_insights_narrow",
    "sop_feedback_disabled",
    "sop_feedback_settings",
    "sop_post_disabled",
    "sop_copy_install",
    "sop_copy_pdf",
    "sop_copy_busy",
    "sop_copy_changed",
    "task_changed",
    "task_duplicate",
    "task_early",
    "task_employee",
    "task_alerts_unavailable",
    "task_calendar",
    "task_revision",
    "task_evidence",
    "skills_link",
    "skills_account",
    "skills_archived",
    "skills_observation",
    "skills_matrix_changed",
    "skills_open_course",
    "skills_changed",
    "skills_revision",
    "skills_preview",
    "skills_date",
    "skills_self",
    "skills_narrow",
    "skills_locked",
    "skills_evidence",
    "skills_answers",
    "skills_file",
    "skills_install",
]


class LeanConflict(ValueError):
    """Return a recoverable conflict after rolling the whole command back."""


def _plain(value: str):
    if not value.isprintable():
        raise ValueError("Use printable text")
    return value


def _paragraph(value: str):
    if any(not ch.isprintable() and ch not in ("\r", "\n", "\t") for ch in value):
        raise ValueError("Use printable text")
    return value


LeanId = Annotated[str, Field(pattern=r"^[A-Z0-9][A-Z0-9._-]{0,30}$")]
LeanLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=96), AfterValidator(_plain)
]
LeanText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1200), AfterValidator(_paragraph)
]
LeanDate = Annotated[date, Field(ge=date(1900, 1, 1))]
LeanUnit = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12), AfterValidator(_plain)]
LeanQuantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$")]
LeanGrid = tuple[Annotated[str, Field(pattern="^[01]{21,57}$")], ...]
LeanOffset = Annotated[int, Field(ge=0, le=2_147_483_647)]
LeanSearch = Annotated[str, StringConstraints(strip_whitespace=True, max_length=96), AfterValidator(_plain)]
LeanBytes = Annotated[str, Field(min_length=4, max_length=160_000)]


def checked_image(data: str, mime: str):
    """Only small, decodable embedded photos. Never resolve a client path or URL."""
    raw = base64.b64decode(data, validate=True)
    try:
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG")) as image:
            if Image.MIME[image.format] != mime or max(image.size) > 1600 or getattr(image, "n_frames", 1) != 1:
                raise ValueError("Expected a single small photo of the indicated format")
            image.load()
    except (OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ValueError("Invalid photo") from error


class LeanPhoto(Model):
    mime: Literal["image/jpeg", "image/png"]
    data: LeanBytes
    alt: LeanLabel

    def model_post_init(self, __context):
        checked_image(self.data, self.mime)


@lru_cache(maxsize=256)
def scan_grid(payload: str) -> LeanGrid:
    """The UI adds a four-module white margin. The code contains a lookup key only."""
    return uncached_grid(payload)


def uncached_grid(payload: str) -> LeanGrid:
    """Do not retain private training credentials in the general label cache."""
    code = QRCode(None, QRErrorCorrectLevel.M)
    code.addData(payload)
    code.make()
    return tuple("".join("1" if cell else "0" for cell in line) for line in code.modules)


class LeanBody(Model):
    expected_context: ServiceContext


class LeanQuery(LeanBody):
    search: LeanSearch = ""
    offset: LeanOffset = 0


class LeanResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext


class LeanVersion(Model):
    key: LeanId
    version: Revision


class LeanCardResult(Model):
    key: LeanId
    previous: Revision
    version: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    submission: Revision | None = Field(default=None, exclude_if=lambda value: value is None)


class LeanReceipt(LeanResponse):
    outcome: Literal[
        "saved",
        "labels_confirmed",
        "kanban_submitted",
        "kanban_approved",
        "kanban_returned",
        "kanban_withdrawn",
        "kanban_queued",
        "kanban_unqueued",
        "kanban_printed",
        "kanban_configured",
        "sop_configured",
        "sop_issued",
        "sop_placed",
        "sop_withdrawn",
        "existing",
        "requested",
        "reordered",
        "refilled",
        "partly_refilled",
        "cancelled",
        "draft",
        "approved",
        "reviewing",
        "returned",
        "recorded",
        "held",
        "resolved",
        "assessed",
    ]
    revision: Cursor
    reference: str
    # Existing receipts and all other commands retain their original shape.
    card_results: tuple[LeanCardResult, ...] = Field(default=(), max_length=100, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def exact_cards(self):
        rows = self.card_results
        if not rows:
            return self
        if len({row.key for row in rows}) != len(rows):
            raise ValueError("Repeated card in receipt")
        if self.outcome == "saved":
            if any(row.submission or row.version != str(int(row.previous) + 1) for row in rows):
                raise ValueError("Unexpected card version")
        elif self.outcome == "kanban_submitted":
            if any(row.version or not row.submission for row in rows) or len({row.submission for row in rows}) != len(
                rows
            ):
                raise ValueError("Unexpected card submission")
        else:
            raise ValueError("Unexpected card results")
        if len(rows) == 1:
            expected = rows[0].key, rows[0].version or rows[0].submission
        else:
            expected = str(len(rows)), "0"
        if (self.reference, self.revision) != expected:
            raise ValueError("Card receipt does not match the batch")
        return self


def stored(model, value):
    """JSON mode keeps strict tuples and dates consistent with the request boundary."""
    return model.model_validate_json(json.dumps(value))
