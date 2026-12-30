"""Public, complete content-admission seam for the standalone DOCX proof."""

from dataclasses import dataclass

from docx_envelope import AdmissionError, Limits, Package, read_package
from docx_features import content_references, fields, q, story_text, validate_tree
from docx_images import image_inventory
from docx_package_graph import OFFICE, Graph, package_graph
from docx_xml import parse_parts

POLICY_VERSION = "checklist-docx-proof-2"


@dataclass(frozen=True)
class Admitted:
    package: Package
    graph: Graph
    inventory: dict

    @property
    def main_part(self):
        return self.graph.main_part


def admit(data, *, limits=Limits()):
    package = read_package(data, limits=limits)
    trees = parse_parts(package, limits=limits)
    graph = package_graph(package, trees, limits=limits)
    stories, images, field_inventory = {}, {}, {}
    for name, kind in graph.kinds.items():
        if kind == "relationships":
            continue
        if kind in {"png", "jpeg"}:
            images[name] = image_inventory(package.parts[name], kind, limits=limits)
            continue
        expected = {
            "document": "w:document",
            "header": "w:hdr",
            "footer": "w:ftr",
            "styles": "w:styles",
            "numbering": "w:numbering",
        }.get(kind)
        if expected is None:
            raise AdmissionError("feature-part")
        root = trees[name]
        validate_tree(root, expected)
        if kind in {"document", "header", "footer"}:
            stories[name] = story_text(root)
            found = fields(root, limits=limits)
            if found:
                field_inventory[name] = found
            for node in root.iter():
                reference = {
                    q("w:headerReference"): (q("r:id"), "header"),
                    q("w:footerReference"): (q("r:id"), "footer"),
                    q("a:blip"): (q("r:embed"), "image"),
                }.get(node.tag)
                if reference:
                    attribute, required = reference
                    target = graph.links.get(name, {}).get(node.attrib[attribute])
                    if target is None or target[0] != OFFICE + required:
                        raise AdmissionError("feature-relationship")
    content_references(trees, graph)
    return Admitted(package, graph, {"stories": stories, "images": images, "fields": field_inventory})
