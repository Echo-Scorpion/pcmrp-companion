use super::preview;
use serde_json::json;
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

fn package(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, xml) in parts {
        zip.start_file(*name, options).expect("fixture part");
        zip.write_all(xml.as_bytes()).expect("fixture XML");
    }
    zip.finish().expect("fixture ZIP").into_inner()
}

#[test]
fn word_keeps_paragraphs_and_table_cells_in_reading_order() {
    let bytes = package(&[
        (
            "word/document.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?>
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body>
                <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="4320"/></w:tabs></w:pPr>
                     <w:r><w:t xml:space="preserve">Part </w:t></w:r>
                     <w:r><w:t>A &amp; B&#x21;</w:t><w:tab/><w:t>✓</w:t><w:br/><w:t>Rev 1</w:t></w:r></w:p>
                <w:tbl><w:tr>
                  <w:tc><w:p><w:r><w:t>0012</w:t></w:r></w:p></w:tc>
                  <w:tc><w:p/></w:tc>
                  <w:tc><w:p><w:r><w:t>Notes</w:t></w:r></w:p>
                        <w:p><w:r><w:t>Approved</w:t></w:r></w:p></w:tc>
                </w:tr></w:tbl>
                <w:p><w:r><w:t>End</w:t></w:r></w:p>
              </w:body>
            </w:document>"#,
        ),
        ("word/vbaProject.bin", "never read"),
    ]);
    assert_eq!(
        preview("docx", &bytes),
        Ok(json!({
            "kind": "office",
            "sections": [{"title":"Document","rows":[
                ["Part A & B!\t✓\nRev 1"], ["0012","","Notes\nApproved"], ["End"]
            ]}],
            "truncated": false
        }))
    );
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    assert_eq!(
        crate::library::procedure_text(&encoded).unwrap(),
        json!({
            "paragraphs":["Part A & B!\t✓\nRev 1","0012\t\tNotes\nApproved","End"]
        })
    );
}

#[test]
fn word_import_refuses_a_partial_instruction_or_missing_source() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let xml = format!(
        r#"<document><body><p><r><t>{}</t></r></p></body></document>"#,
        "x".repeat(4500)
    );
    let bytes = package(&[("word/document.xml", &xml)]);
    assert_eq!(
        crate::library::procedure_text(&STANDARD.encode(bytes)),
        Err("procedure-length")
    );
    assert!(crate::library::procedure_text("").is_err());
    assert!(crate::library::procedure_text("broken").is_err());
}

#[test]
fn powerpoint_follows_slide_ids_and_reads_only_slide_paragraphs_and_tables() {
    let bytes = package(&[
        (
            "ppt/presentation.xml",
            r#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
          <p:extLst><p:ext><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
            <p14:section><p14:sldIdLst><p14:sldId id="257"/></p14:sldIdLst></p14:section>
          </p14:sectionLst></p:ext></p:extLst>
        </p:presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="/ppt/slides/slide3.xml"/>
          <Relationship Id="rId9" TargetMode="External" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/unused"/>
        </Relationships>"#,
        ),
        (
            "ppt/slides/slide1.xml",
            r#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld>
            <a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Stock</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:p><a:r><a:t>2</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>
        </p:cSld></p:sld>"#,
        ),
        ("ppt/slides/slide2.xml", "<sld><p><t>orphan</t></p></sld>"),
        (
            "ppt/slides/slide3.xml",
            r#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
            <p:sp><p:txBody><a:p><a:r><a:t>Shop</a:t></a:r><a:br/><a:r><a:t>floor</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#,
        ),
    ]);
    assert_eq!(
        preview("pptx", &bytes),
        Ok(json!({
            "kind":"office","sections":[
                {"title":"Slide 1","rows":[["Shop\nfloor"]]},
                {"title":"Slide 2","rows":[["Stock","2"]]}
            ],"truncated":false
        }))
    );
}

