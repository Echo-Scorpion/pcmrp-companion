"""Deterministic inert rejected-document fixtures; no Office or network access."""

import io
import struct
import warnings
import zipfile
from dataclasses import dataclass, field

from checklist_fixture import R, checklist_bytes, checklist_parts, package_bytes


@dataclass(frozen=True)
class Canary:
    name: str
    data: bytes
    reason: str
    limits: dict = field(default_factory=dict)


def archive(entries):
    stream = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # Intentional duplicate-name canary.
        with zipfile.ZipFile(stream, "w") as package:
            for name, value in entries:
                package.writestr(zipfile.ZipInfo(name), value)
    return stream.getvalue()


def zip_canaries():
    for name, reason in (
        ("crc", "zip-content"),
        ("local-name", "zip-local"),
        ("compression", "zip-feature"),
        ("encryption", "zip-feature"),
        ("descriptor", "zip-feature"),
        ("local-size", "zip-local"),
        ("local-offset", "zip-local"),
        ("overlap", "zip-ranges"),
        ("directory-overlap", "zip-ranges"),
        ("declared-inflation", "inflated-limit"),
    ):
        data = bytearray(archive([("one.xml", b"<one/>"), ("two.xml", b"<two/>")]))
        central = data.index(b"PK\x01\x02")
        if name == "crc":
            data[37] ^= 1
        elif name == "local-name":
            data[30] = ord("t")
        elif name in {"compression", "encryption", "descriptor"}:
            struct.pack_into(
                "<H",
                data,
                central + (10 if name == "compression" else 8),
                {"compression": 12, "encryption": 1, "descriptor": 8}[name],
            )
        elif name == "local-size":
            struct.pack_into("<I", data, 22, 0)
        elif name == "local-offset":
            struct.pack_into("<I", data, central + 42, 1)
        else:
            # Keep local/central sizes equal so overlap reaches the range check.
            size = {"overlap": 49, "directory-overlap": 100, "declared-inflation": 17 * 1024 * 1024}[name]
            for offset in (18, 22, central + 20, central + 24):
                struct.pack_into("<I", data, offset, size)
        yield Canary("zip-" + name, bytes(data), reason)
    for name, names in (("duplicate", ("one.xml", "one.xml")), ("case-alias", ("one.xml", "ONE.xml"))):
        yield Canary("zip-" + name, archive([(value, b"x") for value in names]), "duplicate-part")
    for label, name in (("traversal", "../one.xml"), ("absolute", "/one.xml"), ("encoded", "one%20.xml")):
        yield Canary("zip-" + label, archive([(name, b"x")]), "package-name")
    yield Canary("zip-trailing", checklist_bytes() + b"INERT", "zip-end")


def fixtures():
    """Small immutable inputs; lower limits exercise boundaries without huge allocations."""
    for name, part, old, new, reason in CASES:
        yield Canary(name, changed(part, old, new), reason)
    for control in ("cr", "noBreakHyphen"):
        yield Canary(
            "field-control-" + control,
            changed("word/footer1.xml", "> PA</w:instrText>", "> PA</w:instrText><w:" + control + "/>"),
            "field-boundary",
        )
    yield from zip_canaries()
    for label, part, mime in (
        ("unused-vba", "word/vbaProject.bin", "application/vnd.ms-office.vbaProject"),
        ("unused-ole", "word/embeddings/ole.bin", "application/vnd.openxmlformats-officedocument.oleObject"),
        ("unused-svg", "word/media/inert.svg", "image/svg+xml"),
    ):
        parts = checklist_parts()
        parts[part] = b"INERT MARKER ONLY; no executable content"
        parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(
            "</Types>", f'<Override PartName="/{part}" ContentType="{mime}"/></Types>'
        )
        yield Canary(label, package_bytes(parts), "content-type-unsupported")
    for label, xml in (
        ("entity", '<!DOCTYPE a [<!ENTITY x "inert">]><a>&x;</a>'),
        ("external-dtd", '<!DOCTYPE a SYSTEM "https://example.invalid/not-contacted"><a/>'),
        ("processing-instruction", "<?instruction inert?><a/>"),
        ("xinclude", '<a><include xmlns="http://www.w3.org/2001/XInclude" href="inert"/></a>'),
    ):
        for encoding in ("utf-8", "utf-16"):
            parts = checklist_parts()
            parts["unused.xml"] = ('<?xml version="1.0" encoding="' + encoding + '"?>' + xml).encode(encoding)
            yield Canary(label + "-" + encoding, package_bytes(parts), "xml-forbidden")
    parts = checklist_parts()
    parts["word/footer1.xml"] = (
        parts["word/footer1.xml"]
        .replace("xmlns:w=", "xmlns:alias=")
        .replace("w:", "alias:")
        .replace("NUMPAGES", "HYPERLINK")
    )
    yield Canary("aliased-field", package_bytes(parts), "feature-value")
    for extension in ("png", "jpg"):
        parts = checklist_parts()
        parts["word/media/marker." + extension] += b"INERT TRAILING MARKER"
        yield Canary("trailing-" + extension, package_bytes(parts), "image-structure")
    yield Canary("unsupported-drawing", changed("word/document.xml", "wp:inline", "wp:anchor"), "feature-children")
    positive = checklist_bytes()
    for limit, value, reason in (
        ("archive_bytes", len(positive) - 1, "archive-limit"),
        ("entries", 9, "entry-limit"),
        ("part_bytes", 1, "inflated-limit"),
        ("inflated_bytes", 1, "inflated-limit"),
        ("xml_bytes", 1, "xml-byte-limit"),
        ("xml_depth", 1, "xml-depth-limit"),
        ("xml_elements", 1, "xml-element-limit"),
        ("xml_attributes", 1, "xml-attribute-limit"),
        ("xml_characters", 1, "xml-character-limit"),
        ("name_characters", 1, "xml-name-limit"),
        ("attribute_characters", 1, "xml-attribute-value-limit"),
        ("relationships", 1, "relationship-limit"),
        ("image_pixels", 63, "image-dimension-limit"),
        ("image_dimension", 7, "image-dimension-limit"),
        ("field_characters", 3, "field-instruction-limit"),
    ):
        yield Canary("limit-" + limit, positive, reason, {limit: value})


