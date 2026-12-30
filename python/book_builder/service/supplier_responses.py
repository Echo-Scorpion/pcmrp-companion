"""Debit response quantities are evidence, independent of pickup and financial posting."""

from decimal import Decimal

from .purchase_values import PurchaseConflict


def response_amount(debit, command):
    """Omission means the whole debit for an older client, never an invisible remainder."""
    remaining = Decimal(debit.unanswered_quantity)
    if not remaining or debit.credit:
        raise PurchaseConflict("credit_resolved")
    if any(
        item.resolution == command.credit.resolution
        and item.reference.casefold() == command.credit.reference.casefold()
        for item in debit.responses
    ):
        raise PurchaseConflict("duplicate_response")
    amount = Decimal(command.response_quantity or debit.stock_quantity)
    if amount > remaining or amount * 1000 % 1:
        raise PurchaseConflict("invalid_response_quantity")
    return format(amount.normalize(), "f")


def agreement_due(debit, reference):
    """A delivery discharges exactly the selected agreement on this debit."""
    if debit.credit and debit.credit.resolution == "replacement_agreement" and debit.credit.reference == reference:
        return Decimal(debit.replacement_open_quantity)
    for item in debit.responses:
        if item.resolution == "replacement_agreement" and item.reference == reference:
            linked = sum(
                Decimal(link.stock_quantity)
                for link in debit.replacement_deliveries
                if link.agreement_reference == reference
            )
            return Decimal(item.stock_quantity) - linked
    raise PurchaseConflict("invalid_replacement_delivery")


def allocation_amount(debit, allocation, unassigned):
    """Reconcile both balances at save, even if another PO changed after lookup."""
    amount = Decimal(allocation.stock_quantity)
    available = Decimal(unassigned)
    if Decimal(allocation.expected_unassigned) != available:
        raise PurchaseConflict("changed_allocation")
    if amount * 1000 % 1 or amount > min(available, agreement_due(debit, allocation.reference)):
        raise PurchaseConflict("excess_replacement")
    return format(amount.normalize(), "f")
