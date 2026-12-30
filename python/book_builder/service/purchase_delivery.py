"""Bounded purchasing transport. Only a separately qualified practice writer can post.

A conflict or unavailable result from apply means the writer made no change.
If the writer may have committed, the only safe next action is verify, never apply.
"""

import hashlib
import json
import re
import subprocess
from uuid import UUID

from book_builder.pilot.enrollment_files import read_bytes, unique_object

from .bom_direct_transport import PROVIDER_SHA256, PracticeWriter, invoke_native, local_path
from .purchase_operations import POSTING_OPERATIONS, RECEIVING, stock_transfer_number

_NUMBER = re.compile(r"[0-9]{6}")
_DIGEST = re.compile(r"[0-9A-Fa-f]{64}")
_BALANCE = re.compile(r"-?[0-9]{1,24}(?:\.[0-9]{1,12})?")
_STOCK_FIELDS = ("ONORDER", "ONHAND", "AREA7QTY", "LASTPOCOST", "COST")

# Only known business guards may leave the native process as explanations.
# Driver errors and exception details may include private paths or raw values.
REFUSALS = {
    "pcmrp_busy": "pc/MRP is using the required records. Let the other edit finish, then review and try again.",
    "received_freight": "Keep the original PO freight. Review any extra charge on the next delivery.",
    "freight_changed": "The freight on this order or its receipts changed. Reconcile both before receiving.",
    "invalid_packing_slip": "Check the packing slip. Use up to 20 printable Windows-1252 characters.",
    "duplicate_packing_slip": "This packing slip is already recorded for this line. Check the Receiver history.",
    "receipt_before_po": "The received date precedes the PO date. Check the date and selected PO.",
    "before_original_receipt": "The inspection date precedes the original receipt. Check the date.",
    "future_receipt": "Check the receipt date. It cannot be in the future.",
    "physical_inventory_cutoff": "Check the receipt date and last physical inventory date with Inventory.",
    "excess_receipt": "Check the quantity against the remaining PO and On Order balances.",
    "fractional_purchase_unit": "Check the quantity against the purchase unit and pack size.",
    "unsupported_payment_terms": "The PO payment terms need review by Purchasing before receiving.",
    "unsupported_delivery_basis": "Ask Purchasing to review the requested and promised delivery dates.",
    "receipt_accounting_activity": "Check the original Receiver with Accounting before making a change.",
    "later_part_receipt": "A newer receipt exists for this part. Review the Receiver history.",
    "later_cost_change": "The stock cost changed after this receipt. Review it with Inventory.",
    "hold_activity_changed": "Inspection stock changed. Reconcile the hold with Inventory.",
    "not_in_inspection": "Check the Receiver and quantity remaining in inspection.",
    "supplier_link_changed": "The supplier item link changed. Review the supplier details before issue.",
    "pcmrp_changed": "The pc/MRP record changed. Reconcile the order and Receiver history.",
    "numbering_changed": "A document number would be reused. Reconcile the pc/MRP copy and its posting history.",
    "invalid_vendor_address": "Review the supplier address in pc/MRP before issuing this order.",
    "unrepresentable_standard_cost": "Check the standard cost and the number of stock units per purchase unit.",
    "unrepresentable_order_balance": "Check the stock conversion and resulting quantity in pc/MRP.",
    "unrepresentable_stock_cost": "Check the quoted price, discount and pack size. The stock cost must be exact.",
}


def needs_purchase_refresh(status, answer):
    """Wake the source reader, never retry a buyer's submission."""
    if status != 200:
        return status == 409 and answer.get("error") == "source_unverified"
    history = answer.get("order", {}).get("history", ())
    return bool(history) and history[0].get("action") in (*POSTING_OPERATIONS, "source_unverified")


def _result(status):
    return {"status": status, "po_number": None, "evidence": {}}


def _complete(evidence, line_count):
    if not isinstance(evidence, dict):
        return False
    for key in ("po_sha256", "receiver_sha256", "approved_document_sha256"):
        value = evidence.get(key)
        if not isinstance(value, str) or not _DIGEST.fullmatch(value):
            return False
    balances = evidence.get("balances")
    if not isinstance(balances, dict) or line_count > 25:
        return False
    for index in range(1, max(1, line_count) + 1):
        for field in _STOCK_FIELDS:
            value = balances.get(f"{index}_{field}")
            if not isinstance(value, str) or not _BALANCE.fullmatch(value):
                return False
    return True


def freight_matches(intent, evidence):
    allocation = intent.get("freight_allocation")
    return allocation is None or (
        isinstance(allocation, dict)
        and isinstance(allocation.get("charge"), str)
        and evidence.get("freight_charged") == allocation["charge"]
    )


