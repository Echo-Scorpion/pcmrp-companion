"""Run one PO revision rehearsal on a new, disposable qualification copy only."""

import hashlib
import mmap
import shutil
import sys
import tempfile
from contextlib import ExitStack
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import qualify as q
from order_revisions import Change, check_revisions
from receipt_qualification import Capture, Event, Line
from receipt_tables import TABLES


def _images(stack, data, *, freeze=False):
    # Preserve the issued state until the Receiver number is known. All later
    # views close before the next writer invocation. No new permanent archives.
    images = {}
    for table in sorted(TABLES):
        path = q.local_path(data / (table.lower() + ".dbf"), file=True)
        if freeze:
            stream = stack.enter_context(tempfile.TemporaryFile(dir=data.parent))
            with path.open("rb") as source:
                shutil.copyfileobj(source, stream, 1024 * 1024)
            stream.flush()
        else:
            stream = stack.enter_context(path.open("rb"))
        mapped = stack.enter_context(
            mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ)
        )
        if freeze:
            assert hashlib.sha256(mapped).hexdigest().upper() == q.digest(path)
        images[table] = stack.enter_context(memoryview(mapped))
    return images


def _post(run, intent):
    posted = run.adapter.deliver(intent)
    assert posted["status"] == "verified", (
        intent["operation"],
        posted["status"],
        posted.get("reason"),
    )
    baseline = {key: q.digest(run.data / key) for key in q.MEMBERS}
    assert run.adapter.verify(intent) == posted
    assert run.adapter.deliver(intent) == posted
    assert all(q.digest(run.data / key) == seal for key, seal in baseline.items())
    print(intent["operation"], "verified, retry unchanged", flush=True)
    return posted


def exercise(target):
    run = q.session(target)
    issue, part, ratio = q.pack_order(run.data, run.issue)
    today = date.fromisoformat(run.today)
    requested = today + timedelta(days=3)
    later = today + timedelta(days=10)
    issue["delivery_date"] = requested.isoformat()
    item = issue["lines"][0]
    item["expected_date"] = issue["delivery_date"]
    po = _post(run, issue)["po_number"]
    number = part["PARTNO"]
    (line_id,) = (
        row["ITEMNO"]
        for row in q.rows(run.data, "purchase", "PONO ITEMNO")
        if row["PONO"] == po
    )
    line = Line(
        po,
        line_id,
        number,
        item["stock_unit"],
        item["purchase_unit"],
        ratio,
        Decimal(3),
        Decimal(8),
    )
    changes = (
        Change(later, Decimal(3)),
        Change(later, Decimal(5)),
        Change(later, Decimal(5), close=True),
    )

    def plan(quantity, promised):
        reporting = (today, line_id, requested, promised) if quantity else None
        q.check_planning(
            run.data, po, {number: quantity} if quantity else {}, reporting=reporting
        )

    def next_intent(prior, operation):
        return issue | {
            "operation": operation,
            "po_number": po,
            "revision": str(int(prior["revision"]) + 1),
            "previous_operation_id": prior["operation_id"],
            "operation_id": str(uuid4()),
        }

    def snapshot(stack, index):
        images = _images(stack, run.data, freeze=index == 0)
        return Capture(
            run.target_id,
            f"cut-{index}",
            f"cut-{index - 1}" if index else None,
            datetime.now(UTC),
            images,
        )

    def after_receipt(opening, receipt):
        yield opening
        with ExitStack() as stack:
            yield snapshot(stack, 1)
        prior = receipt
        for index, change in enumerate(changes, 2):
            intent = next_intent(prior, "cancel_po" if change.close else "amend_po")
            intent["delivery_date"] = change.promised.isoformat()
            intent["lines"] = [
                item
                | {
                    "expected_date": change.promised.isoformat(),
                    "purchase_quantity": str(change.ordered),
                    "stock_quantity": str(change.ordered * ratio),
                }
            ]
            assert _post(run, intent)["po_number"] == po
            plan(0 if change.close else (change.ordered - 1) * ratio, change.promised)
            with ExitStack() as stack:
                yield snapshot(stack, index)
            prior = intent

    plan(3 * ratio, requested)
    with ExitStack() as opening:
        issued = snapshot(opening, 0)
        receipt = next_intent(issue, "receive_po") | {
            "receipt": {
                "line_id": item["line_id"],
                "stock_quantity": str(ratio),
                "packing_slip": "REV-1",
                "received_date": run.today,
                "area": "Stores",
                "receiver_number": None,
            },
            "freight_allocation": {"assigned": "0.00", "charge": "8.00"},
        }
        reply = _post(run, receipt)
        assert reply["po_number"] == po
        plan(2 * ratio, requested)
        event = Event(
            "receive_po",
            reply["receiver_number"],
            ratio,
            today,
            "Stores",
            "REV-1",
            Decimal(8),
        )
        cuts = after_receipt(issued, receipt)
        try:
            confirmed = check_revisions(line, event, requested, changes, cuts)
        finally:
            cuts.close()
    assert confirmed == (2 * ratio, 4 * ratio, 0)
    print(
        "Incoming stock units after issue, receipt, reschedule, resize, close:",
        3 * ratio,
        2 * ratio,
        *confirmed,
    )


if __name__ == "__main__":
    if len(sys.argv) != 1 or not __debug__:
        raise RuntimeError("Run without arguments and with assertions enabled")
    q.qualify_isolated(exercise)
