"""Retained-byte replacement proof with before/after content admission."""

import io
import re
from dataclasses import dataclass

from docx_content import Admitted, admit
from docx_envelope import AdmissionError, Limits
from docx_features import q, visible_text
from docx_xml import parse_parts


@dataclass(frozen=True)
class Replacement:
    before: Admitted
    after: Admitted
    counts: dict
    nontext_preserved: bool


def _structure(root):
    """Ignore only visible text and its whitespace hint, preserving everything else."""
    result = []
    for node in root.iter():
        if visible_text(node) is not None:
            continue
        attrs = dict(node.attrib)
        text = node.text or ""
        count = sum(visible_text(child) is None for child in node)
        result.append((node.tag, sorted(attrs.items()), text.strip() if len(node) else text, count))
    return result


def _text_anchors(root):
    """Text gaps between non-text enter/exit events preserve run/drawing position."""
    paragraphs = []
    for paragraph in root.iter(q("w:p")):
        gaps, anchor = {}, 0

        def visit(node, gaps=gaps):
            nonlocal anchor
            value = visible_text(node)
            if value is not None:
                gaps[anchor] = gaps.get(anchor, "") + value
                return
            anchor += 1
            for child in node:
                visit(child)
            anchor += 1

        visit(paragraph)
        paragraphs.append({key: value for key, value in gaps.items() if value})
    return paragraphs


def _expected_anchors(paragraph, replacements):
    """Only matched characters may disappear; new text uses their first anchor."""
    groups = dict(paragraph)
    for old, new in replacements:
        matches = iter(re.finditer(re.escape(old), "".join(groups.values())))
        match = next(matches, None)
        offset = 0
        expected = {}
        for key, value in groups.items():
            output = []
            for character in value:
                while match is not None and offset >= match.end():
                    match = next(matches, None)
                if match is None or offset < match.start():
                    output.append(character)
                elif offset == match.start():
                    output.append(new)
                offset += 1
            expected[key] = "".join(output)
        groups = expected
    return {key: value for key, value in groups.items() if value}


def replace_admitted(data, replacements, *, limits=Limits()):
    before = admit(data, limits=limits)  # Must precede the first general document parser call.
    from docx import Document

    from book_builder.checklist_manager import ChecklistManager

    document = Document(io.BytesIO(before.package.data))
    counts = {}
    for old, new in replacements:
        if not old or old in counts or any(char in new for char in ("\r", "\n", "\t")):
            raise AdmissionError("replacement-contract")
        counts[old] = ChecklistManager._docx_replace(document, old, new)
    stream = io.BytesIO()
    document.save(stream)
    after = admit(stream.getvalue(), limits=limits)
    if (
        before.package.parts.keys() != after.package.parts.keys()
        or before.graph.links != after.graph.links
        or before.graph.kinds != after.graph.kinds
    ):
        raise AdmissionError("replacement-package-change")
    left, right = parse_parts(before.package), parse_parts(after.package)
    for name, value in before.package.parts.items():
        # python-docx sorts content-type declarations and adds the ordinary XML
        # default. Compare the resolved type/relationship graph above instead.
        if name == "[Content_Types].xml" or before.graph.kinds[name] == "relationships":
            continue
        if name not in left:
            if value != after.package.parts[name]:
                raise AdmissionError("replacement-opaque-change")
        elif _structure(left[name]) != _structure(right[name]):
            raise AdmissionError("replacement-structure-change")
        elif [_expected_anchors(paragraph, replacements) for paragraph in _text_anchors(left[name])] != _text_anchors(
            right[name]
        ):
            raise AdmissionError("replacement-text-position")
    for name, paragraphs in before.inventory["stories"].items():
        expected = []
        for text in paragraphs:
            for old, new in replacements:
                text = text.replace(old, new)
            expected.append(text)
        if after.inventory["stories"][name] != expected:
            raise AdmissionError("replacement-text-change")
    if (
        before.inventory["images"] != after.inventory["images"]
        or before.inventory["fields"] != after.inventory["fields"]
    ):
        raise AdmissionError("replacement-content-change")
    return Replacement(before, after, counts, True)
