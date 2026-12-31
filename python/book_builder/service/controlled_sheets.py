"""Check a passive XLSX package without invoking Excel, following links or extracting files."""

import re
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from lxml import etree

from .controlled_values import XLSX_MIME
from .controlled_word import TYPES, validate_relationships, xml_tree

_BOOK = "xl/workbook.xml"
_SHEET = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_RID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_UNSAFE = re.compile(
    r"(?:\b(?:webservice|hyperlink|filterxml|rtd|call|exec|register|dde|run|evaluate)\s*\(|[|]|\[[^]]+](?:[^!]*!))",
    re.I,
)
_ACTIVE_PART = re.compile(
    r"vba|macro|activex|oleobject|connections|embeddings|external|customui|querytables|ctrlprops", re.I
)


def _parts(archive):
    parts = archive.infolist()
    names = {part.filename for part in parts}
    if (
        not 5 <= len(parts) <= 2048
        or len({name.casefold() for name in names}) != len(parts)
        or not {_BOOK, "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels"}.issubset(names)
    ):
        raise ValueError
    remaining = 64 * 1024 * 1024
    for part in parts:
        name = part.filename
        if (
            part.flag_bits & 1
            or part.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
            or name != part.orig_filename
            or len(name) > 255
            or not re.fullmatch(r"[a-zA-Z0-9_./\[\] -]+(?:/|\.(?:xml|rels|jpe?g|png))", name)
            or name.startswith("/")
            or ".." in name
            or "//" in name
            or "/./" in name
            or _ACTIVE_PART.search(name)
            or part.file_size > min(24 * 1024 * 1024, remaining)
            or bool(part.file_size) == part.is_dir()
        ):
            raise ValueError
        remaining -= part.file_size
    return names


def validate_workbook(data, verify_image):
    if not data.startswith(b"PK\x03\x04") or data[-22:-18] != b"PK\x05\x06":
        raise ValueError
    with ZipFile(BytesIO(data)) as archive:
        names = _parts(archive)
        sheet_ids = set()
        linked = set()
        for part in archive.infolist():
            name = part.filename
            if part.is_dir():
                continue
            content = archive.read(part)
            if len(content) != part.file_size:
                raise ValueError
            if not name.endswith((".xml", ".rels")):
                verify_image(content, "image/png" if name.endswith(".png") else "image/jpeg")
                continue
            root = xml_tree(content)
            if name.endswith(".rels"):
                validate_relationships(name, root, names, main_part=_BOOK)
                for link in root:
                    if _ACTIVE_PART.search(link.get("Type", "")):
                        raise ValueError
                    if name == "xl/_rels/workbook.xml.rels" and link.get("Type", "").endswith("/worksheet"):
                        if not link.get("Target", "").lstrip("/").removeprefix("xl/").startswith("worksheets/"):
                            raise ValueError
                        linked.add(link.get("Id"))
            elif name == "[Content_Types].xml":
                if (
                    root.tag != TYPES + "Types"
                    or [row.get("ContentType") for row in root if row.get("PartName") == "/" + _BOOK]
                    != [XLSX_MIME + ".main+xml"]
                    or any(_ACTIVE_PART.search(row.get("ContentType", "")) for row in root)
                ):
                    raise ValueError
            elif name == _BOOK:
                if root.tag != _SHEET + "workbook":
                    raise ValueError
                sheets = root.findall(_SHEET + "sheets/" + _SHEET + "sheet")
                sheet_ids = {sheet.get(_RID) for sheet in sheets}
                if not 1 <= len(sheets) <= 128 or None in sheet_ids or len(sheet_ids) != len(sheets):
                    raise ValueError
            elif name.startswith("xl/worksheets/") and root.tag != _SHEET + "worksheet":
                raise ValueError
            for node in root.iter():
                key = etree.QName(node).localname.casefold()
                if key in {"externalreference", "oleobject", "ddeitem", "ddelink", "webpublishitem", "control"}:
                    raise ValueError
                if key in {"f", "formula", "definedname", "formula1", "formula2"} and _UNSAFE.search(node.text or ""):
                    raise ValueError
        if not sheet_ids.issubset(linked):
            raise ValueError
    return 1
