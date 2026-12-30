"""Explicit initial XML feature grammar; unknown content is never discarded."""

import re

from docx_envelope import AdmissionError

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "xml": "http://www.w3.org/XML/1998/namespace",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
}


def q(name):
    prefix, local = name.split(":")
    return "{" + NS[prefix] + "}" + local


# Each row is (attributes and value rule, allowed child counts, text allowed).
# Required attribute names end in '!'. Counts are inclusive. These ordinary
# Python values are also serializable in the retained policy manifest.
RULES = {
    "w:document": ({}, {"w:body": (1, 1)}, False),
    "w:body": ({}, {"w:p": (0, 100_000), "w:sectPr": (1, 1)}, False),
    "w:p": ({}, {"w:r": (0, 100_000)}, False),
    "w:r": ({}, {"w:rPr": (0, 1), "w:t": (0, 100_000)}, False),
    "w:rPr": ({}, {"w:rFonts": (0, 1), "w:sz": (0, 1)}, False),
    "w:rFonts": ({"w:ascii": "font", "w:hAnsi": "font"}, {}, False),
    "w:sz": ({"w:val!": "integer:2:400"}, {}, False),
    "w:t": ({"xml:space": "enum:preserve,default"}, {}, True),
    "w:sectPr": ({}, {"w:pgSz": (0, 1), "w:pgMar": (0, 1)}, False),
    "w:pgSz": ({"w:w!": "integer:1440:31680", "w:h!": "integer:1440:31680"}, {}, False),
    "w:pgMar": ({"w:" + name + "!": "integer:0:31680" for name in ("top", "right", "bottom", "left")}, {}, False),
}

