"""Standalone generated-checklist admission, native conversion and failure proof."""

import argparse
import hashlib
import io
import json
import os
import sys
import time
from dataclasses import asdict
from pathlib import Path

from checklist_fixture import checklist_bytes, checklist_parts
from checklist_fonts import POSTSCRIPT_FACES, verify_reference_pdf_fonts
from checklist_reference import REFERENCE_CASES, REFERENCE_VERSION, REFERENCES, admit_reference, read_reference
from checklist_reference_fill import FILL_MODELS, FILL_SERIAL, FILL_VERSION, fill_reference
from docx_content import POLICY_VERSION
from docx_envelope import Limits
from docx_features import NS, RULES
from docx_package_graph import EDGES, KINDS
from docx_transform import replace_admitted
from docx_xml import EXPAT_VERSION
from libreoffice_content_contract import LOAD_VALUES, SECURITY_VALUES, required_reference_faces, security_seed
from libreoffice_live import BUILD, admit_installation, digest, personal_profile_presence, verify_profile_path
from libreoffice_probe import PROFILE_SEED, claim_helper, launch_record, prepare, publish, run_owned
from owned_process import Process

CASES = (
    "success",
    "load-failure",
    "export-failure",
    "partial-output",
    "timeout",
    "cancel",
    "helper-death",
    "parent-death",
    "changed-input",
)
CONTENT_SEED = security_seed(PROFILE_SEED)
SOURCE_NAMES = (
    "docx_content.py",
    "docx_envelope.py",
    "docx_features.py",
    "docx_images.py",
    "docx_package_graph.py",
    "docx_transform.py",
    "docx_xml.py",
    "libreoffice_content_contract.py",
    "libreoffice_content_model.py",
    "libreoffice_witness_model.py",
    "checklist_fixture.py",
    "checklist_fonts.py",
    "checklist_reference.py",
    "checklist_reference_fill.py",
    "checklist_probe.py",
    "checklist_native.py",
    "checklist_acceptance.py",
    "checklist_canaries.py",
    "checklist_corpus.py",
    "libreoffice_probe.py",
    "libreoffice_live.py",
    "libreoffice_witness.py",
    "owned_process.py",
    "inert_document.py",
)


def command(*arguments):
    prefix = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, str(Path(__file__).resolve())]
    return prefix + [str(value) for value in arguments]


def policy_manifest():
    import docx
    import PIL

    sources = Path(sys._MEIPASS) / "proof-sources" if getattr(sys, "frozen", False) else Path(__file__).parent
    replacement_source = (
        sources / "checklist_manager.py"
        if getattr(sys, "frozen", False)
        else sources.parents[2] / "python/book_builder/checklist_manager.py"
    )
    return {
        "version": POLICY_VERSION,
        "referenceProfile": {"version": REFERENCE_VERSION, "templates": dict(REFERENCES), "cases": REFERENCE_CASES},
        "referenceFill": {"version": FILL_VERSION, "serial": FILL_SERIAL, "models": FILL_MODELS},
        "referenceFonts": {"faces": required_reference_faces(), "pdfPostScriptNames": sorted(POSTSCRIPT_FACES)},
        "limits": asdict(Limits()),
        "namespaces": NS,
        "features": RULES,
        "contentTypes": KINDS,
        "relationships": {key: [sorted(value[0]), value[1]] for key, value in EDGES.items()},
        "fields": ["PAGE", "NUMPAGES"],
        "integerSpelling": "canonical base10 only",
        "defaultStyles": "at most one per admitted style type",
        "drawingIds": "globally unique wp:docPr",
        "loadProperties": LOAD_VALUES,
        "security": SECURITY_VALUES,
        "profileSeedSha256": hashlib.sha256(CONTENT_SEED).hexdigest(),
        "implementation": {
            **{name: digest(sources / name) for name in SOURCE_NAMES},
            "applicationReplacement": digest(replacement_source),
        },
        "runtime": {
            "python": sys.version,
            "expat": EXPAT_VERSION,
            "pillow": PIL.__version__,
            "pythonDocx": docx.__version__,
        },
        "scope": "synthetic checklists, exact references and their fixed test fills; not a hostile-document sandbox",
    }


