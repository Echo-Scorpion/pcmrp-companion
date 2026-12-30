"""Inventory must distinguish incomplete inspection from admitted content."""

import io
import zipfile
from dataclasses import replace

import pytest
from checklist_inventory import inventory
from docx_envelope import AdmissionError, Limits
from inert_document import bootstrap_bytes


def augmented(part, content):
    stream = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(bootstrap_bytes(letter=True))) as original:
        with zipfile.ZipFile(stream, "w") as target:
            for item in original.infolist():
                target.writestr(item.filename, original.read(item.filename))
            target.writestr(part, content)
    return stream.getvalue()


def test_passive_inventory_is_not_render_authorization():
    report = inventory(bootstrap_bytes(letter=True))
    assert report["currentPolicyRejection"] is None
    assert report["xmlInspectionComplete"]
    assert report["relationshipsComplete"]
    assert not report["renderingAuthorized"]
    assert report["storySummaries"]["word/document.xml"]["characters"] > 0


def test_metadata_pi_remains_rejected_without_concealing_other_parts():
    report = inventory(augmented("customXml/item1.xml", b"<?mso-contentType?><metadata/>"))
    assert report["currentPolicyRejection"] == "xml-forbidden"
    assert report["xmlFailures"] == {"customXml/item1.xml": "xml-forbidden"}
    assert not report["xmlInspectionComplete"]
    assert report["relationshipsComplete"]
    assert report["storySummaries"]["word/document.xml"]["characters"] > 0


@pytest.mark.parametrize("suffix", ["rels", "RELS"])
def test_malformed_relationships_are_explicitly_incomplete(suffix):
    report = inventory(augmented("word/_rels/document.xml." + suffix, b"<broken>"))
    assert not report["relationshipsComplete"]
    assert report["currentPolicyRejection"] == "xml-malformed"


@pytest.mark.parametrize("mode", ["External", "Internal", "unknown", None])
@pytest.mark.parametrize("target", ["https://example.invalid/private-file", r"\\server\private-file"])
def test_relationship_does_not_disclose_target_or_imply_admission(mode, target):
    mode_attribute = f'TargetMode="{mode}"' if mode else ""
    xml = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="external" Type="unsupported" {mode_attribute} Target="' + target + '"/></Relationships>'
    )
    report = inventory(augmented("word/_rels/document.xml.rels", xml.encode()))
    external = next(row for row in report["relationships"] if row["type"] == "unsupported")
    assert "target" not in external
    assert len(external["targetSha256"]) == 64
    assert report["currentPolicyRejection"] is not None
    assert target not in str(report)


def test_corrupt_container_never_reaches_xml_inventory():
    with pytest.raises(AdmissionError, match="^zip-end$"):
        inventory(b"not a package")


@pytest.mark.parametrize("budget", ["xml_elements", "xml_characters"])
def test_inventory_keeps_package_wide_xml_budget(budget):
    # Every part fits individually, but collectively exceeds the budget.
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as target:
        for index in range(3):
            target.writestr(f"part{index}.xml", b"<root>" + b"<x/>" * 30 + b"</root>")
    report = inventory(stream.getvalue(), limits=replace(Limits(), **{budget: 50}))
    assert not report["xmlInspectionComplete"]
    assert report["xmlFailures"]
    assert sum(report["elementCounts"].values()) <= 50


def story(content):
    return augmented(
        "word/header1.xml",
        (
            '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + content + "</w:hdr>"
        ).encode(),
    )


def test_symbol_dependencies_are_distinct_from_unicode_text():
    report = inventory(story('<w:p><w:r><w:sym w:font="SyntheticSymbolFont" w:char="F0A8"/></w:r></w:p>'))
    assert report["symbolDependencies"] == [
        {"part": "word/header1.xml", "font": "SyntheticSymbolFont", "fontSpecificChar": "F0A8"}
    ]
    assert "word/header1.xml" not in report["storySummaries"]


@pytest.mark.parametrize(
    "content",
    [
        '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>',
        '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PA</w:instrText></w:r>'
        '<w:r><w:instrText>GE </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r>',
    ],
)
def test_simple_and_split_complex_fields_are_reconstructed(content):
    report = inventory(story("<w:p>" + content + "</w:p>"))
    assert report["fields"] == [{"part": "word/header1.xml", "instruction": "PAGE"}]
    assert report["fieldInspectionComplete"]


@pytest.mark.parametrize(
    "content",
    [
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>',
        "<w:p><w:fldSimple><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>",
        '<w:p><w:fldSimple w:instr="DOCPROPERTY unsupported"/></w:p>',
        '<w:fldSimple w:instr="PAGE"/>',
    ],
)
def test_unresolved_fields_are_explicitly_incomplete(content):
    report = inventory(story(content))
    assert not report["fieldInspectionComplete"]
    assert "word/header1.xml" in report["fieldFailures"]


def test_field_in_nested_textbox_paragraph_is_not_counted_twice():
    report = inventory(
        story(
            "<w:p><w:r><w:pict><w:txbxContent><w:p>"
            '<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>'
            "</w:p></w:txbxContent></w:pict></w:r></w:p>"
        )
    )
    assert not report["fieldInspectionComplete"]
    assert report["fields"] == []
    assert report["fieldFailures"] == {"word/header1.xml": "field-ambiguous-paragraph"}
