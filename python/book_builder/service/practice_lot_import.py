"""Manual review of a synthetic lot export for the detached Windows preview only."""

import argparse
import json
import os
import subprocess
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from pydantic import ValidationError

from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import write_new

from . import practice_lots
from .lot_trace import MAX_EXPORT_BYTES, DetachedExportOwner, parse_lot_export, retain_lot_export, review_lot_export
from .practice_lots import BACKEND, LIFETIME, PREVIEW_HOME, PracticeLotReader, read_local


class ReviewError(ValueError):
    """Operator-facing failure code, separate from untrusted input and local paths."""


MESSAGES = {
    "blocked": "Resolve conflicting records with the source owner before review.",
    "busy": "Another review is in progress. Check status before retrying.",
    "changed": "The capture, input or selected record differs. Check status and preview again.",
    "expired": "The retained review expired. Check status before retiring that record.",
    "invalid_export": "Use one ordinary UTF-8 LotReview.input.json of at most 1 MiB. Check its fields.",
    "occupied": "A different record is retained. Inspect its record ID before deciding whether to retire it.",
    "review_gaps": "Review every gap. Use --keep-gaps only to keep those issues unconfirmed.",
    "unavailable": "Review unavailable. Actual use is unknown.",
}


def _owner():
    # Runtime identity comes from the process token, never from command arguments.
    from .practice_operator import current_sid

    home = Path(os.environ["LOCALAPPDATA"]) / PREVIEW_HOME
    backend = home / BACKEND
    manifest = read_object(read_local(backend / "practice-documents.json", 2 * 1024 * 1024))
    if (
        manifest.keys() != {"schema", "instance_id", "source_instance_id", "files"}
        or manifest["schema"] != "companion-practice-documents-1"
        or not all(isinstance(manifest[field], str) for field in ("instance_id", "source_instance_id"))
    ):
        raise ValueError("Expected the practice preview")
    # This is a location check only. The signed worker verifies the publisher
    # and independently binds the reader to its own service and source.
    practice_lots.local_path(backend / "practice-documents.signed.json", file=True)
    reader = PracticeLotReader(home, UUID(manifest["instance_id"]), UUID(manifest["source_instance_id"]), current_sid())
    reader.verify_operator()
    return reader


def _status(reader):
    generation = reader.current_generation()
    retained = None
    raw = reader.retained()
    if raw is not None:
        retained = {"record_id": sha256(raw).hexdigest(), "state": "invalid"}
        try:
            evidence, _, approved = reader.unpack(raw)
        except (ValueError, RecursionError):
            pass
        else:
            retained.update(
                state=reader.review_state(evidence, approved, generation),
                part_number=evidence.part_number,
                generation_id=evidence.generation_id,
                source_reference=evidence.source_reference,
                approved_utc=approved.isoformat(),
                expires_utc=(approved + LIFETIME).isoformat(),
            )
    return {
        "generation_id": generation,
        "capture": "current" if generation else "unavailable",
        "retained": retained,
    }


def _preview(reader, payload):
    status = _status(reader)
    try:
        evidence = parse_lot_export(payload)
    except ValidationError:
        raise
    except (ValueError, RecursionError) as error:
        raise ReviewError("invalid_export") from error
    if evidence.generation_id != status["generation_id"]:
        raise ReviewError("changed")
    review = review_lot_export(evidence)
    return {
        **status,
        **evidence.model_dump(mode="json"),
        **review,
        "result": "blocked" if review["blockers"] else "preview_only",
        "requires_gap_acknowledgement": bool(review["gaps"]),
        "review_id": None if review["blockers"] else reader.review_id(payload),
    }


@contextmanager
def _changing(reader):
    # Serialize retirement with publication. Never take over another owner's
    # interrupted edit, or show a file that is still being written.
    lock = practice_lots.local_path(reader.home) / "LotReview.lock"
    try:
        write_new(lock, b"1")
    except FileExistsError as error:
        raise ReviewError("busy") from error
    try:
        reader.verify_operator()
        yield
    finally:
        lock.unlink()


def _retire(reader, record_id):
    with _changing(reader):
        raw = reader.retained()
        if raw is None or sha256(raw).hexdigest() != record_id:
            raise ReviewError("changed")
        reader.slot.unlink()
    return {"result": "retired"}


@dataclass(frozen=True)
class Approval(DetachedExportOwner):
    reader: PracticeLotReader
    review_id: str
    keep_gaps: bool

    def retain(self, evidence, payload):
        review = review_lot_export(evidence)
        if review["blockers"]:
            raise ReviewError("blocked")
        if review["gaps"] and not self.keep_gaps:
            raise ReviewError("review_gaps")
        if self.reader.review_id(payload) != self.review_id:
            raise ReviewError("changed")
        with _changing(self.reader):
            generation = self.reader.current_generation()
            if generation != evidence.generation_id:
                raise ReviewError("changed")
            raw = self.reader.retained()
            if raw is not None:
                _, previous, approved = self.reader.unpack(raw)
                if previous != payload:
                    raise ReviewError("occupied")
                state = self.reader.review_state(evidence, approved, generation)
                if state != "available":
                    raise ReviewError(state)
                return False
            pending = self.reader.slot.with_suffix(".pending")
            write_new(pending, self.reader.package(payload, practice_lots.now()))
            try:
                if self.reader.current_generation() != generation:
                    raise ReviewError("changed")
                pending.rename(self.reader.slot)
            finally:
                pending.unlink(missing_ok=True)
        return True


def _run(args):
    reader = _owner()
    if args.action == "status":
        return _status(reader)
    if args.action == "retire":
        return _retire(reader, args.record_id)
    try:
        payload = read_local(reader.home / "LotReview.input.json", MAX_EXPORT_BYTES)
    except (OSError, ValueError) as error:
        raise ReviewError("invalid_export") from error
    if args.action == "preview":
        return _preview(reader, payload)
    created = retain_lot_export(Approval(reader, args.review_id, args.keep_gaps), payload)
    return {"result": "retained" if created else "unchanged", **_status(reader)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("status", help="Show the current capture")
    actions.add_parser("preview", help="Review LotReview.input.json without retaining it")
    approve = actions.add_parser("approve", help="Retain this exact review", allow_abbrev=False)
    approve.add_argument("review_id")
    approve.add_argument("--keep-gaps", action="store_true", help="Keep listed gaps as unconfirmed")
    actions.add_parser("retire", help="Remove only the specified retained record").add_argument("record_id")
    args = parser.parse_args(argv)
    try:
        result = _run(args)
    except ReviewError as error:
        result = {"error": str(error)}
    except ValidationError as error:
        fields = [
            item["loc"]
            for item in error.errors(include_input=False, include_context=False, include_url=False)[:12]
            if item["type"] != "extra_forbidden"
        ]
        result = {"error": "invalid_export", "fields": fields}
    except (OSError, KeyError, TypeError, ValueError, RecursionError, OverflowError, subprocess.SubprocessError):
        result = {"error": "unavailable"}
    if "error" in result:
        result["message"] = MESSAGES.get(result["error"], MESSAGES["unavailable"])
    print(json.dumps(result, indent=2))
    return int("error" in result)


if __name__ == "__main__":
    raise SystemExit(main())
