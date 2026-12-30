"""Retain rejected inputs and decisions without entering a renderer route."""

import hashlib
import io
from dataclasses import asdict, replace

import docx
from checklist_canaries import fixtures
from docx_envelope import AdmissionError, Limits
from docx_transform import replace_admitted
from libreoffice_probe import publish
from reportlab.pdfgen.canvas import Canvas


def run(folder, policy):
    stream = io.BytesIO()
    canvas = Canvas(stream, pagesize=(612, 792), invariant=True)
    canvas.drawString(72, 720, "Previously approved synthetic artifact")
    canvas.save()
    prior = folder / "approved.pdf"
    with prior.open("xb") as target:
        target.write(stream.getvalue())
    prior_hash = hashlib.sha256(prior.read_bytes()).hexdigest()
    inputs = folder / "fixtures"
    inputs.mkdir()
    results, parser_calls = [], []
    document = docx.Document

    def unexpected_parser(*_args, **_kwargs):
        parser_calls.append(True)
        raise AssertionError("A rejected fixture reached the general DOCX parser")

    docx.Document = unexpected_parser
    try:
        for fixture in fixtures():
            path = inputs / (fixture.name + ".docx")
            with path.open("xb") as target:
                target.write(fixture.data)
            reason = "unexpected-acceptance"
            error_type = None
            try:
                replace_admitted(
                    path.read_bytes(),
                    (("{{SERIAL}}", "TEST-742"),),
                    limits=replace(Limits(), **fixture.limits),
                )
            except AdmissionError as error:
                reason = error.code
            except Exception as error:
                reason, error_type = "unexpected-error", type(error).__name__
            results.append(
                {
                    "name": fixture.name,
                    "sha256": hashlib.sha256(fixture.data).hexdigest(),
                    "bytes": len(fixture.data),
                    "expectedReason": fixture.reason,
                    "actualReason": reason,
                    "limitOverrides": fixture.limits,
                    "errorType": error_type,
                    "inputPreserved": path.read_bytes() == fixture.data,
                }
            )
    finally:
        docx.Document = document
    unchanged = hashlib.sha256(prior.read_bytes()).hexdigest() == prior_hash
    empty = not list((folder / "out").iterdir())
    passed = (
        unchanged
        and empty
        and not parser_calls
        and all(value["actualReason"] == value["expectedReason"] and value["inputPreserved"] for value in results)
    )
    receipt = {
        "outcome": "passed" if passed else "failed",
        "fixtures": results,
        "generalParserCalls": len(parser_calls),
        "priorArtifactSha256": prior_hash,
        "priorArtifactPreserved": unchanged,
        "outputDirectoryEmpty": empty,
        "baseLimits": asdict(Limits()),
        "policy": policy,
        "scope": "Generated inert rejection fixtures; this mode has no renderer entry point",
    }
    publish(folder / "corpus-result.json", receipt)
    if not passed:
        raise RuntimeError("Corpus acceptance failed; exact fixture receipts retained")
