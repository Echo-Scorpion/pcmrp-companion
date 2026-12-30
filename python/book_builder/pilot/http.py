"""Named pilot behavior over the shared bounded private HTTPS transport."""

from book_builder.bounded_http import Backend

from .admission import MAX_BODY_BYTES, BoundRequest
from .api import ArtifactUnavailable, ChangeNotice, ContextChanged, PolicyOperations, PolicyView, ResyncNotice
from .policy import Forbidden, InvalidRequest
from .report import RenderedReport
from .report_jobs import ReportBusy, ReportConflict
from .schema import InstanceMismatch


class PolicyBackend(Backend):
    def __init__(self, operations: PolicyOperations, authority: str):
        super().__init__(
            operations, authority, request_type=BoundRequest, max_body_bytes=MAX_BODY_BYTES, max_response_bytes=8192
        )

    def encode(self, response):
        if not isinstance(response, RenderedReport):
            return super().encode(response)
        if not 1 <= len(response.content) <= 1048576:
            raise ArtifactUnavailable
        return response.content, self._headers(b"application/pdf") + [
            (b"content-length", str(response.size).encode()),
            (b"x-pcmrp-artifact-sha256", response.sha256.encode()),
            (b"x-pcmrp-artifact-pages", str(response.pages).encode()),
        ]

    def failure(self, error):
        if isinstance(error, Forbidden):
            return 403, "forbidden"
        if isinstance(error, ReportBusy):
            return 503, "capacity"
        if isinstance(error, ReportConflict):
            return 409, error.code
        if isinstance(error, ContextChanged):
            return 409, "context_changed"
        if isinstance(error, KeyError):
            return 404, "not_found"
        if isinstance(error, InvalidRequest):
            return 400, "invalid"
        if isinstance(error, (InstanceMismatch, ArtifactUnavailable)):
            return 503, "unavailable"
        return super().failure(error)

    def read_events(self, actor, cursor):
        return self._operations.policy.events(actor, after=cursor)

    def authorize_stream(self, actor):
        self._operations.policy.read(actor)

    def event_frames(self, batch):
        if batch.resync:
            yield "resync", ResyncNotice(policy=PolicyView.of(batch.policy)), batch.policy.cursor
        else:
            for event in batch.events:
                yield (
                    "policy_changed",
                    ChangeNotice(cursor=str(event.cursor), revision=str(event.revision)),
                    event.cursor,
                )
