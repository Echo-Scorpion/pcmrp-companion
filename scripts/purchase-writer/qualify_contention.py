"""Hold a real, separate FoxPro work area while qualifying a detached purchasing writer."""

import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import qualify as q

HERE = Path(__file__).resolve().parent


def compile_peer(target):
    provider = q.local_path(q.BIN.with_name("vfpoledb.dll"), file=True)
    if q.digest(provider) != q.PROVIDER_SHA256:
        raise RuntimeError("Check the qualified FoxPro provider")
    destination = target / "peer"
    destination.mkdir()
    q.local_path(destination)
    shutil.copyfile(provider, destination / provider.name)
    if q.digest(destination / provider.name) != q.PROVIDER_SHA256:
        raise RuntimeError("Peer provider changed")
    compiler = (
        Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework/v4.0.30319/csc.exe"
    )
    peer = destination / "DetachedPeer.exe"
    subprocess.run(
        [
            str(compiler),
            "/nologo",
            "/target:exe",
            "/platform:x86",
            "/r:System.Data.dll",
            f"/win32manifest:{HERE / 'app.manifest'}",
            f"/out:{peer}",
            str(HERE / "tests/DetachedPeer.cs"),
        ],
        check=True,
        cwd=destination,
        timeout=55,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    return q.local_path(peer, file=True)


@contextmanager
def work_area(peer, target_id, table, mode, *, position=1):
    """The peer owns only its native session. Closing stdin releases it even if the client exits."""
    if q.digest(peer.with_name("vfpoledb.dll")) != q.PROVIDER_SHA256:
        raise RuntimeError("Peer provider changed")
    with (
        subprocess.Popen(
            [str(peer), peer.parent.parent.name, target_id, table, mode, str(position)],
            cwd=peer.parent,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            creationflags=subprocess.CREATE_NO_WINDOW,
        ) as child,
        ThreadPoolExecutor(max_workers=1) as reader,
    ):
        try:
            if (
                reader.submit(child.stdout.readline).result(timeout=45).strip()
                != "held"
            ):
                raise RuntimeError(f"Failed to establish {table} {mode} work area")
            yield
            assert child.poll() is None, "Peer closed early"
        finally:
            child.stdin.close()
            try:
                child.wait(12)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(12)
                raise
        assert child.returncode == 0


def snapshot(run):
    files = {member: q.digest(run.data / member) for member in q.MEMBERS}
    files.update(
        {p.name: q.digest(p) for p in run.journal.iterdir() if p.name != "writer.lock"}
    )
    return files


def refusal(run, peer, table, mode, intent, *, has_prior_evidence=False):
    before = snapshot(run)
    position = 1
    if table == "partmast" and mode == "record":
        # FoxPro counts deleted records in physical positions. Lock the exact
        # part on the approved order, never just the first row in the company.
        (position,) = [
            i
            for i, row in q.numbered_rows(run.data, table, "PARTNO")
            if row["PARTNO"] == run.parts[0]["PARTNO"]
        ]
    with work_area(peer, run.target_id, table, mode, position=position):
        reply = run.command(intent, expected=None)
        assert (reply["status"], reply.get("reason")) == (
            "unknown" if has_prior_evidence else "conflict",
            "pcmrp_busy",
        ), (table, mode, reply["status"], reply.get("reason"))
        check = run.command(intent, "verify", expected="unknown")
        assert check["reason"] == (
            "pcmrp_busy" if has_prior_evidence else "no_evidence"
        )
    assert before == snapshot(run), (table, mode, "changed while busy")
    print(
        "Verified busy result and no effects",
        table,
        mode,
        "previous evidence" if has_prior_evidence else "new",
        flush=True,
    )


def next_document(data, table, field):
    # Scan the physical records independently of the writer and its indexes.
    # Deleted documents still reserve their original numbers.
    highest = max(r[field] for r in q.rows(data, table, field, include_deleted=True))
    assert len(highest) == 6 and highest.isascii() and highest.isdigit()
    assert int(highest) < 999999
    return f"{int(highest) + 1:06d}"


def check_approved_lines(run, po):
    fields = "PONO PARTNO ACCOUNTNO COST ONORDER QTYREC UNIT TERMS"
    saved = [row for row in q.rows(run.data, "purchase", fields) if row["PONO"] == po]
    assert len(saved) == len(run.issue["lines"])
    for line in run.issue["lines"]:
        (row,) = [r for r in saved if r["PARTNO"] == line["part_number"]]
        assert row["ACCOUNTNO"] == run.issue["supplier_id"]
        assert (
            row["UNIT"] == line["purchase_unit"] and row["TERMS"] == run.issue["terms"]
        )
        assert q.quantity(row, "COST") == Decimal(line["price"])
        assert q.quantity(row, "ONORDER") == Decimal(line["purchase_quantity"])
        assert q.quantity(row, "QTYREC") == 0


def exercise(target):
    peer = compile_peer(target)
    run = q.session(target)
    order = run.issue
    line = order["lines"][0]
    source = run.parts[0]
    number = line["part_number"]

    def assert_stock(on_order, on_hand):
        current = next(
            row
            for row in q.rows(run.data, "partmast", "PARTNO ONHAND ONORDER")
            if row["PARTNO"] == number
        )
        assert (
            q.quantity(current, "ONORDER") == q.quantity(source, "ONORDER") + on_order
        )
        assert q.quantity(current, "ONHAND") == q.quantity(source, "ONHAND") + on_hand

    assert_stock(0, 0)
    next_po = next_document(run.data, "purchase", "PONO")
    next_receiver = next_document(run.data, "receive", "RECEIVENO")
    refusal(run, peer, "partmast", "record", order)
    assert_stock(0, 0)
    # The first read reproduces the exclusive-open regression. Check the other party
    # is still connected when both the commit and the independent readback finish.
    with work_area(peer, run.target_id, "reference", "read"):
        answer = run.command(order)
        po = answer["po_number"]
        assert po == next_po
        assert run.command(order, "verify") == answer
        assert run.command(order) == answer
        assert_stock(10, 0)
        check_approved_lines(run, po)
    print(
        "Shared part, supplier and catalog reads during issue, verification and replay passed",
        flush=True,
    )
    refusal(run, peer, "partmast", "record", order, has_prior_evidence=True)
    assert run.command(order, "verify") == answer

    receipt = {
        **order,
        "operation_id": str(uuid4()),
        "previous_operation_id": order["operation_id"],
        "operation": "receive_po",
        "revision": "4",
        "po_number": po,
        "freight_allocation": {"assigned": "0.00", "charge": "0.00"},
        "receipt": {
            "line_id": line["line_id"],
            "stock_quantity": "1",
            "packing_slip": "DETACHED-BUSY",
            "area": "Stores",
            "received_date": run.today,
        },
    }
    # This second workstation has the same approved basis but its message arrives
    # after the first receiver has committed. A busy result cannot reserve stock.
    late = {
        **receipt,
        "operation_id": str(uuid4()),
        "receipt": {**receipt["receipt"], "packing_slip": "DETACHED-LATE"},
    }
    refusal(run, peer, "partmast", "record", late)
    for table, mode in [
        ("partmast", "record"),
        ("partvend", "table"),
        ("addrbook", "record"),
        ("partmast", "exclusive"),
        ("purchase", "read"),
        ("stocktra", "read"),
        ("receive", "read"),
    ]:
        refusal(run, peer, table, mode, receipt)
    assert_stock(10, 0)
    assert not any(r["PONO"] == po for r in q.rows(run.data, "receive", "PONO"))
    with work_area(peer, run.target_id, "reference", "read"):
        # Two valid delivery commands reach separate writer processes against
        # the same last verified order. Only one can use that predecessor.
        other = {
            **receipt,
            "operation_id": str(uuid4()),
            "receipt": {**receipt["receipt"], "packing_slip": "DETACHED-RACE"},
        }
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(run.adapter.deliver, (receipt, other)))
        (winner,) = [i for i, r in enumerate(results) if r["status"] == "verified"]
        assert results[1 - winner]["status"] in ("conflict", "unknown")
        received = results[winner]
        receipt, lost = (other, receipt) if winner else (receipt, other)
        assert run.adapter.verify(lost)["status"] == "unknown"
        assert received["receiver_number"] == next_receiver
        assert run.adapter.verify(receipt) == received
        assert_stock(9, 1)
    refusal(run, peer, "receive", "read", receipt, has_prior_evidence=True)
    # Recreate loss of the post-commit reply by moving only the disposable
    # evidence back to the prepared state. A busy read must preserve that state.
    done = q.local_path(
        run.journal / (receipt["operation_id"] + ".verified"), file=True
    )
    pending = done.with_suffix(".pending")
    assert not pending.exists() and done.parent == run.journal
    done.rename(pending)
    refusal(run, peer, "partmast", "table", receipt, has_prior_evidence=True)
    assert pending.exists() and not done.exists()
    assert run.adapter.verify(receipt) == received
    assert done.exists() and not pending.exists()
    assert run.adapter.deliver(receipt) == received
    before = snapshot(run)
    assert run.command(late, expected="conflict")["reason"] == "stale_predecessor"
    assert snapshot(run) == before
    print(
        "A pending post stayed recoverable during contention. Delayed approval refused.",
        flush=True,
    )
    assert_stock(9, 1)
    docs = [
        r
        for r in q.rows(run.data, "receive", "PONO RECEIVENO QTYREC PACKLIST")
        if r["PONO"] == po
    ]
    assert len(docs) == 1 and docs[0]["RECEIVENO"] == received["receiver_number"]
    assert q.quantity(docs[0], "QTYREC") == 1
    assert docs[0]["PACKLIST"] == receipt["receipt"]["packing_slip"]
    q.check_planning(
        run.data,
        po,
        {
            row["PARTNO"]: Decimal(9 if row["PARTNO"] == number else 10)
            for row in run.parts
        },
    )
    assert len(list(run.journal.glob("*.verified"))) == 2 and not list(
        run.journal.glob("*.pending")
    )
    print(
        "Retry after release, exact stock and PO effects, one receiver and Planning readback passed",
        flush=True,
    )


def run():
    q.qualify_isolated(exercise)


if __name__ == "__main__":
    run()