#[test]
fn excel_uses_visible_tab_order_and_reconstructs_sparse_rows_from_cached_values() {
    let bytes = package(&[
        (
            "xl/workbook.xml",
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <sheets>
                <sheet name="WIP &amp; Stock" sheetId="7" r:id="rId2"/>
                <sheet name="Hidden" sheetId="1" r:id="rId9" state="veryHidden"/>
                <sheet name="Notes" sheetId="3" r:id="rId1"/>
            </sheets>
        </workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
          <Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet9.xml"/>
        </Relationships>"#,
        ),
        (
            "xl/sharedStrings.xml",
            r#"<sst><si><t>unused</t></si>
            <si><r><t>On </t></r><r><t>hand</t></r><rPh><t>annotation</t></rPh></si>
        </sst>"#,
        ),
        (
            "xl/worksheets/sheet2.xml",
            r#"<worksheet><cols><col min="2" max="2" hidden="1"/></cols><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Part</t></is></c><c r="C1" t="s"><v>1</v></c></row>
          <row r="2"><c r="A2" t="str"><v>0012</v></c><c r="B2"><v>909</v></c><c r="C2"><f>SUM(D2:E2)</f><v>12.5</v></c>
            <c r="D2" t="b"><v>1</v></c><c r="E2" t="b"><v>0</v></c></row>
          <row r="3" hidden="1"><c r="A3"><v>1234</v></c></row>
        </sheetData></worksheet>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            r#"<worksheet><sheetData><row>
            <c t="inlineStr"><is><r><t>Ready </t></r><r><t>✓</t></r></is></c>
            <c><f>WEBSERVICE("https://example.invalid/no")</f></c>
        </row></sheetData></worksheet>"#,
        ),
    ]);
    assert_eq!(
        preview("xlsx", &bytes),
        Ok(json!({
            "kind":"office","sections":[
                {"title":"WIP & Stock","rows":[["Part","","On hand"],["0012","","12.5","TRUE","FALSE"]]},
                {"title":"Notes","rows":[["Ready ✓",""]]}
            ],"truncated":false
        }))
    );
}

#[test]
fn invalid_or_over_budget_packages_fail_with_no_document_data_in_errors() {
    assert!(preview("docx", b"not a ZIP").is_err());
    let deep = format!(
        "<document>{}private{}</document>",
        "<p>".repeat(128),
        "</p>".repeat(128)
    );
    let large = format!("<document>{}</document>", " ".repeat(8 * 1024 * 1024));
    for xml in [
        "<document><p>private</p>",
        "<document><p>private</document>",
        "<other/>",
        "<document/>private",
        "<document/><document/>",
        "<document><p id='1' id='2'>private</p></document>",
        "<document><p><t>&unknown;</t></p></document>",
        "<!DOCTYPE document [<!ENTITY item SYSTEM 'file:///private'>]><document><p><t>&item;</t></p></document>",
        &deep,
        &large,
    ] {
        let error = preview("docx", &package(&[("word/document.xml", xml)])).expect_err("invalid preview");
        assert!(!error.contains("private"));
    }
}

