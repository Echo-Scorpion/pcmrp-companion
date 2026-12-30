"""Closed package types and internal relationship graph for checklist admission."""

import re
from dataclasses import dataclass
from types import MappingProxyType

from docx_envelope import AdmissionError, Limits, part_name

CT = "http://schemas.openxmlformats.org/package/2006/content-types"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml."
REL_MIME = "application/vnd.openxmlformats-package.relationships+xml"
KINDS = {
    WORD_MIME + "document.main+xml": "document",
    WORD_MIME + "header+xml": "header",
    WORD_MIME + "footer+xml": "footer",
    WORD_MIME + "styles+xml": "styles",
    WORD_MIME + "numbering+xml": "numbering",
    WORD_MIME + "settings+xml": "settings",
    WORD_MIME + "fontTable+xml": "fonts",
    "application/vnd.openxmlformats-officedocument.theme+xml": "theme",
    "application/vnd.openxmlformats-package.core-properties+xml": "core",
    "application/vnd.openxmlformats-officedocument.extended-properties+xml": "app",
    "application/vnd.openxmlformats-officedocument.custom-properties+xml": "custom",
    "image/png": "png",
    "image/jpeg": "jpeg",
    REL_MIME: "relationships",
}
EDGES = {
    OFFICE + "officeDocument": ({"root"}, "document"),
    OFFICE + "header": ({"document"}, "header"),
    OFFICE + "footer": ({"document"}, "footer"),
    OFFICE + "styles": ({"document"}, "styles"),
    OFFICE + "numbering": ({"document"}, "numbering"),
    OFFICE + "settings": ({"document"}, "settings"),
    OFFICE + "fontTable": ({"document"}, "fonts"),
    OFFICE + "theme": ({"document"}, "theme"),
    OFFICE + "image": ({"document", "header", "footer"}, "image"),
    REL + "/metadata/core-properties": ({"root"}, "core"),
    OFFICE + "extended-properties": ({"root"}, "app"),
    OFFICE + "custom-properties": ({"root"}, "custom"),
}


@dataclass(frozen=True)
class Graph:
    main_part: str
    kinds: object
    links: object


def _shape(node, tag, required, optional=()):
    if node.tag != tag or not set(required) <= node.attrib.keys() or node.attrib.keys() - set(required) - set(optional):
        raise AdmissionError("package-xml-shape")
    if (node.text or "").strip() or (node.tail or "").strip():
        raise AdmissionError("package-xml-shape")


def _target(owner, value):
    # Relative package URI, never a host filesystem path. Parent steps are
    # permitted only inside the package (e.g. a media link in a nested story).
    if not value or value.startswith("/") or not re.fullmatch(r"[A-Za-z0-9_\-./\[\]]+", value):
        raise AdmissionError("relationship-target")
    pieces = owner.split("/")[:-1] if owner else []
    for segment in value.split("/"):
        if segment == "..":
            if not pieces:
                raise AdmissionError("relationship-target")
            pieces.pop()
        elif segment in {"", "."}:
            raise AdmissionError("relationship-target")
        else:
            pieces.append(segment)
    return part_name("/".join(pieces))


def package_graph(package, trees, *, limits=Limits()):
    if "[Content_Types].xml" not in trees or "_rels/.rels" not in trees:
        raise AdmissionError("package-required-part")
    types = trees["[Content_Types].xml"]
    _shape(types, "{" + CT + "}Types", ())
    defaults, overrides = {}, {}
    for entry in types:
        if entry.tag == "{" + CT + "}Default":
            _shape(entry, entry.tag, ("Extension", "ContentType"))
            key = entry.attrib["Extension"]
            if not re.fullmatch(r"[a-z0-9]+", key) or key in defaults:
                raise AdmissionError("content-type-duplicate")
            defaults[key] = entry.attrib["ContentType"]
        elif entry.tag == "{" + CT + "}Override":
            _shape(entry, entry.tag, ("PartName", "ContentType"))
            raw = entry.attrib["PartName"]
            if not raw.startswith("/"):
                raise AdmissionError("content-type-name")
            key = part_name(raw[1:])
            if key not in package.parts or key in overrides:
                raise AdmissionError("content-type-name")
            overrides[key] = entry.attrib["ContentType"]
        else:
            raise AdmissionError("content-type-node")
        if len(entry) or entry.attrib["ContentType"] not in {*KINDS, "application/xml"}:
            raise AdmissionError("content-type-unsupported")
    kinds = {}
    for name in package.parts:
        if name == "[Content_Types].xml":
            continue
        mime = overrides.get(name, defaults.get(name.rsplit(".", 1)[-1]))
        if mime not in KINDS:
            raise AdmissionError("content-type-unsupported")
        kind = KINDS[mime]
        if (kind == "relationships") != name.endswith(".rels"):
            raise AdmissionError("content-type-extension")
        if kind not in {"png", "jpeg"} and name not in trees:
            raise AdmissionError("content-type-extension")
        if kind in {"png", "jpeg"} and name.rsplit(".", 1)[-1] not in ({"png"} if kind == "png" else {"jpg", "jpeg"}):
            raise AdmissionError("content-type-extension")
        kinds[name] = kind
    links, relation_files = {}, set()
    total = 0
    for name, kind in kinds.items():
        if kind != "relationships":
            continue
        if name == "_rels/.rels":
            owner = ""
        else:
            match = re.fullmatch(r"(?:(.+)/)?_rels/([^/]+)\.rels", name)
            if not match:
                raise AdmissionError("relationship-owner")
            owner = (match[1] + "/" if match[1] else "") + match[2]
            if owner not in kinds or kinds[owner] == "relationships":
                raise AdmissionError("relationship-owner")
        root = trees[name]
        _shape(root, "{" + REL + "}Relationships", ())
        relation_files.add(name)
        edges = {}
        singular = set()
        for edge in root:
            total += 1
            if total > limits.relationships:
                raise AdmissionError("relationship-limit")
            _shape(edge, "{" + REL + "}Relationship", ("Id", "Type", "Target"), ("TargetMode",))
            identity, rel_type = edge.attrib["Id"], edge.attrib["Type"]
            if len(edge) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", identity) or identity in edges:
                raise AdmissionError("relationship-id")
            if edge.attrib.get("TargetMode", "Internal") != "Internal":
                raise AdmissionError("relationship-external")
            if rel_type not in EDGES:
                raise AdmissionError("relationship-unsupported")
            if rel_type not in {OFFICE + "header", OFFICE + "footer", OFFICE + "image"}:
                if rel_type in singular:
                    raise AdmissionError("relationship-cardinality")
                singular.add(rel_type)
            target = _target(owner, edge.attrib["Target"])
            owners, destination = EDGES[rel_type]
            target_kind = kinds.get(target)
            if kinds.get(owner, "root") not in owners or (
                target_kind not in {"png", "jpeg"} if destination == "image" else target_kind != destination
            ):
                raise AdmissionError("relationship-kind")
            edges[identity] = (rel_type, target)
        links[owner] = MappingProxyType(edges)
    mains = [target for rel_type, target in links[""].values() if rel_type == OFFICE + "officeDocument"]
    if len(mains) != 1:
        raise AdmissionError("package-main")
    reached, pending = set(), [""]
    while pending:
        owner = pending.pop()
        for _, target in links.get(owner, {}).values():
            if target not in reached:
                reached.add(target)
                pending.append(target)
    if set(kinds) - relation_files != reached:
        raise AdmissionError("package-orphan")
    return Graph(mains[0], MappingProxyType(kinds), MappingProxyType(links))