def prepare_content(folder):
    with (folder / "input.docx").open("rb") as source:
        original = source.read(Limits().archive_bytes + 1)
    fill_request = folder / "reference-fill.json"
    if fill_request.exists():
        if fill_request.read_bytes() != FILL_VERSION.encode("ascii"):
            raise ValueError("Unsupported reference fill request")
        filled, evidence = fill_reference(original)
        _, inventory = admit_reference(original)
        prepared = {"sourceKind": "accepted-reference-filled", **evidence, "inventory": inventory}
    elif original == checklist_bytes():
        result = replace_admitted(original, (("{{SERIAL}}", "TEST-742"), ("{{MODEL}}", "SYNTHETIC-2")))
        filled = result.after.package.data
        prepared = {
            "sourceKind": "synthetic",
            "inputSha256": result.before.package.sha256,
            "filledSha256": result.after.package.sha256,
            "replacementCounts": result.counts,
            "nontextPreserved": result.nontext_preserved,
            "inventory": result.after.inventory,
        }
    else:
        reference, inventory = admit_reference(original)
        filled = reference.data
        prepared = {
            "sourceKind": "accepted-reference",
            "inputSha256": reference.sha256,
            "filledSha256": reference.sha256,
            "replacementCounts": {},
            "nontextPreserved": True,
            "inventory": inventory,
        }
    manifest = policy_manifest()
    manifest_bytes = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
    with (folder / "policy.json").open("xb") as stream:
        stream.write(manifest_bytes)
    with (folder / "filled.docx").open("xb") as stream:
        stream.write(filled)
    publish(
        folder / "prepared.json",
        {
            **prepared,
            "policySha256": hashlib.sha256(manifest_bytes).hexdigest(),
        },
    )


def validate_content_pdf(folder):
    from PIL import Image
    from pypdf import PdfReader

    candidate = folder / "out/input.pdf"
    with candidate.open("rb") as stream:
        data = stream.read(8 * 1024 * 1024 + 1)
    if not 0 < len(data) <= 8 * 1024 * 1024 or not data.startswith(b"%PDF-"):
        raise ValueError("Candidate PDF is missing or exceeds the limit")
    reader = PdfReader(candidate, strict=True)
    prepared = json.loads((folder / "prepared.json").read_text(encoding="utf-8"))
    if prepared.get("sourceKind") in {"accepted-reference", "accepted-reference-filled"}:
        validate_reference_pdf(folder, reader, data)
        return
    if reader.is_encrypted or len(reader.pages) != 2:
        raise ValueError("Expected exactly two unencrypted checklist pages")
    pages = []
    for number, page in enumerate(reader.pages, 1):
        if tuple(page.mediabox) != (0, 0, 612, 792) or tuple(page.cropbox) != (0, 0, 612, 792) or page.rotation != 0:
            raise ValueError("Checklist page geometry changed")
        text = " ".join(page.extract_text().split())
        expected_text = f"Header TEST-742 Page {number} of 2 " + (
            "Synthetic Production Checklist Serial TEST-742 / Model SYNTHETIC-2 Table TEST-742 Inspect frame "
            "1. Check fasteners □ Accepted Signature:"
            if number == 1
            else "Second synthetic page Internal JPEG marker"
        )
        if text != expected_text:
            raise ValueError("Checklist PDF text or calculated page fields differ")
        images = drawn_images(reader, page)
        if len(images) != 1 or images[0].image.size != (8, 8):
            raise ValueError("Expected one retained 8x8 image on each checklist page")
        source_name = "word/media/marker." + ("png" if number == 1 else "jpg")
        with Image.open(io.BytesIO(checklist_parts()[source_name])) as source:
            expected_pixels = source.convert("RGB").tobytes()
        actual_pixels = images[0].image.convert("RGB").tobytes()
        if actual_pixels != expected_pixels:
            raise ValueError("Drawn checklist image pixels differ")
        pages.append(
            {
                "text": text,
                "imageCount": 1,
                "pageSizePoints": [612, 792],
                "imagePixelsSha256": hashlib.sha256(actual_pixels).hexdigest(),
            }
        )
    publish(folder / "validated.json", {"pages": pages, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)})


