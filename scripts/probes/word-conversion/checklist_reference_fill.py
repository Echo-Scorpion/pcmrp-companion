"""One fixed synthetic fill per exact reference, retaining every other member.

This is a standalone acceptance specimen, not arbitrary-template admission.
The native boundary must reconstruct it from the separately admitted original.
"""

import io

from checklist_fixture import package_bytes
from checklist_reference import FORM_METADATA_SHA256, REFERENCES, admit_reference
from docx_envelope import AdmissionError, Limits, read_package
from docx_features import story_text
from docx_transform import _expected_anchors, _structure, _text_anchors
from docx_xml import parse_parts

FILL_VERSION = "checklist-reference-fill-1"
FILL_SERIAL = "TEST-742"
FILL_MODELS = {
    "UJI & UJN Production Checklist": "UJN4321",
    "UTN & UTI Production Checklist": "UTI3827",
}


def fill_reference(original, *, limits=Limits()):
    before, inventory = admit_reference(original, limits=limits)
    from docx import Document

    from book_builder.checklist_manager import TEMPLATE_DEFAULTS, ChecklistManager

    title = inventory["template"]
    defaults = TEMPLATE_DEFAULTS[title]
    document = Document(io.BytesIO(original))
    counts = {"serial": ChecklistManager._docx_replace(document, defaults["serial"], FILL_SERIAL)}
    if title in FILL_MODELS:
        counts["model"] = ChecklistManager._docx_replace(
            document, defaults["model"], FILL_MODELS[title], field_label="Model Number:"
        )
    if any(count != 1 for count in counts.values()):
        raise AdmissionError("reference-fill-count")
    # Saving the whole python-docx package would drop unreferenced members.
    # Retain all original member bytes, replacing only the main story XML.
    data = package_bytes({**before.parts, "word/document.xml": document.part.blob})
    after = read_package(data, limits=limits)
    if before.parts.keys() != after.parts.keys() or any(
        before.parts[name] != after.parts[name] for name in before.parts if name != "word/document.xml"
    ):
        raise AdmissionError("reference-fill-package")
    metadata = REFERENCES[before.sha256][2]
    allowance = {metadata: (FORM_METADATA_SHA256, "mso-contentType", "")}
    left = parse_parts(before, limits=limits, processing_instructions=allowance)
    right = parse_parts(after, limits=limits, processing_instructions=allowance)
    if _structure(left["word/document.xml"]) != _structure(right["word/document.xml"]):
        raise AdmissionError("reference-fill-structure")
    old_paragraphs = story_text(left["word/document.xml"])
    anchors = _text_anchors(left["word/document.xml"])
    expected_anchors, expected_text = [], []
    model_fields = 0
    for text, paragraph in zip(old_paragraphs, anchors, strict=True):
        replacements = [(defaults["serial"], FILL_SERIAL)]
        # The exact reference has one labeled identification paragraph. All
        # other model mentions, including pressure instructions, stay unchanged.
        if title in FILL_MODELS and text.startswith("Model Number:"):
            model_fields += 1
            replacements.append((defaults["model"], FILL_MODELS[title]))
        expected_anchors.append(_expected_anchors(paragraph, replacements))
        for old, new in replacements:
            text = text.replace(old, new)
        expected_text.append(text)
    if title in FILL_MODELS and model_fields != 1:
        raise AdmissionError("reference-fill-model-field")
    if expected_anchors != _text_anchors(right["word/document.xml"]) or expected_text != story_text(
        right["word/document.xml"]
    ):
        raise AdmissionError("reference-fill-text")
    return data, {
        "fillVersion": FILL_VERSION,
        "inputSha256": before.sha256,
        "filledSha256": after.sha256,
        "replacementCounts": counts,
        "nontextPreserved": True,
        "serial": FILL_SERIAL,
        "model": FILL_MODELS.get(title),
        "stories": {**inventory["stories"], "word/document.xml": expected_text},
    }


def verify_filled_reference(original, candidate, *, limits=Limits()):
    """Match the only reviewed transformation before parsing candidate content."""
    expected, evidence = fill_reference(original, limits=limits)
    if candidate != expected:
        raise AdmissionError("filled-reference-identity")
    return evidence