RULES.update(
    {
        "w:hdr": ({}, {"w:p": (1, 100_000), "w:tbl": (0, 1000)}, False),
        "w:ftr": ({}, {"w:p": (1, 100_000), "w:tbl": (0, 1000)}, False),
        "w:pPr": ({}, {key: (0, 1) for key in ("w:pStyle", "w:numPr", "w:pBdr", "w:jc", "w:spacing", "w:ind")}, False),
        "w:pStyle": ({"w:val!": "identifier"}, {}, False),
        "w:jc": ({"w:val!": "enum:left,right,center,both"}, {}, False),
        "w:spacing": ({"w:" + key: "integer:0:31680" for key in ("before", "after", "line")}, {}, False),
        "w:ind": ({"w:" + key: "integer:0:31680" for key in ("left", "right", "firstLine", "hanging")}, {}, False),
        "w:b": ({"w:val": "enum:0,1,true,false"}, {}, False),
        "w:i": ({"w:val": "enum:0,1,true,false"}, {}, False),
        "w:u": ({"w:val!": "enum:none,single,double"}, {}, False),
        "w:color": ({"w:val!": "color"}, {}, False),
        "w:tab": ({}, {}, False),
        "w:cr": ({}, {}, False),
        "w:noBreakHyphen": ({}, {}, False),
        "w:br": ({"w:type": "enum:page,column,textWrapping"}, {}, False),
        "w:headerReference": ({"w:type!": "enum:default,first,even", "r:id!": "identifier"}, {}, False),
        "w:footerReference": ({"w:type!": "enum:default,first,even", "r:id!": "identifier"}, {}, False),
        "w:tbl": ({}, {"w:tblPr": (0, 1), "w:tblGrid": (1, 1), "w:tr": (1, 1000)}, False),
        "w:tblPr": ({}, {"w:tblW": (0, 1), "w:tblBorders": (0, 1)}, False),
        "w:tblW": ({"w:w!": "integer:0:31680", "w:type!": "enum:dxa,auto"}, {}, False),
        "w:tblGrid": ({}, {"w:gridCol": (1, 64)}, False),
        "w:gridCol": ({"w:w!": "integer:1:31680"}, {}, False),
        "w:tr": ({}, {"w:tc": (1, 64)}, False),
        "w:tc": ({}, {"w:tcPr": (0, 1), "w:p": (1, 1000), "w:tbl": (0, 100)}, False),
        "w:tcPr": ({}, {"w:tcW": (0, 1), "w:gridSpan": (0, 1)}, False),
        "w:tcW": ({"w:w!": "integer:0:31680", "w:type!": "enum:dxa,auto"}, {}, False),
        "w:gridSpan": ({"w:val!": "integer:1:64"}, {}, False),
        "w:pBdr": ({}, {"w:" + key: (0, 1) for key in ("top", "left", "bottom", "right", "between")}, False),
        "w:tblBorders": (
            {},
            {"w:" + key: (0, 1) for key in ("top", "left", "bottom", "right", "insideH", "insideV")},
            False,
        ),
        "w:styles": ({}, {"w:style": (1, 256)}, False),
        "w:style": (
            {"w:type!": "enum:paragraph,character", "w:styleId!": "identifier", "w:default": "enum:0,1,true,false"},
            {"w:name": (1, 1), "w:basedOn": (0, 1), "w:pPr": (0, 1), "w:rPr": (0, 1)},
            False,
        ),
        "w:name": ({"w:val!": "label"}, {}, False),
        "w:basedOn": ({"w:val!": "identifier"}, {}, False),
        "w:numbering": ({}, {"w:abstractNum": (1, 128), "w:num": (1, 128)}, False),
        "w:abstractNum": ({"w:abstractNumId!": "integer:0:32767"}, {"w:lvl": (1, 9)}, False),
        "w:lvl": ({"w:ilvl!": "integer:0:8"}, {"w:start": (1, 1), "w:numFmt": (1, 1), "w:lvlText": (1, 1)}, False),
        "w:start": ({"w:val!": "integer:1:32767"}, {}, False),
        "w:numFmt": ({"w:val!": "enum:decimal,upperRoman,lowerRoman,upperLetter,lowerLetter,bullet"}, {}, False),
        "w:lvlText": ({"w:val!": "numbering-text"}, {}, False),
        "w:num": ({"w:numId!": "integer:1:32767"}, {"w:abstractNumId": (1, 1)}, False),
        "w:abstractNumId": ({"w:val!": "integer:0:32767"}, {}, False),
        "w:numPr": ({}, {"w:ilvl": (1, 1), "w:numId": (1, 1)}, False),
        "w:ilvl": ({"w:val!": "integer:0:8"}, {}, False),
        "w:numId": ({"w:val!": "integer:1:32767"}, {}, False),
        "w:fldChar": ({"w:fldCharType!": "enum:begin,separate,end"}, {}, False),
        "w:instrText": ({"xml:space": "enum:preserve,default"}, {}, True),
        "w:fldSimple": ({"w:instr!": "field"}, {"w:r": (1, 1000)}, False),
        "w:drawing": ({}, {"wp:inline": (1, 1)}, False),
        "wp:inline": ({}, {"wp:extent": (1, 1), "wp:docPr": (1, 1), "a:graphic": (1, 1)}, False),
        "wp:extent": ({"cx!": "integer:1:20116800", "cy!": "integer:1:20116800"}, {}, False),
        "wp:docPr": ({"id!": "integer:1:2147483647", "name!": "label"}, {}, False),
        "a:graphic": ({}, {"a:graphicData": (1, 1)}, False),
        "a:graphicData": ({"uri!": "enum:" + NS["pic"]}, {"pic:pic": (1, 1)}, False),
        "pic:pic": ({}, {"pic:nvPicPr": (1, 1), "pic:blipFill": (1, 1), "pic:spPr": (1, 1)}, False),
        "pic:nvPicPr": ({}, {"pic:cNvPr": (1, 1), "pic:cNvPicPr": (1, 1)}, False),
        "pic:cNvPr": ({"id!": "integer:1:2147483647", "name!": "label"}, {}, False),
        "pic:cNvPicPr": ({}, {}, False),
        "pic:blipFill": ({}, {"a:blip": (1, 1), "a:stretch": (1, 1)}, False),
        "a:blip": ({"r:embed!": "identifier"}, {}, False),
        "a:stretch": ({}, {"a:fillRect": (1, 1)}, False),
        "a:fillRect": ({}, {}, False),
        "pic:spPr": ({}, {"a:xfrm": (1, 1), "a:prstGeom": (1, 1)}, False),
        "a:xfrm": ({}, {"a:off": (1, 1), "a:ext": (1, 1)}, False),
        "a:off": ({"x!": "integer:0:0", "y!": "integer:0:0"}, {}, False),
        "a:ext": ({"cx!": "integer:1:20116800", "cy!": "integer:1:20116800"}, {}, False),
        "a:prstGeom": ({"prst!": "enum:rect"}, {"a:avLst": (1, 1)}, False),
        "a:avLst": ({}, {}, False),
    }
)
for side in ("top", "left", "bottom", "right", "between", "insideH", "insideV"):
    RULES["w:" + side] = (
        {
            "w:val!": "enum:single,double,dotted,dashed,nil",
            "w:sz": "integer:2:96",
            "w:space": "integer:0:31",
            "w:color": "color",
        },
        {},
        False,
    )