def validate_reference_pdf(folder, reader, data):
    original, _ = read_reference(folder / "input.docx")
    _, inventory = admit_reference(original)
    if reader.is_encrypted or not 0 < len(reader.pages) <= 32:
        raise ValueError("Invalid reference PDF page count or encryption")
    fonts = verify_reference_pdf_fonts(reader)
    pages = []
    for page in reader.pages:
        if tuple(page.mediabox) != (0, 0, 612, 792) or tuple(page.cropbox) != (0, 0, 612, 792) or page.rotation != 0:
            raise ValueError("Reference checklist page geometry changed")
        pages.append({"text": page.extract_text(), "pageSizePoints": [612, 792]})
    # This records a parseable candidate, not a claim of Word layout equality.
    publish(
        folder / "validated.json",
        {
            "pages": pages,
            "sha256": hashlib.sha256(data).hexdigest(),
            "bytes": len(data),
            "referencePages": inventory["referencePages"],
            "pageCountMatchesWord": len(pages) == inventory["referencePages"],
            "fidelityAccepted": False,
            "fonts": fonts,
        },
    )


def drawn_images(reader, page):
    """The synthetic fixture uses direct image Do operations, not resource count."""
    from pypdf.generic import ContentStream

    images = []
    for operands, operator in ContentStream(page.get_contents(), reader).operations:
        if operator == b"INLINE IMAGE":
            raise ValueError("Unexpected inline checklist PDF image")
        if operator != b"Do":
            continue
        if len(operands) != 1 or operands[0] not in page.images.keys():
            raise ValueError("Unexpected nested or unsupported checklist PDF drawing")
        images.append(page.images[operands[0]])
    return images


def run_content_workflow(folder):
    """Sequential parsers and native conversion inside one fresh owned worker.

    render() returns success only after its separate renderer/controller Jobs
    have finished and verified cleanup. The supervisor owns this whole worker
    until validation ends; phase completion never claims that worker has exited.
    """
    from checklist_native import render

    deadline = json.loads((folder / "live-admission.json").read_text(encoding="utf-8"))["deadline"]
    result = {"outcome": "failed", "phases": {}}
    try:
        for name, operation in (
            ("preparation", prepare_content),
            ("rendering", render),
            ("validation", validate_content_pdf),
        ):
            if time.monotonic() >= deadline:
                raise TimeoutError("Total content workflow deadline expired")
            phase = result["phases"][name] = {"outcome": "failed"}
            started = time.monotonic()
            try:
                status = operation(folder)
                if name == "rendering" and status != 0:
                    return 1
                phase["outcome"] = "completed"
            finally:
                phase["elapsedSeconds"] = round(time.monotonic() - started, 4)
        result["outcome"] = "completed"
        return 0
    finally:
        publish(folder / "workflow-result.json", result)


