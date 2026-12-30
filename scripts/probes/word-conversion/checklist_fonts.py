"""Verify embedded faces in PDFs from the seven exact reference templates."""

import hashlib
import re

POSTSCRIPT_FACES = {"TimesNewRomanPSMT", "TimesNewRomanPS-BoldMT"}


def verify_reference_pdf_fonts(reader):
    records = {}
    try:
        for page in reader.pages:
            resources = page["/Resources"]
            if set(resources) - {"/Font", "/ProcSet"} or page.get("/Annots"):
                raise ValueError("Reference PDF font scope includes an unreviewed drawing container")
            fonts = resources["/Font"]
            if not 0 < len(fonts) <= 32:
                raise ValueError("Reference PDF font resource count differs")
            for reference in fonts.values():
                font = reference.get_object()
                if font.get("/Subtype") != "/TrueType":
                    raise ValueError("Reference PDF font subtype differs")
                base = str(font["/BaseFont"])
                match = re.fullmatch(r"/(?:[A-Z]{6}\+)?(TimesNewRomanPSMT|TimesNewRomanPS-BoldMT)", base)
                if not match:
                    raise ValueError("Reference PDF font substitution detected")
                descriptor = font["/FontDescriptor"]
                if str(descriptor["/FontName"]) != base:
                    raise ValueError("Reference PDF font descriptor differs")
                data = descriptor["/FontFile2"].get_data()
                unicode_map = font["/ToUnicode"].get_data()
                if len(data) < 12 or data[:4] not in (b"\x00\x01\x00\x00", b"true") or not unicode_map:
                    raise ValueError("Reference PDF font embedding or Unicode map is absent")
                record = {
                    "baseFont": base,
                    "postScriptName": match[1],
                    "embeddedBytes": len(data),
                    "fontSha256": hashlib.sha256(data).hexdigest(),
                    "unicodeMapSha256": hashlib.sha256(unicode_map).hexdigest(),
                }
                if base in records and records[base] != record:
                    raise ValueError("Reference PDF font identity changes between pages")
                records[base] = record
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError("Reference PDF font metadata or embedding is missing") from error
    if {record["postScriptName"] for record in records.values()} != POSTSCRIPT_FACES:
        raise ValueError("Reference PDF font faces are incomplete")
    return [records[name] for name in sorted(records)]
