"""Use the full reviewed commitment. Unknown charges and other currencies need unrestricted approval."""

from decimal import Decimal, localcontext
from typing import Annotated

from pydantic import Field, model_validator

from .policy_values import Model
from .purchase_values import PurchaseConflict
from .store import Forbidden


class PurchaseLimit(Model):
    amount: Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,13})(\.[0-9]{1,2})?$")]
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]

    @model_validator(mode="after")
    def positive(self):
        if Decimal(self.amount) <= 0:
            raise ValueError("Use a positive approval limit or revoke the approval grant")
        return self


def limit_from(row):
    if row["purchase_limit_amount"] is None:
        return None
    return PurchaseLimit(currency=row["purchase_limit_currency"], amount=format(row["purchase_limit_amount"], "f"))


def save_access(connection, values, *, change=False, limit=None, prepare=None):
    """All grants and any changed limit share one access revision and one manager validation."""
    return connection.execute(
        "SELECT companion_service.save_employee(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) AS revision",
        (*values, change, limit.currency if limit else None, Decimal(limit.amount) if limit else None, prepare),
    ).fetchone()["revision"]


def amount_problem(limit, document, extra):
    if not limit:
        return None
    if limit.currency != document.currency:
        return "approval_currency"
    if document.delivered_total is None or document.freight_review:
        return "approval_total_unknown"
    # Keep the quote basket's precision. Even adding zero under the default
    # context can round an above-limit delivery down to the approval ceiling.
    with localcontext() as ctx:
        ctx.prec = 60
        if Decimal(document.delivered_total) + extra > Decimal(limit.amount):
            return "above_approval_limit"
    return None


def verified_fees(connection, order_id):
    # Count only verified fees, once per receipt. A pending or interrupted
    # attempt is not another approval against this PO.
    return connection.execute(
        """SELECT COALESCE(sum((intent#>>'{freight_allocation,extra}')::numeric), 0) AS fees
               FROM companion_service.purchase_revisions WHERE order_id=%s
               AND action='receive_po' AND evidence->>'status'='verified'""",
        (order_id,),
    ).fetchone()["fees"]


def enforce_amount(connection, actor, document, *, order_id=None, extra="0"):
    row = connection.execute(
        "SELECT purchase_limit_currency,purchase_limit_amount FROM companion_service.principals WHERE sid=%s",
        (actor.sid,),
    ).fetchone()
    if not row:
        raise Forbidden("Unknown approver")
    limit = limit_from(row)
    if limit:
        fees = verified_fees(connection, order_id) if order_id is not None else Decimal(0)
        problem = amount_problem(limit, document, fees + Decimal(extra))
        if problem:
            raise PurchaseConflict(problem)