#[test]
fn slide_references_must_resolve_to_internal_slide_xml() {
    for (slide, target) in [
        (r#"<sldId id="256"/>"#, r#"Target="slides/slide1.xml""#),
        (
            r#"<sldId id="256" r:id="rId1"/>"#,
            r#"TargetMode="External" Target="slides/slide1.xml""#,
        ),
        (
            r#"<sldId id="256" r:id="rId1"/>"#,
            r#"Target="slides/../slides/slide1.xml""#,
        ),
        (
            r#"<sldId id="256" r:id="rId1"/>"#,
            r#"Target="https://example.invalid/slides/slide1.xml""#,
        ),
    ] {
        let bytes = package(&[
            (
                "ppt/presentation.xml",
                &format!(
                    r#"<presentation xmlns:r="r"><sldIdLst>{slide}</sldIdLst></presentation>"#
                ),
            ),
            (
                "ppt/_rels/presentation.xml.rels",
                &format!(
                    r#"<Relationships>
                <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" {target}/>
            </Relationships>"#
                ),
            ),
            ("ppt/slides/slide1.xml", "<sld><p><t>private</t></p></sld>"),
        ]);
        assert!(preview("pptx", &bytes).is_err());
    }
}

#[test]
fn partial_word_preview_stays_on_unicode_boundaries_and_signals_omissions() {
    let text = "🏭".repeat(2000);
    let table = "<tc><p><t>part</t></p></tc>".repeat(100);
    let body = "<p><t>row</t></p>".repeat(500);
    let xml = format!(
        "<document><body><p><t>{text}</t></p><tbl><tr>{table}</tr></tbl>{body}</body></document>"
    );
    let result =
        preview("docx", &package(&[("word/document.xml", &xml)])).expect("partial document");
    assert_eq!(result["truncated"], true);
    let rows = result["sections"][0]["rows"]
        .as_array()
        .expect("document rows");
    assert_eq!(rows[0][0], "🏭".repeat(1024));
    assert_eq!(rows[1].as_array().expect("table row").len(), 32);
    assert_eq!(rows.len(), 300);
}

#[test]
fn repeated_excel_strings_cannot_expand_the_preview_past_the_text_budget() {
    let rows = r#"<row><c t="s"><v>0</v></c></row>"#.repeat(100);
    let bytes = workbook(
        "",
        &rows,
        "<styleSheet/>",
        &format!("<sst><si><t>{}</t></si></sst>", "x".repeat(5000)),
    );
    let result = preview("xlsx", &bytes).expect("limited spreadsheet");
    assert_eq!(result["truncated"], true);
    let rows = result["sections"][0]["rows"]
        .as_array()
        .expect("sheet rows");
    assert_eq!(rows.len(), 64);
    assert_eq!(rows[0][0], "x".repeat(4096));
}

#[test]
fn excel_formats_dated_cells_using_the_workbooks_calendar_and_leaves_plain_numbers_alone() {
    let styles = r#"<styleSheet>
        <numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/>
                 <numFmt numFmtId="165" formatCode="0 &quot;days&quot;"/></numFmts>
        <cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>
        <cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/>
                 <xf numFmtId="20"/><xf numFmtId="165"/></cellXfs>
    </styleSheet>"#;
    let rows = r#"<row><c><v>25569</v></c><c s="1"><v>25569</v></c>
        <c s="2"><v>45292.5</v></c><c s="3"><v>0.375</v></c>
        <c s="4"><v>15</v></c><c s="1"><v>1</v></c></row>"#;
    let dated = preview("xlsx", &workbook("", rows, styles, "<sst/>")).expect("1900 calendar");
    assert_eq!(
        dated["sections"][0]["rows"][0],
        json!([
            "25569",
            "1970-01-01",
            "2024-01-01 12:00:00",
            "09:00:00",
            "15",
            "1900-01-01"
        ])
    );
    let mac = workbook(
        r#"<workbookPr date1904="1"/>"#,
        r#"<row><c s="1"><v>0</v></c></row>"#,
        styles,
        "<sst/>",
    );
    assert_eq!(
        preview("xlsx", &mac).expect("1904 calendar")["sections"][0]["rows"][0],
        json!(["1904-01-01"])
    );
}

#[test]
fn implicit_excel_cells_follow_the_physical_column_even_after_preview_clipping() {
    // Reference names are independent examples on both sides of the 32-column boundary.
    // The cached value following a gap must stay at the next physical column.
    for (address, index) in [
        ("B1", 1),
        ("Z1", 25),
        ("AA1", 26),
        ("AE1", 30),
        ("AF1", 31),
        ("AG1", 32),
        ("BA1", 52),
    ] {
        for count in 1..=4 {
            let mut xml = format!(r#"<row><c><v>001</v></c><c r="{address}"><v>7</v></c>"#);
            let mut expected = vec!["001".to_string()];
            if index < 32 {
                expected.resize(index, String::new());
                expected.push("7".to_string());
            }
            for n in 1..=count {
                xml.push_str(&format!("<c><f>1+1</f><v>{n}</v></c>"));
                if index + n < 32 {
                    expected.push(n.to_string());
                }
            }
            xml.push_str("</row><row><c><v>002</v></c></row>");
            let bytes = workbook("", &xml, "<styleSheet/>", "<sst/>");
            let result = preview("xlsx", &bytes).unwrap();
            assert_eq!(result["truncated"], index + count >= 32);
            assert_eq!(
                result["sections"][0]["rows"],
                json!([expected, ["002"]]),
                "start {address}, {count} implicit cells"
            );
        }
    }
    // Smallest witness: a sparse row starts beyond the preview and the
    // following cell omits its address. Neither value is in column A.
    let rows = r#"<row><c r="AG1"><v>7</v></c><c><v>8</v></c></row>"#;
    let clipped = preview("xlsx", &workbook("", rows, "<styleSheet/>", "<sst/>")).unwrap();
    assert_eq!(clipped["sections"][0]["rows"], json!([]));
    assert_eq!(clipped["truncated"], true);
}

#[test]
fn office_cell_prefixes_end_on_whole_characters_at_the_utf8_limit() {
    for glyph in ["a", "é", "測", "🚧"] {
        for size in 4092..=4097 {
            let prefix = "x".repeat(size);
            let content = format!("{prefix}{glyph}");
            let xml = format!("<document><p><r><t>{content}</t></r></p></document>");
            let bytes = package(&[("word/document.xml", &xml)]);
            let result = preview("docx", &bytes).unwrap();
            let expected = if content.len() <= 4096 {
                content.as_str()
            } else {
                &prefix[..size.min(4096)]
            };
            assert_eq!(result["sections"][0]["rows"][0][0], expected);
            assert_eq!(result["truncated"], content.len() > 4096);
        }
    }
}

fn workbook(properties: &str, rows: &str, styles: &str, strings: &str) -> Vec<u8> {
    package(&[
        (
            "xl/workbook.xml",
            &format!(
                r#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            {properties}<sheets><sheet name="Stock" sheetId="1" r:id="rId1"/></sheets>
        </workbook>"#
            ),
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        </Relationships>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            &format!("<worksheet><sheetData>{rows}</sheetData></worksheet>"),
        ),
        ("xl/styles.xml", styles),
        ("xl/sharedStrings.xml", strings),
    ])
}
