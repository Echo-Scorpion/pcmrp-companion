//! Local, bounded Excel export. The WebView supplies table data only.
//! Workbook structure, cell types, styles and destination stay under native control.
use rust_xlsxwriter::{Format, FormatAlign, Workbook, XlsxError};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

const MAX_CELLS: usize = 1_000_000;
const MAX_TEXT_BYTES: usize = 24 * 1024 * 1024;
const INVALID: &str = "Invalid Excel workbook";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ExcelBook {
    name: String,
    sheets: Vec<Sheet>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sheet {
    name: String,
    columns: Vec<String>,
    rows: Vec<Vec<Cell>>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Cell {
    Text(String),
    Number(f64),
    Empty,
}

impl ExcelBook {
    pub(crate) fn parse(params: Value) -> Result<Self, &'static str> {
        let Self { name, sheets } = serde_json::from_value(params).map_err(|_| INVALID)?;
        if name.trim().is_empty() || name.len() > 320 || !(1..=8).contains(&sheets.len()) {
            return Err(INVALID);
        }
        let mut names = HashSet::new();
        let mut cells = 0;
        let mut bytes = 0;
        for sheet in &sheets {
            let columns = sheet.columns.len();
            if !(1..=64).contains(&columns)
                || sheet.rows.len() > 100_000
                || sheet.name.trim().is_empty()
                || sheet.name.encode_utf16().count() > 31
                || sheet.name.contains([':', '\\', '/', '?', '*', '[', ']'])
                || !names.insert(sheet.name.to_lowercase())
                || sheet
                    .columns
                    .iter()
                    .any(|s| s.trim().is_empty() || s.len() > 256)
            {
                return Err(INVALID);
            }
            cells += columns * (1 + sheet.rows.len());
            if cells > MAX_CELLS {
                return Err(INVALID);
            }
            for row in &sheet.rows {
                if row.len() != columns {
                    return Err(INVALID);
                }
                for cell in row {
                    if let Cell::Text(value) = cell {
                        bytes += value.len();
                        if bytes > MAX_TEXT_BYTES || value.encode_utf16().count() > 32_767 {
                            return Err(INVALID);
                        }
                    }
                }
            }
        }
        Ok(Self { name, sheets })
    }

    pub(crate) fn filename(&self) -> String {
        let stem: String = self
            .name
            .trim()
            .chars()
            .take(96)
            .map(|ch| {
                if ch.is_alphanumeric() || matches!(ch, ' ' | '-' | '_') {
                    ch
                } else {
                    '_'
                }
            })
            .collect();
        format!("Companion {stem}.xlsx")
    }

    pub(crate) fn encode(self) -> Result<Vec<u8>, XlsxError> {
        let mut book = Workbook::new();
        let header = Format::new()
            .set_bold()
            .set_background_color("163A53")
            .set_font_color("FFFFFF")
            .set_align(FormatAlign::VerticalCenter);
        let row = Format::new().set_align(FormatAlign::VerticalCenter);
        let band = row.clone().set_background_color("EEF5F9");
        let plain = [row, band];
        let wrapped = plain.clone().map(|style| style.set_text_wrap());
        for Sheet {
            name,
            columns,
            rows,
        } in self.sheets
        {
            let sheet = book.add_worksheet();
            sheet.set_name(name)?;
            sheet.set_tab_color("1776A5");
            sheet.set_freeze_panes(1, 1)?;
            sheet.set_row_height(0, 24)?;
            sheet.autofilter(0, 0, rows.len() as u32, columns.len() as u16 - 1)?;

            // Size from the values as well as the labels. Leave room for the filter arrows.
            let mut widths = Vec::with_capacity(columns.len());
            for (index, label) in columns.into_iter().enumerate() {
                widths.push(label.chars().count() + 5);
                sheet.write_string_with_format(0, index as u16, label, &header)?;
            }
            for (index, cells) in rows.into_iter().enumerate() {
                let band = index % 2;
                let line = index as u32 + 1;
                for (column, cell) in cells.into_iter().enumerate() {
                    let width = &mut widths[column];
                    let col = column as u16;
                    match cell {
                        Cell::Text(text) => {
                            *width = (*width).max(text.chars().take(56).count() + 2);
                            // No formulas, links, date parsing or numeric inference from text.
                            sheet.write_string_with_format(line, col, text, &wrapped[band])?;
                        }
                        Cell::Number(number) => {
                            *width = (*width).max(15);
                            sheet.write_number_with_format(line, col, number, &plain[band])?;
                        }
                        Cell::Empty => {
                            sheet.write_blank(line, col, &plain[band])?;
                        }
                    }
                }
            }
            for (index, width) in widths.into_iter().enumerate() {
                sheet.set_column_width(index as u16, width.clamp(12, 58) as f64)?;
            }
        }
        book.save_to_buffer()
    }
}

#[cfg(test)]
mod tests {
    use super::ExcelBook;
    use serde_json::{json, Value};
    use std::io::{Cursor, Read};

    fn workbook() -> Value {
        json!({
            "name":"BOM 001234",
            "sheets":[
                {"name":"Components","columns":["Part","Description","Usage","Lead time"],
                 "rows":[["001234","=2+3",0.095,null],["@literal","-WARNING",-2.0,5]]},
                {"name":"Details","columns":["Field","Value"],"rows":[["Notes","+test"]]}
            ]
        })
    }

    fn xml_reader(bytes: Vec<u8>) -> impl FnMut(&str) -> String {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        move |path: &str| {
            let mut xml = String::new();
            archive
                .by_name(path)
                .unwrap()
                .read_to_string(&mut xml)
                .unwrap();
            xml
        }
    }

    #[test]
    fn excel_workbook_keeps_identifiers_literal_and_quantities_numeric() {
        let book = ExcelBook::parse(workbook()).unwrap();
        assert_eq!(book.filename(), "Companion BOM 001234.xlsx");
        let mut part = xml_reader(book.encode().unwrap());
        let sheets = part("xl/workbook.xml");
        assert!(sheets.contains("name=\"Components\"") && sheets.contains("name=\"Details\""));
        let strings = part("xl/sharedStrings.xml");
        for text in ["001234", "=2+3", "@literal", "-WARNING", "+test"] {
            assert!(strings.contains(&format!(">{text}<")));
        }
        let rows = part("xl/worksheets/sheet1.xml");
        assert!(rows.contains("<v>0.095</v>"));
        assert!(rows.contains("<v>-2</v>"));
        assert!(!rows.contains("<f>"));
        assert!(rows.contains("state=\"frozen\""));
        assert!(rows.contains("autoFilter ref=\"A1:D3\""));
        assert!(!part("xl/worksheets/sheet2.xml").contains("<f>"));
    }

    #[test]
    #[ignore = "supply the Activity audit Playwright fixture via COMPANION_TEST_AUDIT_WORKBOOK"]
    fn procedure_audit_browser_selection_survives_xlsx_encoding() {
        let path = std::env::var_os("COMPANION_TEST_AUDIT_WORKBOOK").unwrap();
        let bytes = std::fs::read(path).unwrap();
        let book = ExcelBook::parse(serde_json::from_slice(&bytes).unwrap()).unwrap();
        let mut part = xml_reader(book.encode().unwrap());
        let sheets = part("xl/workbook.xml");
        for label in ["Summary", "Activity", "Report filters"] {
            assert!(sheets.contains(&format!("name=\"{label}\"")));
        }
        let strings = part("xl/sharedStrings.xml");
        for text in ["00072", "R-MISSED-PIN", "J-17", "Sample signer", "Replaced"] {
            assert!(strings.contains(&format!(">{text}<")), "{text}");
        }
        assert!(strings.contains(">=SAMPLE(), "));
        assert!(strings.contains("\nLoosened, then replaced<"));
        for excluded in ["R-RETRY", "T0000000000000001"] {
            assert!(!strings.contains(excluded));
        }
        for (page, range) in [(1, "S2"), (2, "AE2"), (3, "B13")] {
            let xml = part(&format!("xl/worksheets/sheet{page}.xml"));
            assert!(!xml.contains("<f>") && !xml.contains("<f "));
            assert!(xml.contains("state=\"frozen\""));
            assert!(xml.contains(&format!("autoFilter ref=\"A1:{range}\"")));
            if page == 2 {
                for (col, number) in [('Q', 60), ('R', 58), ('S', 2)] {
                    let marker = format!("r=\"{col}2\"");
                    let cell = xml
                        .split_once(&marker)
                        .unwrap()
                        .1
                        .split_once("</c>")
                        .unwrap()
                        .0;
                    assert!(cell.contains(&format!("<v>{number}</v>")));
                    assert!(!cell.contains("t=\"s\""));
                }
            }
        }
    }

    #[test]
    fn excel_tree_keeps_indentation_paths_duplicate_occurrences_and_exact_text() {
        let bytes = ExcelBook::parse(json!({
            "name": "BOM 0001",
            "sheets": [
                {"name": "BOM tree", "columns": ["Tree","Path","Usage per parent","Unit","Extended"],
                 "rows": [
                    ["A", "1 · 0001 › A", 2, "EA", 4],
                    ["   0006", "1.1 · 0001 › A › 0006", 0.5, "FT", 2],
                    ["A", "2 · 0001 › A", -1, "EA", -2],
                    ["   0006", "2.1 · 0001 › A › 0006", 0.5, "FT", -1],
                    ["   0007", "2.2 · 0001 › A › 0007", "0.1234567890123456789", "EA", "-0.2469135780246913578"]
                 ]},
                {"name": "Part totals", "columns": ["Part number","Unit","Occurrences","Extended total"],
                 "rows": [["0006","FT",2,1], ["0007","EA",1,"-0.2469135780246913578"]]}
            ]
        }))
        .unwrap()
        .encode()
        .unwrap();
        let mut xml = xml_reader(bytes);
        let strings = xml("xl/sharedStrings.xml");
        assert!(strings.contains("xml:space=\"preserve\">   0006<"));
        for value in [
            "1.1 · 0001 › A › 0006",
            "2.1 · 0001 › A › 0006",
            "0.1234567890123456789",
            "-0.2469135780246913578",
        ] {
            assert!(strings.contains(&format!(">{value}<")));
        }
        let tree = xml("xl/worksheets/sheet1.xml");
        assert!(tree.contains("autoFilter ref=\"A1:E6\""));
        assert!(tree.contains("<v>-1</v>") && tree.contains("<v>-2</v>"));
        let totals = xml("xl/worksheets/sheet2.xml");
        assert!(totals.contains("autoFilter ref=\"A1:D3\""));
        assert!(!tree.contains("<f>") && !totals.contains("<f>"));
    }

    #[test]
    fn excel_export_rejects_unbounded_or_non_rectangular_tables_and_file_arguments() {
        let mut omitted = workbook();
        omitted["sheets"][0]["rows"][0] = json!(["lost"]);
        let mut too_long = workbook();
        too_long["sheets"][0]["rows"][0][1] = json!("x".repeat(32_768));
        let mut path = workbook();
        path["path"] = json!("test.xlsx");
        let mut empty = workbook();
        empty["sheets"] = json!([]);
        let mut formulas = workbook();
        formulas["sheets"][0]["rows"][0][1] = json!({"formula":"1+1"});
        let mut duplicated = workbook();
        duplicated["sheets"][1]["name"] = json!("components");
        for bad in [omitted, too_long, path, empty, formulas, duplicated] {
            assert!(ExcelBook::parse(bad).is_err());
        }
    }

    #[test]
    fn excel_filename_never_chooses_a_directory_or_extension() {
        let mut request = workbook();
        request["name"] = json!("..\\..\\Downloads/id:01.exe");
        let name = ExcelBook::parse(request).unwrap().filename();
        assert!(name.starts_with("Companion "));
        assert!(name.ends_with(".xlsx"));
        assert!(!name.contains([':', '/', '\\']));
        assert_eq!(name.matches('.').count(), 1);
    }
}
