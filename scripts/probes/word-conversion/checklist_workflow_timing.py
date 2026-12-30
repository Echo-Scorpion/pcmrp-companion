"""Paired standalone checklist/Book timing on a fixed synthetic local fixture."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import patch

from checklist_acceptance import verify_case
from checklist_reference import REFERENCES
from checklist_word_baseline import normal_word_baseline, word_processes
from libreoffice_live import digest
from pypdf import PdfReader

SERIAL = "TEST-742"
MODEL = "UTI3827"
TITLE = "UTN & UTI Production Checklist"
IDENTITY = next(identity for identity, value in REFERENCES.items() if value[0] == TITLE)


def save(path, value):
    path.write_text(json.dumps(value, indent=2), encoding="utf-8")


def signature(path):
    return [
        {
            "text": " ".join(page.extract_text().split()),
            "size": [float(value) for value in page.mediabox],
            "contentSha256": hashlib.sha256(page.get_contents().get_data()).hexdigest(),
        }
        for page in PdfReader(path, strict=True).pages
    ]


def fixture(workspace, folder):
    from tests.test_print_resolution import drawing
    from tests.test_production_planning_baseline import FIXTURE_PATH, SanitizedPlanningReader

    from book_builder.main import IPCHandler

    folder.mkdir()
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            for key, value in list(row.items()):
                if value == "UTLN1000":
                    row[key] = SERIAL
            if row.get("PARTNO") == SERIAL:
                row["DESCRIPT"] = MODEL + " SYNTHETIC TIMING UNIT"
                row["MODEL_NO"] = MODEL
    # This manual unit intentionally has no sales line; the public aerial-ID
    # selection then resolves it as an aerial rather than a part-order prefix.
    tables["SALES"] = [row for row in tables["SALES"] if row.get("PARTNO") != SERIAL]
    templates = folder / "templates/Production Checklists"
    templates.mkdir(parents=True)
    source = workspace / "data/templates/Production Checklists" / (TITLE + ".docx")
    if digest(source) != IDENTITY:
        raise ValueError("Timing fixture requires the exact admitted UTN/UTI original")
    shutil.copyfile(source, templates / source.name)
    drawings = folder / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "SYNTHETIC FRAME DRAWING")
    drawing(templates.parent / "Shortage list.pdf", "SYNTHETIC SHORTAGE SHEET")
    drawing(templates / "Audit Checklist.pdf", "SYNTHETIC AUDIT CHECKLIST")
    handler = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(folder / "overrides.db"),
        snapshot_db_path=str(folder / "snapshot.db"),
        db_connection_string=None,
    )
    handler.reader = SanitizedPlanningReader(tables, folder / "no-operational-data")
    for key, value in {
        "output_path": str(folder / "output"),
        "drawings_path": str(drawings),
        "templates_path": str(templates.parent),
        "refresh_interval_seconds": "0",
    }.items():
        handler.db.set_config(key, value)
    handler.handle_request("refresh_data", {})
    return handler, templates.parent


class Converter:
    def __init__(self, args, original):
        self.args, self.original = args, original
        self.count = 0
        self.mode = None
        self.details = None

    def convert(self, manager, template, base, serial, model, output, *, data=None):
        if (base, serial, model) != (TITLE, SERIAL, MODEL) or data is None:
            raise ValueError("Unexpected benchmark checklist selection")
        if hashlib.sha256(data).hexdigest() != IDENTITY or digest(Path(template)) != IDENTITY:
            raise ValueError("Benchmark retained template differs")
        self.count += 1
        folder = self.args.folder / f"c{self.count:03d}"
        started = time.perf_counter()
        if self.mode == "word":
            folder.mkdir()
            with normal_word_baseline(output, lambda record: save(folder / "word-status.json", record)) as record:
                path = self.original(manager, template, base, serial, model, output, data=data)
            self.details = {"mode": "word", "record": record, "folder": str(folder)}
        else:
            script = Path(__file__).with_name("checklist_probe.py")
            command = [str(self.args.frozen)] if self.mode == "frozen" else [sys.executable, str(script)]
            command += [
                "live",
                str(folder),
                "--case",
                "success",
                "--template",
                str(template),
                "--fill-reference",
                "--admission",
                str(self.args.admission),
                "--admission-sha256",
                self.args.admission_sha256,
            ]
            with (self.args.folder / f"c{self.count:03d}.log").open("x", encoding="utf-8") as log:
                run = subprocess.run(
                    command,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    timeout=180,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                    check=False,
                )
            if run.returncode:
                raise RuntimeError("Candidate conversion failed; retained evidence, no retry")
            result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
            verify_case(folder, "success", result, reference_identity=IDENTITY, reference_fill=True)
            path = str(Path(output) / f"CHECKLIST_{SERIAL}.pdf")
            shutil.copyfile(folder / "out/input.pdf", path)
            self.details = {"mode": self.mode, "folder": str(folder), "record": result}
        self.details["completeConversionMs"] = (time.perf_counter() - started) * 1000
        return path


def run(args):
    from book_builder.book_templates import BookTemplateCapture
    from book_builder.checklist_manager import ChecklistManager

    workspace = Path(__file__).resolve().parents[3]
    if args.folder.exists() or not 1 <= args.pairs <= 20:
        raise ValueError("Choose a new short evidence folder and 1–20 fixed warm pairs")
    if word_processes():
        raise RuntimeError("Existing Word process; timing did not start")
    args.folder.mkdir(parents=True)
    workloads = ("checklist", "book") if args.workload == "all" else (args.workload,)
    results = {
        "method": "One first-request triplet then fixed warm triplets per workload; alternating mode order. "
        "Each conversion starts a fresh renderer. Warm means repeated workflow/OS caches, not a reused renderer. "
        "No reboot, cold-storage-cache, user-review-delay, print or network-data claim.",
        "pairs": args.pairs,
        "workloads": workloads,
        "frozenSha256": digest(args.frozen),
        "rows": [],
        "runtime": sys.version,
        "harnessSha256": digest(Path(__file__)),
        "wordGuardSha256": digest(Path(__file__).with_name("checklist_word_baseline.py")),
    }
    save(args.folder / "results.json", results)
    handlers = {}
    converter = Converter(args, ChecklistManager._fill_docx)
    reference_signatures = {}
    try:
        for mode in ("word", "source", "frozen"):
            handlers[mode] = fixture(workspace, args.folder / mode)
        for workload in workloads:
            for pair in range(args.pairs + 1):
                for mode in ("word", "source", "frozen") if pair % 2 == 0 else ("frozen", "source", "word"):
                    converter.mode = mode
                    converter.details = None
                    handler, templates = handlers[mode]
                    row = {"workload": workload, "mode": mode, "pair": pair, "firstRequest": pair == 0}
                    save(args.folder / "current.json", row)
                    started = time.perf_counter()
                    with patch.object(ChecklistManager, "_fill_docx", lambda *a, **kw: converter.convert(*a, **kw)):
                        if workload == "checklist":
                            output = args.folder / mode / f"checklist-{pair:02d}"
                            output.mkdir()
                            capture = BookTemplateCapture(
                                str(templates), str(output), include_shortage=False, checklist_models=[MODEL]
                            )
                            row["preparationMs"] = (time.perf_counter() - started) * 1000
                            path = capture.fill_checklist(MODEL, SERIAL, str(output))
                        else:
                            request = {
                                "aerials": [SERIAL],
                                "sections": {"cover": True, "checklist": True, "production_orders_report": True},
                            }
                            reviewed = handler.handle_request("preflight_check", request)
                            row["preparationMs"] = (time.perf_counter() - started) * 1000
                            result = handler.handle_request(
                                "deliver_production_book",
                                {
                                    **request,
                                    "delivery_mode": "pdf",
                                    "idempotency_key": f"book-{pair}",
                                    "preparation_id": reviewed["preparation_id"],
                                    "accepted_warning_ids": reviewed["warning_ids"],
                                },
                            )
                            if result["status"] != "completed" or result.get("replayed"):
                                save(args.folder / "failed-book.json", result)
                                raise RuntimeError("Book did not generate a fresh completed result")
                            path = result["output_path"]
                            row["sections"] = result["sections"]
                    row["completeMs"] = (time.perf_counter() - started) * 1000
                    row["conversion"] = converter.details
                    if converter.details is None:
                        raise RuntimeError("Workflow bypassed checklist conversion")
                    row["path"], row["pdfSha256"] = str(path), digest(Path(path))
                    actual = signature(path)
                    row["pages"] = actual
                    save(args.folder / f"attempt-{workload}-{pair}-{mode}.json", row)
                    key = (workload, mode)
                    if key in reference_signatures and actual != reference_signatures[key]:
                        raise RuntimeError("Repeated workflow PDF content changed")
                    reference_signatures[key] = actual
                    for (other_workload, _), other in reference_signatures.items():
                        if other_workload == workload and [(p["text"], p["size"]) for p in actual] != [
                            (p["text"], p["size"]) for p in other
                        ]:
                            raise RuntimeError("Paired workflow page text or dimensions differ")
                    results["rows"].append(row)
                    save(args.folder / "results.json", results)
                    print(
                        json.dumps(
                            {
                                **{k: row[k] for k in ("workload", "mode", "pair", "completeMs")},
                                "pageCount": len(actual),
                            }
                        ),
                        flush=True,
                    )
        results["status"] = "passed"
    except BaseException as error:
        results["status"], results["error"] = "failed", str(error)
        raise
    finally:
        for handler, _ in handlers.values():
            handler.close()
        save(args.folder / "results.json", results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--admission", type=Path, required=True)
    parser.add_argument("--admission-sha256", required=True)
    parser.add_argument("--frozen", type=Path, required=True)
    parser.add_argument("--pairs", type=int, default=20)
    parser.add_argument("--workload", choices=("all", "checklist", "book"), default="all")
    options = parser.parse_args()
    options.folder = options.folder.resolve()
    # The runtime objects below receive explicit local databases and a sanitized
    # in-memory reader, never ambient service/database configuration.
    for key in ("DB_CONNECTION_STRING", "PCMRP_DATA_PATH", "OVERRIDE_DB_PATH", "SNAPSHOT_DB_PATH"):
        os.environ.pop(key, None)
    run(options)