def _reply(native, intent, mode):
    if not isinstance(native, dict) or native.get("operation_id") != intent["operation_id"]:
        return _result("unknown")
    operation = intent["operation"]
    status = native.get("status")
    if status in ("conflict", "unavailable"):
        result = _result("unknown" if mode == "verify" else status)
        reason = native.get("reason")
        if result["status"] == "conflict" and isinstance(reason, str) and reason in REFUSALS:
            result["reason"] = reason
        return result
    evidence = native.get("evidence")
    po = native.get("po_number")
    if (
        status != "verified"
        or not _complete(evidence, len(intent.get("lines") or ()))
        or not isinstance(po, str)
        or not _NUMBER.fullmatch(po)
        or (operation != "issue_po" and po != intent.get("po_number"))
    ):
        return _result("unknown")
    result = {"status": status, "po_number": po, "evidence": evidence}
    if operation in RECEIVING:
        if not freight_matches(intent, evidence):
            return _result("unknown")
        receiver = native.get("receiver_number")
        if not isinstance(receiver, str) or not _NUMBER.fullmatch(receiver):
            return _result("unknown")
        if operation != "receive_po" and receiver != (intent.get("receipt") or {}).get("receiver_number"):
            return _result("unknown")
        result["receiver_number"] = receiver
        if operation == "accept_receipt" and stock_transfer_number(evidence.get("transfer_number")) is None:
            return _result("unknown")
        if operation == "reject_receipt":
            debit = evidence.get("debit_number")
            if not isinstance(debit, str) or not _NUMBER.fullmatch(debit) or debit == receiver:
                return _result("unknown")
    return result


class _PracticeDelivery:
    def __init__(self, writer):
        self._writer = writer

    def enabled_operations(self):
        writer = self._writer
        if type(writer) is not PracticeWriter or not writer.admitted():
            return frozenset()
        try:
            path = local_path(writer.enrollment / "purchase-release-practice.json", file=True)
            config = json.loads(read_bytes(path, 4096), object_pairs_hook=unique_object)
            if (
                set(config)
                != {"schema", "instance_id", "source_instance_id", "target_id", "writer_sha256", "operations"}
                or config["schema"] != "companion-purchase-release-practice-1"
                or config["instance_id"] != writer.service_id
                or config["source_instance_id"] != writer.source_id
                or config["target_id"] != writer.target_id
                or not isinstance(config["operations"], list)
                or not POSTING_OPERATIONS.issuperset(config["operations"])
            ):
                return frozenset()
            directory = writer.enrollment / "purchase-writer"
            marker = local_path(writer.data / ".purchase-practice", file=True)
            if read_bytes(marker, 36) != writer.target_id.encode("ascii"):
                return frozenset()
            if not local_path(writer.enrollment / "purchase-writer-journal").is_dir():
                return frozenset()
            for name, digest in (
                ("Pcmrp.PurchaseWriter.exe", config["writer_sha256"]),
                ("vfpoledb.dll", PROVIDER_SHA256),
            ):
                with local_path(directory / name, file=True).open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest().upper() != digest:
                        return frozenset()
            return frozenset(config["operations"])
        except (OSError, ValueError, KeyError, TypeError):
            return frozenset()

    def available(self):
        return bool(self.enabled_operations())

    def supports(self, operation):
        return isinstance(operation, str) and operation in POSTING_OPERATIONS and operation in self.enabled_operations()

    def deliver(self, intent):
        return self._send("apply", intent)

    def verify(self, intent):
        return self._send("verify", intent)

    def read_freight(self, intent):
        """Request an exact readback, with no permission to post even on an older helper."""
        if intent.get("operation") != "receive_po":
            return None
        result = self._send("verify", intent, read_freight=True)
        if result["status"] != "verified":
            return None
        return result["evidence"].get("receiver_freight")

    def _send(self, mode, intent, *, read_freight=False):
        operation = intent.get("operation") if isinstance(intent, dict) else None
        if not self.supports(operation):
            return _result("unknown" if mode == "verify" else "unavailable")
        try:
            operation_id = intent.get("operation_id")
            if (
                not isinstance(operation_id, str)
                or not UUID(operation_id).int
                or str(UUID(operation_id)) != operation_id
            ):
                return _result("conflict")
        except ValueError:
            return _result("conflict")
        writer = self._writer
        # Version the verb, not just the intent. Prior readers ignore new JSON
        # fields, but reject an unknown verb before opening any native tables.
        allocated = mode == "apply" and intent.get("freight_allocation") is not None
        envelope = {
            "operation_id": operation_id,
            "mode": "apply_allocated_receipt" if allocated else mode,
            "target_id": writer.target_id,
            "intent": intent,
        }
        if read_freight:
            envelope["read_freight"] = True
        try:
            reply = invoke_native(
                writer.enrollment / "purchase-writer" / "Pcmrp.PurchaseWriter.exe",
                ["--data", str(writer.data), "--journal", str(writer.enrollment / "purchase-writer-journal")],
                envelope,
            )
        except (OSError, subprocess.SubprocessError, TypeError, ValueError):
            return _result("unknown")
        return _reply(reply, intent, mode)


def posting_destination(delivery, operations):
    """Use the same admitted operations as this response, without opening the writer again."""
    if type(delivery) is not _PracticeDelivery:
        return "unverified"
    if type(delivery._writer) is PracticeWriter:
        return "practice" if operations else "unverified"
    # A shared host can have an Engineering writer. It grants no Purchasing access.
    return "unverified" if operations else "approval_only"


def for_practice(writer):
    """Bind only the dedicated practice enrollment. Shared services have no writer."""
    return _PracticeDelivery(writer)


_disabled = for_practice(None)
enabled_operations = _disabled.enabled_operations
available = _disabled.available
supports = _disabled.supports
deliver = _disabled.deliver
verify = _disabled.verify
