"""Bounded namespace-aware XML trees; no DTD, entities, resolver or XInclude."""

import hashlib
from types import MappingProxyType
from xml.etree import ElementTree
from xml.parsers import expat

from docx_envelope import AdmissionError, Limits

EXPAT_VERSION = expat.EXPAT_VERSION


def parse_parts(package, *, limits=Limits(), processing_instructions=None):
    """Parse every XML part with shared package limits, before format admission."""
    return _parse_parts(
        package,
        limits=limits,
        inspect=False,
        processing_instructions=processing_instructions,
    )[0]


def inspect_parts(package, *, limits=Limits()):
    """Retain per-part failures for inventory, sharing the same package budgets."""
    return _parse_parts(package, limits=limits, inspect=True)


def _parse_parts(package, *, limits, inspect, processing_instructions=None):
    trees, failures = {}, {}
    elements = characters = 0
    for name, data in package.parts.items():
        if not name.lower().endswith((".xml", ".rels")):
            continue
        if len(data) > limits.xml_bytes:
            if not inspect:
                raise AdmissionError("xml-byte-limit")
            failures[name] = "xml-byte-limit"
            continue
        parser = expat.ParserCreate(namespace_separator="}")
        parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
        parser.SetReparseDeferralEnabled(True)
        builder = ElementTree.TreeBuilder()
        depth = namespaces = 0
        allowed_instruction = (processing_instructions or {}).get(name)
        if allowed_instruction is not None and hashlib.sha256(data).hexdigest() != allowed_instruction[0]:
            raise AdmissionError("xml-processing-part-identity")

        def forbidden(*_):
            raise AdmissionError("xml-forbidden")

        def charge(value):
            nonlocal characters
            characters += len(value)
            if characters > limits.xml_characters:
                raise AdmissionError("xml-character-limit")

        def processing_instruction(target, value, allowed=allowed_instruction):
            if allowed is None or (target, value) != allowed[1:]:
                forbidden()
            charge(target)
            charge(value)

        def expanded(value):
            if len(value) > limits.name_characters:
                raise AdmissionError("xml-name-limit")
            charge(value)
            if value.startswith("http://www.w3.org/2001/XInclude}"):
                forbidden()
            return "{" + value if "}" in value else value

        def namespace(prefix, uri):
            nonlocal namespaces
            namespaces += 1
            if namespaces > limits.xml_attributes:
                raise AdmissionError("xml-attribute-limit")
            if len(prefix or "") > limits.name_characters or len(uri or "") > limits.name_characters:
                raise AdmissionError("xml-name-limit")
            charge(prefix or "")
            charge(uri or "")

        def start(tag, attributes, builder=builder):
            nonlocal elements, depth, namespaces
            depth += 1
            elements += 1
            if depth > limits.xml_depth:
                raise AdmissionError("xml-depth-limit")
            if elements > limits.xml_elements:
                raise AdmissionError("xml-element-limit")
            if len(attributes) + namespaces > limits.xml_attributes:
                raise AdmissionError("xml-attribute-limit")
            namespaces = 0
            converted = {}
            for key, value in attributes.items():
                if len(value) > limits.attribute_characters:
                    raise AdmissionError("xml-attribute-value-limit")
                charge(value)
                converted[expanded(key)] = value
            builder.start(expanded(tag), converted)

        def end(tag, builder=builder):
            nonlocal depth
            builder.end("{" + tag if "}" in tag else tag)
            depth -= 1

        def text(value, builder=builder):
            charge(value)
            builder.data(value)

        parser.StartElementHandler = start
        parser.EndElementHandler = end
        parser.CharacterDataHandler = text
        parser.StartNamespaceDeclHandler = namespace
        parser.StartDoctypeDeclHandler = forbidden
        parser.EntityDeclHandler = forbidden
        parser.ExternalEntityRefHandler = forbidden
        parser.ProcessingInstructionHandler = processing_instruction
        parser.CommentHandler = charge
        try:
            # Feed bounded chunks; callbacks enforce aggregate limits as parsed.
            for offset in range(0, len(data), 16384):
                parser.Parse(data[offset : offset + 16384], False)
            parser.Parse(b"", True)
            trees[name] = builder.close()
        except (expat.ExpatError, ElementTree.ParseError, AdmissionError) as error:
            code = error.code if isinstance(error, AdmissionError) else "xml-malformed"
            if not inspect:
                raise AdmissionError(code) from None
            failures[name] = code
    return MappingProxyType(trees), MappingProxyType(failures)
