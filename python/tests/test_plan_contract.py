"""Read-only plan evidence and one explicit, retryable Companion command."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, PLANNING_ROUTES, READ_ROUTES, WRITE_ROUTES, ServiceRequest
from book_builder.service.api import openapi


def test_preview_review_and_promise_routes_match_gateway_admission():
    paths = openapi()["paths"]
    for path, operation_id, write in (
        ("/inventory/supply-preview", "previewSupply", False),
        ("/inventory/plan-review", "readPlanReview", False),
        ("/inventory/plan-action", "savePlanAction", True),
        ("/purchase-orders/promise-score", "scorePurchasePromises", False),
    ):
        assert set(paths[path]) == {"post"}
        operation = paths[path]["post"]
        assert operation["operationId"] == operation_id
        headers = {item["name"] for item in operation["parameters"] if item["required"]}
        assert headers == ({"X-PCMRP-Contract", "X-PCMRP-Command-Id"} if write else {"X-PCMRP-Contract"})
        assert (path in READ_ROUTES) != write
        assert (path in WRITE_ROUTES) == write
        assert (path in PLANNING_ROUTES) == (path.startswith("/inventory/") and not write)
        if write:
            conflict = operation["responses"]["409"]["content"]["application/json"]["schema"]
            assert conflict == {"$ref": "#/components/schemas/ErrorResponse"}
        args = ("POST", path, b"{}", "application/json", CONTRACT, "")
        key = str(uuid4())
        ServiceRequest(*args, key if write else "").validate()
        with pytest.raises(Rejected):
            ServiceRequest(*args, "" if write else key).validate()
