"""Namespace-aware XML limits and declaration rejection at the admission seam."""

from dataclasses import replace

import pytest
from docx_envelope import AdmissionError, Limits, read_package
from docx_xml import parse_parts
from test_docx_envelope import archive


def test_namespace_alias_and_utf16_document_are_parsed_as_expanded_names():
    xml = (
        '<?xml version="1.0" encoding="UTF-16"?><alias:one xmlns:alias="urn:one"><alias:two>ok</alias:two></alias:one>'
    )
    roots = parse_parts(read_package(archive([("one.xml", xml.encode("utf-16"))])))
    assert roots["one.xml"].tag == "{urn:one}one"
    assert roots["one.xml"][0].text == "ok"


@pytest.mark.parametrize(
    "xml",
    [
        '<!DOCTYPE a [<!ENTITY x "inert">]><a>&x;</a>',
        '<!DOCTYPE a SYSTEM "https://example.invalid/not-contacted"><a/>',
        "<?instruction inert?><a/>",
        '<a><include xmlns="http://www.w3.org/2001/XInclude" href="inert"/></a>',
    ],
)
def test_active_xml_forms_are_rejected_without_resolving_any_resource(xml):
    with pytest.raises(AdmissionError, match="^xml-forbidden$"):
        parse_parts(read_package(archive([("one.xml", xml.encode("utf-16"))])))


@pytest.mark.parametrize(
    ("xml", "limit", "maximum", "reason"),
    [
        ("<a><b/></a>", "xml_depth", 1, "xml-depth-limit"),
        ("<a><b/></a>", "xml_elements", 1, "xml-element-limit"),
        ('<a b="1" c="2"/>', "xml_attributes", 1, "xml-attribute-limit"),
        ('<a xmlns:b="b" xmlns:c="c"/>', "xml_attributes", 1, "xml-attribute-limit"),
        ('<a b="123"/>', "attribute_characters", 2, "xml-attribute-value-limit"),
        ("<a>123456789</a>", "xml_characters", 8, "xml-character-limit"),
        ("<a/>", "xml_bytes", 3, "xml-byte-limit"),
        ("<abc/>", "name_characters", 2, "xml-name-limit"),
    ],
)
def test_xml_limits_are_enforced_during_parse(xml, limit, maximum, reason):
    with pytest.raises(AdmissionError, match=f"^{reason}$"):
        parse_parts(read_package(archive([("one.xml", xml.encode())])), limits=replace(Limits(), **{limit: maximum}))


def test_xml_element_budget_covers_all_parts_including_unreferenced_parts():
    package = read_package(archive([("one.xml", b"<a/>"), ("unused.xml", b"<b/>")]))
    with pytest.raises(AdmissionError, match="^xml-element-limit$"):
        parse_parts(package, limits=replace(Limits(), xml_elements=1))
