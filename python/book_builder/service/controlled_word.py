"""Retain a passive DOCX as a single manual. No conversion, filesystem extraction or Office process."""

import posixpath
import re
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from lxml import etree

from .controlled_values import MAX_ORIGINAL, WORD_MIME

MAIN = "word/document.xml"
DOCUMENT = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
RELATIONS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
_ALLOWED_FIELD = re.compile(r"(?:PAGE|NUMPAGES|SECTIONPAGES|SECTION|DATE|TIME)(?:\s+.*)?", re.IGNORECASE)


def xml_tree(data):
    parser = etree.XMLParser(
        resolve_entities=False,
        load_dtd=False,
        no_network=True,
        huge_tree=False,
        collect_ids=False,
        remove_comments=True,
        remove_pis=True,
    )
    parsed = etree.fromstring(data, parser)
    if parsed.getroottree().docinfo.doctype:
        raise ValueError
    return parsed


def validate_relationships(name, tree, names, *, main_part=MAIN):
    if tree.tag != RELATIONS + "Relationships" or posixpath.basename(posixpath.dirname(name)) != "_rels":
        raise ValueError
    base = posixpath.dirname(posixpath.dirname(name))
    main = False
    for row in tree:
        kind = row.get("Type", "").rsplit("/", 1)[-1].casefold()
        target = row.get("Target", "")
        if (
            row.tag != RELATIONS + "Relationship"
            or row.get("TargetMode", "Internal") != "Internal"
            or kind in {"oleobject", "package", "attachedtemplate", "vbaproject", "afchunk", "control", "externallink"}
            or not target
            or any(ch in target for ch in "\\%?#:")
            or target.startswith("//")
        ):
            raise ValueError
        path = posixpath.normpath(posixpath.join(base, target)).lstrip("/")
        if path not in names:
            raise ValueError
        if kind == "officedocument":
            if name != "_rels/.rels" or path != main_part or main:
                raise ValueError
            main = True
    if name == "_rels/.rels" and not main:
        raise ValueError


def _part(name, data, names):
    tree = xml_tree(data)
    if name.endswith(".rels"):
        validate_relationships(name, tree, names)
        return
    if name == "[Content_Types].xml":
        if tree.tag != TYPES + "Types":
            raise ValueError
        matches = [node.get("ContentType") for node in tree if node.get("PartName") == "/" + MAIN]
        if matches != [WORD_MIME + ".main+xml"]:
            raise ValueError
        if any(
            re.search(r"macroenabled|activex|vbaproject|oleobject", node.get("ContentType", ""), re.I) for node in tree
        ):
            raise ValueError
        return
    if name == MAIN and (tree.tag != DOCUMENT + "document" or tree.find(DOCUMENT + "body") is None):
        raise ValueError
    for node in tree.iter():
        key = etree.QName(node).localname.casefold()
        if key in (
            "altchunk",
            "oleobject",
            "control",
            "object",
            "attachedtemplate",
            "subdoc",
            "databinding",
            "mailmerge",
            "delinstrtext",
        ):
            raise ValueError
        if key in {"instrtext", "fldsimple"}:
            instruction = node.text if key == "instrtext" else node.get(DOCUMENT + "instr")
            if not _ALLOWED_FIELD.fullmatch((instruction or "").strip()):
                raise ValueError
        if key in {"imagedata", "image", "include", "frame", "script"} and any(
            etree.QName(attr).localname.casefold() in {"src", "href"} for attr in node.attrib
        ):
            raise ValueError


def validate_word(data, verify_image):
    if not data.startswith(b"PK\x03\x04") or data[-22:-18] != b"PK\x05\x06":
        raise ValueError
    with ZipFile(BytesIO(data)) as package:
        members = package.infolist()
        names = {entry.filename for entry in members}
        if (
            not 3 <= len(members) <= 2048
            or len({name.casefold() for name in names}) != len(members)
            or not {MAIN, "[Content_Types].xml", "_rels/.rels"}.issubset(names)
        ):
            raise ValueError
        budget = 24 * 1024 * 1024
        for entry in members:
            name = entry.filename
            if (
                entry.flag_bits & 1
                or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                or name != entry.orig_filename
                or len(name) > 255
                or not 0 < entry.file_size <= min(MAX_ORIGINAL, budget)
                or not re.fullmatch(r"[a-zA-Z0-9_./\[\] -]+\.(?:xml|rels|jpe?g|png)", name)
                or name.startswith("/")
                or ".." in name
                or "//" in name
                or "/./" in name
                or any(word in name.casefold() for word in ("vbaproject", "activex", "embeddings/", "macros/"))
            ):
                raise ValueError
            budget -= entry.file_size
        for entry in members:
            content = package.read(entry)
            name = entry.filename
            if len(content) != entry.file_size:
                raise ValueError
            if name.endswith((".xml", ".rels")):
                _part(name, content, names)
            else:
                # The default Word template has one alignment byte after EOI
                # in its summary thumbnail. Validate it without changing the
                # archived original or relaxing standalone image validation.
                if name == "docProps/thumbnail.jpeg" and content.endswith(b"\xff\xd9\0"):
                    content = content[:-1]
                verify_image(content, "image/png" if name.endswith(".png") else "image/jpeg")
    return 1