RULES["w:body"][1]["w:tbl"] = (0, 1000)
RULES["w:p"][1].update({"w:pPr": (0, 1), "w:fldSimple": (0, 1000)})
RULES["w:r"][1].update(
    {key: (0, 1000) for key in ("w:tab", "w:cr", "w:noBreakHyphen", "w:br", "w:drawing", "w:fldChar", "w:instrText")}
)
RULES["w:rPr"][1].update({key: (0, 1) for key in ("w:b", "w:i", "w:u", "w:color")})
RULES["w:sectPr"][1].update({"w:headerReference": (0, 3), "w:footerReference": (0, 3)})
RULES["w:pgMar"][0].update({"w:" + key: "integer:0:31680" for key in ("header", "footer", "gutter")})


def valid_value(value, rule):
    if rule.startswith("enum:"):
        return value in rule[5:].split(",")
    if rule.startswith("integer:"):
        _, low, high = rule.split(":")
        return (
            bool(re.fullmatch(r"-?[0-9]{1,10}", value))
            and str(int(value)) == value
            and int(low) <= int(value) <= int(high)
        )
    if rule == "font":
        return bool(re.fullmatch(r"[A-Za-z0-9 -]{1,64}", value))
    if rule == "identifier":
        return bool(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", value))
    if rule == "label":
        return 1 <= len(value) <= 128 and all(ord(char) >= 32 for char in value)
    if rule == "color":
        return value == "auto" or bool(re.fullmatch(r"[A-Fa-f0-9]{6}", value))
    if rule == "numbering-text":
        return bool(re.fullmatch(r"(?:%[1-9]|[ .()\-\u2022\u25a1]){1,16}", value))
    if rule == "field":
        return value.strip() in {"PAGE", "NUMPAGES"}
    raise RuntimeError("Unknown feature value rule")


def validate_tree(root, expected):
    if root.tag != q(expected):
        raise AdmissionError("feature-root")
    expanded = {q(tag): rule for tag, rule in RULES.items()}
    for node in root.iter():
        rule = expanded.get(node.tag)
        if rule is None:
            raise AdmissionError("feature-element")
        attrs, children, text_allowed = rule
        required = {q(key[:-1]) if ":" in key else key[:-1] for key in attrs if key.endswith("!")}
        values = {
            q(key.removesuffix("!")) if ":" in key else key.removesuffix("!"): value for key, value in attrs.items()
        }
        if not required <= node.attrib.keys() or node.attrib.keys() - values.keys():
            raise AdmissionError("feature-attribute")
        if any(not valid_value(value, values[key]) for key, value in node.attrib.items()):
            raise AdmissionError("feature-value")
        if (not text_allowed and (node.text or "").strip()) or (node.tail or "").strip():
            raise AdmissionError("feature-text")
        counts = {}
        for child in node:
            counts[child.tag] = counts.get(child.tag, 0) + 1
        allowed = {q(tag): count for tag, count in children.items()}
        if counts.keys() - allowed.keys() or any(
            not low <= counts.get(tag, 0) <= high for tag, (low, high) in allowed.items()
        ):
            raise AdmissionError("feature-children")
    for node in root.iter():
        _layout(node)


def story_text(root):
    return ["".join(visible_text(node) or "" for node in paragraph.iter()) for paragraph in root.iter(q("w:p"))]


def visible_text(node):
    """Match admitted Run.text characters; page/column breaks are not text."""
    if node.tag == q("w:t"):
        return node.text or ""
    if node.tag == q("w:noBreakHyphen"):
        return "-"
    if node.tag == q("w:tab"):
        return "\t"
    if node.tag == q("w:cr") or (
        node.tag == q("w:br") and node.attrib.get(q("w:type"), "textWrapping") == "textWrapping"
    ):
        return "\n"
    return None


def _layout(node):
    first = {q("w:p"): q("w:pPr"), q("w:r"): q("w:rPr"), q("w:tc"): q("w:tcPr")}.get(node.tag)
    if first and any(child.tag == first for child in list(node)[1:]):
        raise AdmissionError("feature-order")
    if node.tag == q("w:body") and node[-1].tag != q("w:sectPr"):
        raise AdmissionError("feature-order")
    if node.tag == q("w:tc") and node[-1].tag != q("w:p"):
        raise AdmissionError("feature-order")
    if node.tag == q("w:sectPr"):
        seen = set()
        for child in node:
            if child.tag in {q("w:headerReference"), q("w:footerReference")}:
                key = child.tag, child.attrib[q("w:type")]
                if key in seen:
                    raise AdmissionError("section-reference")
                seen.add(key)
    if node.tag == q("w:tbl"):
        tags = [child.tag for child in node]
        expected = ([q("w:tblPr")] if q("w:tblPr") in tags else []) + [q("w:tblGrid")]
        if tags[: len(expected)] != expected:
            raise AdmissionError("feature-order")
        width = len(node.find(q("w:tblGrid")))
        for row in node.findall(q("w:tr")):
            spans = []
            for cell in row:
                span = cell.find(q("w:tcPr") + "/" + q("w:gridSpan"))
                spans.append(int(span.attrib[q("w:val")]) if span is not None else 1)
            if sum(spans) != width:
                raise AdmissionError("table-grid")


def content_references(trees, graph):
    """Reject missing/ambiguous definitions rather than allowing importer repair."""
    styles, abstract, numbering = {}, {}, {}
    defaults, drawing_ids = set(), set()
    for name, kind in graph.kinds.items():
        if kind == "styles":
            for style in trees[name]:
                identity = style.attrib[q("w:styleId")]
                if identity in styles:
                    raise AdmissionError("style-identity")
                if style.attrib.get(q("w:default")) in {"1", "true"}:
                    style_type = style.attrib[q("w:type")]
                    if style_type in defaults:
                        raise AdmissionError("style-default")
                    defaults.add(style_type)
                base = style.find(q("w:basedOn"))
                styles[identity] = (style.attrib[q("w:type")], base.attrib[q("w:val")] if base is not None else None)
        elif kind == "numbering":
            for node in trees[name]:
                if node.tag == q("w:abstractNum"):
                    identity = node.attrib[q("w:abstractNumId")]
                    levels = [child.attrib[q("w:ilvl")] for child in node]
                    if identity in abstract or len(levels) != len(set(levels)):
                        raise AdmissionError("numbering-identity")
                    abstract[identity] = set(levels)
                else:
                    identity = node.attrib[q("w:numId")]
                    if identity in numbering:
                        raise AdmissionError("numbering-identity")
                    numbering[identity] = node[0].attrib[q("w:val")]
    for identity in styles:
        current, seen = identity, set()
        while current is not None:
            if current not in styles:
                raise AdmissionError("style-reference")
            if current in seen:
                raise AdmissionError("style-cycle")
            seen.add(current)
            current = styles[current][1]
    if any(target not in abstract for target in numbering.values()):
        raise AdmissionError("numbering-reference")
    for name, root in trees.items():
        if graph.kinds.get(name) not in {"document", "header", "footer", "styles"}:
            continue
        for node in root.iter():
            if node.tag == q("wp:docPr"):
                identity = node.attrib["id"]
                if identity in drawing_ids:
                    raise AdmissionError("drawing-identity")
                drawing_ids.add(identity)
            elif node.tag == q("w:pStyle"):
                target = styles.get(node.attrib[q("w:val")])
                if target is None or target[0] != "paragraph":
                    raise AdmissionError("style-reference")
            elif node.tag == q("w:numPr"):
                identity = node.find(q("w:numId")).attrib[q("w:val")]
                level = node.find(q("w:ilvl")).attrib[q("w:val")]
                if identity not in numbering or level not in abstract[numbering[identity]]:
                    raise AdmissionError("numbering-reference")


def fields(root, *, limits):
    found = []
    for paragraph in root.iter(q("w:p")):
        state, instruction = None, ""

        def visit(node, in_simple=False):
            nonlocal state, instruction
            if node.tag == q("w:fldSimple"):
                if state is not None or in_simple:
                    raise AdmissionError("field-nested")
                value = node.attrib[q("w:instr")]
                if len(value) > limits.field_characters or value.strip() not in {"PAGE", "NUMPAGES"}:
                    raise AdmissionError("field-instruction")
                found.append(value.strip())
                for child in node:
                    visit(child, True)
                return
            if node.tag == q("w:fldChar"):
                kind = node.attrib[q("w:fldCharType")]
                if in_simple:
                    raise AdmissionError("field-nested")
                if kind == "begin" and state is None:
                    state, instruction = "instruction", ""
                elif kind == "separate" and state == "instruction":
                    if instruction.strip() not in {"PAGE", "NUMPAGES"}:
                        raise AdmissionError("field-instruction")
                    found.append(instruction.strip())
                    state = "result"
                elif kind == "end" and state == "result":
                    state = None
                else:
                    raise AdmissionError("field-boundary")
            elif node.tag == q("w:instrText"):
                if in_simple or state != "instruction":
                    raise AdmissionError("field-orphan-instruction")
                instruction += node.text or ""
                if len(instruction) > limits.field_characters:
                    raise AdmissionError("field-instruction-limit")
            elif state == "instruction" and (visible_text(node) is not None or node.tag in {q("w:drawing"), q("w:br")}):
                raise AdmissionError("field-boundary")
            for child in node:
                visit(child, in_simple)

        visit(paragraph)
        if state is not None:
            raise AdmissionError("field-boundary")
    return found