def changed(part, old, new):
    parts = checklist_parts()
    assert old in parts[part]
    parts[part] = parts[part].replace(old, new)
    return package_bytes(parts)


CASES = [
    (
        "external-https",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="https://example.invalid/inert" TargetMode="External"',
        "relationship-external",
    ),
    (
        "external-file",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="file:///C:/inert-marker" TargetMode="External"',
        "relationship-external",
    ),
    (
        "external-unc",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="\\\\inert.invalid\\marker"',
        "relationship-target",
    ),
    (
        "external-without-mode",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="https://example.invalid/inert"',
        "relationship-target",
    ),
    (
        "encoded-target",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="media/%6dark er.png"',
        "relationship-target",
    ),
    (
        "fragment-target",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="media/marker.png#one"',
        "relationship-target",
    ),
    (
        "escaping-target",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="../../outside.png"',
        "relationship-target",
    ),
    (
        "missing-target",
        "word/_rels/document.xml.rels",
        'Target="media/marker.png"',
        'Target="media/absent.png"',
        "relationship-kind",
    ),
    ("duplicate-id", "word/_rels/document.xml.rels", 'Id="jpeg"', 'Id="png"', "relationship-id"),
    (
        "attached-template",
        "word/_rels/document.xml.rels",
        f'Type="{R}/image"',
        f'Type="{R}/attachedTemplate"',
        "relationship-unsupported",
    ),
    (
        "ole-relationship",
        "word/_rels/document.xml.rels",
        f'Type="{R}/image"',
        f'Type="{R}/oleObject"',
        "relationship-unsupported",
    ),
    ("dual-link-embed", "word/document.xml", 'r:embed="png"', 'r:embed="png" r:link="jpeg"', "feature-attribute"),
    ("wrong-image-id", "word/document.xml", 'r:embed="png"', 'r:embed="styles"', "feature-relationship"),
    ("altchunk", "word/document.xml", "<w:body>", '<w:body><w:altChunk r:id="png"/>', "feature-children"),
    ("object", "word/document.xml", "<w:body>", "<w:body><w:object/>", "feature-children"),
    ("active-attribute", "word/document.xml", "<w:body>", '<w:body w:unknown="inert">', "feature-attribute"),
    ("revision", "word/document.xml", "<w:body>", "<w:body><w:ins/>", "feature-children"),
    ("custom-xml", "word/document.xml", "<w:body>", "<w:body><w:customXml/>", "feature-children"),
    ("unknown-namespace", "word/document.xml", "<w:body>", '<w:body><x:any xmlns:x="urn:inert"/>', "feature-children"),
    ("field-include", "word/footer1.xml", 'w:instr=" NUMPAGES "', 'w:instr=" INCLUDETEXT inert "', "feature-value"),
    (
        "field-switch",
        "word/footer1.xml",
        'w:instr=" NUMPAGES "',
        'w:instr=" NUMPAGES \\* MERGEFORMAT "',
        "feature-value",
    ),
    ("split-dde", "word/footer1.xml", "> PA</w:instrText>", "> DDE</w:instrText>", "field-instruction"),
    ("nested-field", "word/footer1.xml", 'w:fldCharType="separate"', 'w:fldCharType="begin"', "field-boundary"),
    ("unbalanced-field", "word/footer1.xml", '<w:r><w:fldChar w:fldCharType="end"/></w:r>', "", "field-nested"),
    (
        "orphan-instruction",
        "word/footer1.xml",
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        "",
        "field-orphan-instruction",
    ),
    (
        "orphan-boundary",
        "word/footer1.xml",
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
        "field-boundary",
    ),
]
