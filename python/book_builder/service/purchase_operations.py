"""One operation vocabulary for the public contract, employee grants and the practice writer."""

import re
from typing import Literal, get_args

ReceiptOperation = Literal["receive_po", "accept_receipt", "reject_receipt", "correct_receipt"]
Operation = Literal["issue_po", "amend_po", "cancel_po", ReceiptOperation]

RECEIVING = frozenset(get_args(ReceiptOperation))
POSTING_OPERATIONS = frozenset(get_args(Operation))
TRANSFER_NUMBER = r"^[A-Z][0-9]{5}$"


def permission_for(operation):
    return "receive_purchases" if operation in RECEIVING else "approve_purchases"


def verification_operations(permissions):
    """The queue and its count must agree with the original delivery's required grant."""
    if not permissions.purchasing:
        return []
    return sorted(op for op in POSTING_OPERATIONS if getattr(permissions, permission_for(op)))


def stock_transfer_number(value: object) -> str | None:
    """Keep the exact pc/MRP document identity, including leading zeroes."""
    return value if isinstance(value, str) and re.fullmatch(TRANSFER_NUMBER, value) else None