def supervise(folder, seconds, admission_path, admission_sha256, case, template=None, fill=False):
    if not 0 < seconds <= 120:
        raise ValueError("Proof deadline must be positive and at most 120 seconds")
    if template is not None and case not in REFERENCE_CASES:
        raise ValueError("Reference templates require a reviewed content case")
    if fill and template is None:
        raise ValueError("Reference filling requires an exact original template")
    if case == "missing-font" and template is None:
        raise ValueError("Missing-font case requires an exact original template")
    installation = admit_installation(admission_path, admission_sha256)
    verify_profile_path(folder)
    verify_profile_path(folder / "controller")
    if any(personal_profile_presence().values()):
        raise ValueError("Unexpected personal office profile")
    content = checklist_bytes()
    if template is not None:
        content, _ = read_reference(template)
    started = time.monotonic()
    deadline = started + seconds
    folder = prepare(folder, "content-" + case, seconds, content=content, profile_seed=CONTENT_SEED)
    if fill:
        with (folder / "reference-fill.json").open("xb") as stream:
            stream.write(FILL_VERSION.encode("ascii"))
    current = Process.observe(os.getpid())
    try:
        publish(folder / "supervisor-started.json", launch_record(current, None))
    finally:
        current.close()
    publish(
        folder / "live-admission.json",
        {"root": installation["root"], "deadline": deadline, "sha256": admission_sha256, "case": case},
    )
    result = {
        "scope": "exact accepted reference" if template is not None else "admitted generated checklist only",
        "outcome": "failed",
        "case": case,
        "build": BUILD,
        "execution": "single-worker-1",
    }
    cancellation = (lambda: (folder / "controller/loaded.json").exists()) if case == "cancel" else None
    result["conversion"] = run_owned(
        command("workflow", folder), folder, "conversion", deadline, cancel_when=cancellation
    )
    result["cleanupVerified"] = result["conversion"]["cleanupVerified"]
    workflow = folder / "workflow-result.json"
    if workflow.exists():
        result["workflow"] = json.loads(workflow.read_text(encoding="utf-8"))
    if (
        result["conversion"]["outcome"] == "exited"
        and result["cleanupVerified"]
        and result.get("workflow", {}).get("outcome") == "completed"
    ):
        result["pdf"] = json.loads((folder / "validated.json").read_text(encoding="utf-8"))
        result["outcome"] = "passed"
    result["inputPreserved"] = (folder / "input.docx").read_bytes() == content
    prepared = folder / "prepared.json"
    if prepared.exists():
        identity = json.loads(prepared.read_text(encoding="utf-8"))
        result["filledInputPreserved"] = digest(folder / "filled.docx") == identity["filledSha256"]
    else:
        result["filledInputPreserved"] = False
    result["personalProfilesAbsent"] = not any(personal_profile_presence().values())
    if not result["inputPreserved"] or not result["filledInputPreserved"] or not result["personalProfilesAbsent"]:
        result["outcome"] = "failed"
    # The proof retains private candidates only. Publication/render comparison
    # is an explicit subsequent acceptance step, never a consequence of exit 0.
    result["published"] = False
    result["elapsedSeconds"] = round(time.monotonic() - started, 4)
    publish(folder / "result.json", result)
    return 0 if result["outcome"] == "passed" else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "mode", choices=("live", "corpus", "corpus-helper", "prepare-content", "renderer", "validate", "workflow")
    )
    parser.add_argument("folder", type=Path)
    parser.add_argument("--case", choices=(*CASES, "missing-font"), default="success")
    parser.add_argument("--seconds", type=float, default=120)
    parser.add_argument("--admission", type=Path)
    parser.add_argument("--admission-sha256")
    parser.add_argument("--template", type=Path, help="Exact unmodified accepted reference DOCX; no substitution")
    parser.add_argument("--fill-reference", action="store_true", help="One fixed synthetic fill of the exact reference")
    parser.add_argument("--stage", choices=("preparation", "conversion", "validation"), help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.template is not None and args.mode != "live":
        parser.error("Reference templates apply only to live comparison")
    if args.fill_reference and (args.template is None or args.mode != "live"):
        parser.error("Reference filling requires a live exact template comparison")
    folder = args.folder.absolute()
    if args.mode == "live":
        return supervise(
            folder, args.seconds, args.admission, args.admission_sha256, args.case, args.template, args.fill_reference
        )
    if args.mode == "corpus":
        folder = prepare(folder, "rejection-corpus", 120, content=checklist_bytes())
        result = run_owned(command("corpus-helper", folder), folder, "preparation", time.monotonic() + 120)
        publish(folder / "result.json", result)
        return 0 if result["outcome"] == "exited" and result["cleanupVerified"] else 1
    claim_helper(folder, args.stage)
    try:
        if args.mode == "corpus-helper":
            from checklist_corpus import run

            run(folder, policy_manifest())
        elif args.mode == "prepare-content":
            prepare_content(folder)
        elif args.mode == "workflow":
            return run_content_workflow(folder)
        elif args.mode == "renderer":
            from checklist_native import render

            return render(folder)
        else:
            validate_content_pdf(folder)
    except BaseException as error:
        publish(folder / (args.stage + "-error.json"), {"errorType": type(error).__name__, "error": str(error)})
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
