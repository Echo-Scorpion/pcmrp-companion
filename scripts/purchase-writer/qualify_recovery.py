"""Interrupt only disposable purchasing helpers on a new private practice company.

The adapter and all verification calls use the ordinary, unmodified build.
No target, path, signal or test fault is accepted from a client.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import qualify as q
from qualify_contention import check_approved_lines, next_document, snapshot

HERE = Path(__file__).resolve().parent
BUILDER = "Build-PracticePurchaseWriter.ps1"
# As in the BOM writer qualification, introduce the interruption only in a private
# source copy, never by adding a test hook to the actual shipping writer.
EXIT = " System.Diagnostics.Process.GetCurrentProcess().Kill(); System.Threading.Thread.Sleep(-1);"
POINTS = {
    "partial": {
        "Posting.cs": "store.Order(Po,item,values,insert);",
        "Receiving.cs": "store.Receipt(Po,item,proof.Receiver,values,true);",
    },
    "prepared": {"Program.cs": "journal.Prepare(proof);"},
    "committed": {"Program.cs": "store.Commit();"},
}


def build_interruption_writer(run, phase):
    target = run.journal.parent
    assert (
        target.parent == q.LAB
        and run.data == target / "PCMRPCompanion/Rehearsals" / q.PRACTICE
    )
    provider = q.local_path(q.BIN.with_name("vfpoledb.dll"), file=True)
    assert q.digest(provider) == q.PROVIDER_SHA256
    work = target / f"qualification-{phase}"
    common, source = work / "bom-writer", work / "purchase-writer"
    common.mkdir(parents=True)
    source.mkdir()
    q.local_path(source)
    for name in ("FileGuards.cs", "WriterModel.cs", "Framework451.ps1"):
        shutil.copyfile(HERE.parent / "bom-writer" / name, common / name)
    for name in (BUILDER, "app.manifest"):
        shutil.copyfile(HERE / name, source / name)
    inserts = dict(POINTS[phase])
    for file in HERE.glob("*.cs"):
        text = file.read_text(encoding="utf-8-sig")
        if file.name == "Program.cs":
            marker = "CheckTarget(data,directory,request);"
            if text.count(marker) != 1:
                raise RuntimeError("Missing practice guard")
            # Even if copied, this executable cannot be used on another rehearsal.
            restriction = f' if(request.target_id!="{run.target_id}") throw new Guard("foreign_rehearsal");'
            text = text.replace(marker, marker + restriction)
        if file.name in inserts:
            code = inserts.pop(file.name)
            if text.count(code) != 1:
                raise RuntimeError(f"Review {phase} interruption site")
            text = text.replace(code, code + EXIT)
        (source / file.name).write_text(text, encoding="utf-8-sig")
    if inserts:
        raise RuntimeError("Incomplete interruption sites")
    out = work / "bin"
    executable = (
        Path(os.environ["SystemRoot"])
        / "System32/WindowsPowerShell/v1.0/powershell.exe"
    )
    build = subprocess.run(
        [
            str(executable),
            "-NoProfile",
            "-NonInteractive",
            "-File",
            str(source / BUILDER),
            "-ProviderDll",
            str(provider),
            "-OutputDirectory",
            str(out),
        ],
        capture_output=True,
        cwd=work,
        # Windows PowerShell must discover its own built-ins (e.g. Get-FileHash)
        # even if this rehearsal was launched from an embedded PowerShell 7 host.
        env={
            key: value
            for key, value in os.environ.items()
            if key.upper() != "PSMODULEPATH"
        },
        timeout=90,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if build.returncode:
        raise RuntimeError(
            f"Interruption build failed {phase}: {(build.stdout + build.stderr)[-1200:]!r}"
        )
    assert q.digest(out / "vfpoledb.dll") == q.PROVIDER_SHA256
    return q.local_path(out / q.BIN.name, file=True)


def stop_during_post(run, exe, intent):
    target = run.journal.parent
    assert target.parent == q.LAB and exe.parent.parent.parent == target
    body = {
        "operation_id": intent["operation_id"],
        "mode": "apply_allocated_receipt"
        if "freight_allocation" in intent
        else "apply",
        "target_id": run.target_id,
        "intent": intent,
    }
    attempt = subprocess.run(
        [str(exe), "--data", str(run.data), "--journal", str(run.journal)],
        input=json.dumps(body, allow_nan=False).encode("ascii"),
        cwd=exe.parent,
        env={**os.environ, "LOCALAPPDATA": str(target)},
        capture_output=True,
        timeout=90,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert attempt.returncode in (-1, 4294967295) and not attempt.stdout, (
        intent["operation"],
        attempt.returncode,
    )


def receipt_for(order, po, today):
    return {
        **order,
        "previous_operation_id": order["operation_id"],
        "operation_id": str(uuid4()),
        "operation": "receive_po",
        "revision": "4",
        "po_number": po,
        "freight_allocation": {"assigned": "0.00", "charge": "0.00"},
        "receipt": {
            "line_id": order["lines"][0]["line_id"],
            "stock_quantity": "2",
            "packing_slip": "STOP-TEST",
            "area": "Stores",
            "received_date": today,
        },
    }


def numbers(run):
    return (
        next_document(run.data, "purchase", "PONO"),
        next_document(run.data, "receive", "RECEIVENO"),
    )


def rollback(run, exe, phase, intent):
    original = snapshot(run)
    number_pair = numbers(run)
    op = intent["operation_id"]
    stop_during_post(run, exe, intent)
    staged = run.journal / (op + ".pending")
    assert staged.exists() == (phase == "prepared")
    changed = [
        name for name in q.MEMBERS if q.digest(run.data / name) != original[name]
    ]
    print(
        intent["operation"],
        phase,
        "file changes before verification",
        changed,
        flush=True,
    )
    result = run.command(intent, "verify", "unknown")
    assert numbers(run) == number_pair
    assert result["reason"] == (
        "no_evidence" if phase == "partial" else "readback_mismatch"
    ), result["reason"]
    assert not staged.exists()
    if phase == "prepared":
        assert (run.journal / (op + ".no-effect")).is_file()
        assert (
            run.command(intent, expected="unknown")["reason"] == "not_committed_review"
        )
    after = snapshot(run)
    assert all(after.get(key) == value for key, value in original.items()), changed
    assert after.keys() - original.keys() == (
        {op + ".no-effect"} if phase == "prepared" else set()
    )
    print(
        intent["operation"],
        phase,
        "exact rollback, no new document or stock",
        flush=True,
    )


def recover(run, binaries, proposed):
    for phase in ("partial", "prepared"):
        rollback(
            run, binaries[phase], phase, {**proposed, "operation_id": str(uuid4())}
        )
    po, receiver = numbers(run)
    history = snapshot(run)
    stop_during_post(run, binaries["committed"], proposed)
    proof = run.journal / (proposed["operation_id"] + ".pending")
    pending = snapshot(run)
    fingerprint = q.digest(proof)
    assert pending.keys() - history.keys() == {proof.name}
    assert all(pending[k] == history[k] for k in history if k not in q.MEMBERS)
    observed = run.adapter.verify(proposed)
    assert observed["status"] == "verified"
    verified = proof.with_suffix(".verified")
    assert not proof.exists() and q.digest(verified) == fingerprint
    pending[verified.name] = pending.pop(proof.name)
    assert snapshot(run) == pending
    if proposed["operation"] == "issue_po":
        assert observed["po_number"] == po
        assert numbers(run) == (f"{int(po) + 1:06d}", receiver)
        check_approved_lines(run, po)
        check_both_parts(run, 0)
    else:
        assert observed["po_number"] == proposed["po_number"]
        assert observed["receiver_number"] == receiver
        assert numbers(run) == (po, f"{int(receiver) + 1:06d}")
        check_both_parts(run, 2)
    assert run.adapter.verify(proposed) == run.adapter.deliver(proposed) == observed
    assert snapshot(run) == pending
    print(proposed["operation"], "commit recovered and replay unchanged", flush=True)
    return observed


def check_both_parts(run, first_received):
    assert len(run.parts) == 2
    quantities = {item["PARTNO"]: [] for item in run.parts}
    for row in q.rows(run.data, "partmast", "PARTNO ONHAND ONORDER"):
        if row["PARTNO"] in quantities:
            quantities[row["PARTNO"]].append(row)
    for source, received in zip(run.parts, (first_received, 0), strict=True):
        (part,) = quantities[source["PARTNO"]]
        assert q.quantity(part, "ONHAND") == q.quantity(source, "ONHAND") + received
        assert (
            q.quantity(part, "ONORDER") == q.quantity(source, "ONORDER") + 10 - received
        )


def restore_member(source, dest):
    """Only populate a new directory. Never overwrite a file during recovery tests."""
    before = q.digest(source)
    with q.local_path(source, file=True).open("rb") as src, dest.open("xb") as out:
        shutil.copyfileobj(src, out, 1024 * 1024)
    assert before == q.digest(dest) == q.digest(source)


def restore_company(run):
    # Restore the company exactly, including its identity. The journal can be
    # from a different point in time even when the company ID is correct.
    assert run.journal.parent.parent == q.local_path(q.LAB)
    assert run.data == run.journal.parent / "PCMRPCompanion/Rehearsals" / q.PRACTICE
    target = q.LAB / uuid4().hex[:12]
    target.mkdir()
    q.local_path(target)
    data = target / "PCMRPCompanion/Rehearsals" / q.PRACTICE
    data.mkdir(parents=True)
    q.local_path(data)
    (target / "purchase-writer-journal").mkdir()
    for name in (*q.MEMBERS, ".purchase-practice"):
        restore_member(run.data / name, data / name)
    # Enrollment sets the worker's profile, so do not leak it to the still
    # running test of the original company.
    with patch.dict(os.environ, LOCALAPPDATA=str(target)):
        restored = q.session(target)
    assert run.target_id == restored.target_id
    return restored


def restore_proofs(source, dest):
    assert source.target_id == dest.target_id
    assert q.local_path(source.journal) != q.local_path(dest.journal)
    for proof in source.journal.iterdir():
        if proof.name == "writer.lock":
            continue
        assert proof.suffix in (".no-effect", ".verified")
        target = dest.journal / proof.name
        if target.exists():
            assert q.digest(target) == q.digest(proof)
        else:
            restore_member(proof, target)


def matched_restore(source, dest, *intents):
    restore_proofs(source, dest)
    before = snapshot(dest)
    assert before == snapshot(source)
    for intent in intents:
        with patch.dict(os.environ, LOCALAPPDATA=str(source.journal.parent)):
            expected = source.adapter.verify(intent)
            assert expected["status"] == "verified"
        with patch.dict(os.environ, LOCALAPPDATA=str(dest.journal.parent)):
            assert (
                dest.adapter.verify(intent) == dest.adapter.deliver(intent) == expected
            )
    assert before == snapshot(dest) == snapshot(source)


def mismatched_restores(run, earlier, receipt):
    issue = run.issue
    later = restore_company(run)
    before = snapshot(later)
    assert later.command(issue, "verify", "unknown")["reason"] == "no_evidence"
    for candidate in (
        issue,
        {**issue, "operation_id": str(uuid4()), "revision": "13", "reference": "NEW"},
        {**issue, "operation_id": str(uuid4()), "order_id": "10"},
    ):
        assert (
            later.command(candidate, expected="unknown")["reason"]
            == "issued_without_history"
        )
    assert snapshot(later) == before
    print("Missing PO history cannot reissue a native order", flush=True)

    # Add a valid but older journal. A missing receipt proof must not let
    # the same goods enter stock a second time.
    restore_proofs(earlier, later)
    before = snapshot(later)
    assert later.command(issue, "verify", "unknown")["reason"] == "restored_or_changed"
    assert later.command(receipt, "verify", "unknown")["reason"] == "no_evidence"
    assert later.command(receipt, expected="conflict")["reason"] == "pcmrp_changed"
    assert snapshot(later) == before
    matched_restore(run, later, issue, receipt)
    print(
        "Older journal blocked a duplicate receipt. Matched recovery verified.",
        flush=True,
    )

    # Reverse the mismatch. A receipt proof must not declare success against
    # a company restored to the instant before the goods arrived.
    restore_proofs(run, earlier)
    before = snapshot(earlier)
    for intent in (issue, receipt):
        for mode in ("verify", "apply"):
            assert (
                earlier.command(intent, mode, "unknown")["reason"]
                == "restored_or_changed"
            )
    assert snapshot(earlier) == before
    print("Older company with newer journal stayed unresolved", flush=True)


def exercise(target):
    run = q.session(target)
    binaries = {phase: build_interruption_writer(run, phase) for phase in POINTS}
    print("Built three target-bound interruption variants", flush=True)
    order = recover(run, binaries, run.issue)
    earlier = restore_company(run)
    matched_restore(run, earlier, run.issue)
    print("Matched PO backup verified", flush=True)
    receipt = receipt_for(run.issue, order["po_number"], run.today)
    received = recover(run, binaries, receipt)
    rows = [
        r
        for r in q.rows(run.data, "receive", "PONO RECEIVENO QTYREC")
        if r["PONO"] == order["po_number"]
    ]
    assert len(rows) == 1 and rows[0]["RECEIVENO"] == received["receiver_number"]
    assert q.quantity(rows[0], "QTYREC") == 2
    print("One receipt and correct stock position verified", flush=True)
    mismatched_restores(run, earlier, receipt)


def run():
    q.qualify_isolated(exercise)


if __name__ == "__main__":
    run()
