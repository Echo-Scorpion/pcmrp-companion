"""Authenticated physical checks. No native observation, continuation or submission."""

from typing import Literal
from uuid import UUID

from book_builder.bridge_assertions import Rejected

from .admission import CONTRACT
from .api_contract import ContextChanged, DocumentNotFound, ServiceContext, parse_body
from .binder_checks import BinderFinding, BinderHistory, BinderTarget, Count, Index
from .policy_values import Model
from .report_artifacts import ReportOriginalUnavailable
from .store import Forbidden, StoreConflict


class BinderQuery(Model):
    target: BinderTarget
    before: Index | None


class BinderRecord(Model):
    target: BinderTarget
    expected_revision: Count
    check: BinderFinding


class BinderResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    history: BinderHistory


BINDER_ROUTES = (
    ("/operations/binder-history", "readBinderHistory", BinderQuery, BinderResponse),
    ("/operations/binder-check", "recordBinderCheck", BinderRecord, BinderResponse),
)


def execute_binder(reports, actor, context, request):
    query = parse_body(request.body, BinderRecord if request.path == "/operations/binder-check" else BinderQuery)
    if query.target.expected_context != context:
        raise ContextChanged
    if not query.target.device_id.int or not query.target.group_id.int:
        raise Rejected("request_json")
    if reports is None:
        raise StoreConflict("Document runtime unavailable")
    try:
        with reports.binder_ledger(actor, query.target) as ledger:
            if isinstance(query, BinderRecord):
                try:
                    history = ledger.record(UUID(request.command_id), query.expected_revision, query.check)
                except StoreConflict:
                    raise
                except ValueError as error:
                    raise Rejected("request_json") from error
            else:
                history = ledger.read(query.before)
    except (KeyError, ReportOriginalUnavailable) as error:
        raise DocumentNotFound from error
    except (Forbidden, Rejected, StoreConflict):
        raise
    except (ValueError, OSError) as error:
        raise StoreConflict("Check history unavailable") from error
    return 200, BinderResponse(contract=CONTRACT, context=context, history=history).model_dump(mode="json")
