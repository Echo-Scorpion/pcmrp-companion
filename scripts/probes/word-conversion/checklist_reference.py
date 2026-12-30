"""Exact accepted-template admission for unmodified reference rendering only.

This profile does not accept edited templates, filled documents or an arbitrary
DOCX. Its seven byte identities are reviewed separately from the generic proof.
"""

import hashlib
from types import MappingProxyType

from docx_envelope import AdmissionError, Limits, read_package
from docx_features import fields, q, story_text
from docx_xml import parse_parts

REFERENCE_VERSION = "checklist-reference-1"
REFERENCE_CASES = (
    "success",
    "load-failure",
    "export-failure",
    "partial-output",
    "timeout",
    "cancel",
    "helper-death",
    "parent-death",
    "missing-font",
)
REFERENCES = MappingProxyType(
    {
        "7d244e06d38fd34654249303e0a116af4e2ff5d67e3517b855d9613eee8b2263": (
            "UJI & UJN Production Checklist",
            4,
            "customXml/item1.xml",
        ),
        "c35b05565626e116f39a385ab3a50a3c6cabb800a3b17e0b820390dfa18317f4": (
            "UTLI35A & UVI35A Production Checklist",
            4,
            "customXml/item1.xml",
        ),
        "8aa19949ffca0c1ac275ae3ddd7f2057e3479bb3d22d722caf150c80978121c6": (
            "UTLI41A & UTLI46A Production Checklist",
            5,
            "customXml/item3.xml",
        ),
        "823904e7a3fd1f1c5ea2edce403671a4e2930868c3cd052a2918690b9a7f2234": (
            "UTLN35A & UVN35A Production Checklist",
            4,
            "customXml/item3.xml",
        ),
        "67e8c30a3f3c8efc1d2b95d918bb9efe4ede29263b5e734837d1b88e085a6d52": (
            "UTLN41 & UTLN46 Production Checklist",
            4,
            "customXml/item2.xml",
        ),
        "ed933e5367c24f3881dea3021cb34746d68eb80c8d020c91c15939f9c839cec1": (
            "UTN & UTI Production Checklist",
            4,
            "customXml/item2.xml",
        ),
        "555f41b1db8c4485fc1c4e3756ebc68eac4df503170a33138c0bbfd3b0d586f9": (
            "UVI35B & UTLI35B Production Checklist",
            4,
            "customXml/item2.xml",
        ),
    }
)
FORM_METADATA_SHA256 = "5efcaf9ad70d9c29f406ee438f8f428b021a881d2c5afff0e53b00b1f67ae51e"


def read_reference(path, *, limits=Limits()):
    """Bound the supervisor's read and identify it before any native setup."""
    with path.open("rb") as stream:
        data = stream.read(limits.archive_bytes + 1)
    identity = hashlib.sha256(data).hexdigest()
    if len(data) > limits.archive_bytes or identity not in REFERENCES:
        raise AdmissionError("reference-template-identity")
    return data, identity


def admit_reference(data, *, limits=Limits()):
    """Bound/read the archive, match a reviewed identity, parse all XML, retain bytes."""
    package = read_package(data, limits=limits)
    reference = REFERENCES.get(package.sha256)
    if reference is None:
        raise AdmissionError("reference-template-identity")
    title, pages, metadata_part = reference
    trees = parse_parts(
        package,
        limits=limits,
        processing_instructions={metadata_part: (FORM_METADATA_SHA256, "mso-contentType", "")},
    )
    story_roots = {q("w:document"), q("w:hdr"), q("w:ftr")}
    stories = {name: story_text(root) for name, root in trees.items() if root.tag in story_roots}
    field_inventory = {name: fields(root, limits=limits) for name, root in trees.items()}
    return package, {
        "referenceVersion": REFERENCE_VERSION,
        "template": title,
        "referencePages": pages,
        "sha256": package.sha256,
        "parts": {name: hashlib.sha256(value).hexdigest() for name, value in package.parts.items()},
        "stories": stories,
        "fields": {name: values for name, values in field_inventory.items() if values},
        "scope": "Exact unmodified accepted template; no replacement or general template admission",
    }
