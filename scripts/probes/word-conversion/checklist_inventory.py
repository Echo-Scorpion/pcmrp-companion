"""Read-only structural inventory, separate from permission to render a DOCX.

Uses the bounded ZIP/XML readers. A failed part stays explicitly uninspected;
no processing instruction, unknown XML or document content is removed to make
admission pass. The result is evidence for reviewing support, not an admission.
"""

import argparse
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

from docx_content import POLICY_VERSION, admit
from docx_envelope import AdmissionError, Limits, read_package
from docx_features import NS, fields
from docx_xml import inspect_parts

W = "{" + NS["w"] + "}"
A = "{" + NS["a"] + "}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
THEME_FONTS = {A + kind for kind in ("latin", "ea", "cs", "font")}
FIELD_TAGS = {W + kind for kind in ("fldSimple", "fldChar", "instrText")}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def inventory(data, *, limits=Limits()):
    """Report structural facts without calling a document model or renderer."""
    package = read_package(data, limits=limits)
    parts = {name: {"bytes": len(value), "sha256": sha256(value)} for name, value in package.parts.items()}
    trees, failures = inspect_parts(package, limits=limits)

    elements = Counter()
    attributes = defaultdict(set)
    fonts, themes, field_inventory, relationships, stories = [], [], [], [], {}
    symbols, field_failures = [], {}
    for name, tree in trees.items():
        try:
            markers = {id(node) for node in tree.iter() if node.tag in FIELD_TAGS}
            covered = Counter(id(node) for p in tree.iter(W + "p") for node in p.iter() if node.tag in FIELD_TAGS)
            if markers != covered.keys():
                raise AdmissionError("field-outside-paragraph")
            if any(count != 1 for count in covered.values()):
                raise AdmissionError("field-ambiguous-paragraph")
            field_inventory.extend({"part": name, "instruction": value} for value in fields(tree, limits=limits))
        except (AdmissionError, KeyError) as error:
            field_failures[name] = error.code if isinstance(error, AdmissionError) else "field-shape"
        text = []
        for node in tree.iter():
            elements[node.tag] += 1
            attributes[node.tag].update(node.attrib)
            if node.tag == W + "rFonts":
                fonts.append({"part": name, "references": dict(node.attrib)})
            elif node.tag == W + "font":
                fonts.append({"part": name, "declaredName": node.get(W + "name")})
            elif node.tag in THEME_FONTS:
                themes.append({"part": name, "attributes": dict(node.attrib)})
            elif node.tag == W + "sym":
                symbols.append({"part": name, "font": node.get(W + "font"), "fontSpecificChar": node.get(W + "char")})
            elif node.tag == W + "t":
                text.append(node.text or "")
            elif node.tag == REL:
                target = node.get("Target", "")
                relationships.append(
                    {
                        "part": name,
                        "type": node.get("Type"),
                        "mode": node.get("TargetMode", "Internal"),
                        # Rejected XML can contain a host path in any mode.
                        "targetSha256": sha256(target.encode()),
                    }
                )
        if text:
            joined = "".join(text)
            stories[name] = {
                "characters": len(joined),
                "sha256": sha256(joined.encode()),
                "codepoints": sorted({ord(character) for character in joined}),
            }
    try:
        admit(data, limits=limits)
        rejection = None
    except AdmissionError as error:
        rejection = error.code
    return {
        "sha256": package.sha256,
        "bytes": len(data),
        "parts": parts,
        "xmlFailures": dict(failures),
        "xmlInspectionComplete": not failures,
        "relationshipsComplete": not any(name.lower().endswith(".rels") for name in failures),
        "relationships": relationships,
        "elementCounts": dict(sorted(elements.items())),
        "attributeNames": {key: sorted(value) for key, value in sorted(attributes.items())},
        "fonts": fonts,
        "themeFonts": themes,
        "fields": field_inventory,
        "fieldFailures": field_failures,
        "fieldInspectionComplete": not failures and not field_failures,
        "symbolDependencies": symbols,
        "storySummaries": stories,
        "currentPolicyRejection": rejection,
        "policyVersion": POLICY_VERSION,
        "renderingAuthorized": False,
        "scope": "Bounded structural inventory only; incomplete parts remain unsupported",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New evidence directory; never overwrites")
    parser.add_argument("templates", nargs="+", type=Path)
    args = parser.parse_args()
    names = [path.name.casefold() for path in args.templates]
    if len(names) != len(set(names)) or any(path.suffix.lower() != ".docx" for path in args.templates):
        parser.error("Supply uniquely named DOCX files")
    args.output.mkdir(parents=True, exist_ok=False)
    results = []
    for path in args.templates:
        with path.open("rb") as source:
            data = source.read(Limits().archive_bytes + 1)
        row = inventory(data)
        with (args.output / path.name).open("xb") as target:
            target.write(data)
        row["name"] = path.name
        results.append(row)
    with (args.output / "inventory.json").open("x", encoding="utf-8") as target:
        json.dump({"templates": results}, target, indent=2, sort_keys=True)
        target.write("\n")
    print(json.dumps({"templates": len(results), "renderingAuthorized": False}))


if __name__ == "__main__":
    main()
