"""Inventory operations over the existing bounded private HTTPS/SSE owner."""

from psycopg_pool import PoolTimeout, TooManyRequests
from pydantic import ValidationError

from book_builder.bounded_http import COMPANION_SHORT_SLOTS, COMPANION_SHORT_WAITERS, Backend
from book_builder.production_catalog import PartNotFound
from pcmrp.source_capture import CaptureError

from .admission import MAX_BODY_BYTES, PLANNING_ROUTES, ServiceRequest
from .api import ContextChanged, EventNotice, InventoryOperations, ReportNotFound
from .inventory import InventoryCapacity
from .library import LibraryCapacity
from .library_resources import LibraryError
from .report_jobs import ReportCapacity
from .store import Forbidden, StoreConflict


class InventoryBackend(Backend):
    def __init__(self, operations: InventoryOperations, authority: str):
        # Full retained policy is at most 16 MiB before its bounded metadata.
        super().__init__(
            operations,
            authority,
            request_type=ServiceRequest,
            max_body_bytes=MAX_BODY_BYTES,
            max_response_bytes=17 * 1024 * 1024,
            file_routes=frozenset(
                {"/reports/pdf-content", "/work-orders/pdf-content", "/books/pdf-content", "/documents/content"}
            ),
            sign_in_route="/auth/sign-in",
            interactive_slots=COMPANION_SHORT_SLOTS,
            queued_requests=COMPANION_SHORT_WAITERS,
            planning_routes=PLANNING_ROUTES,
        )

    def failure(self, error):
        if isinstance(error, Forbidden):
            return 403, "forbidden"
        if isinstance(error, (InventoryCapacity, LibraryCapacity, ReportCapacity, TooManyRequests, PoolTimeout)):
            return 503, "capacity"
        if isinstance(error, ContextChanged):
            return 409, "context_changed"
        if isinstance(error, (PartNotFound, ReportNotFound)):
            return 404, "not_found"
        if isinstance(error, (StoreConflict, CaptureError, LibraryError, ValidationError)):
            return 503, "unavailable"
        return super().failure(error)

    def read_events(self, actor, cursor):
        return self._operations.event_batch(actor, after=cursor)

    def authorize_stream(self, actor):
        self._operations.events.authorize(actor)

    def event_frames(self, batch):
        if batch.resync:
            yield "resync", batch, batch.cursor
        else:
            for event in batch.events:
                yield (
                    event.kind,
                    EventNotice(contract=batch.contract, context=batch.context, **event.model_dump()),
                    event.cursor,
                )
