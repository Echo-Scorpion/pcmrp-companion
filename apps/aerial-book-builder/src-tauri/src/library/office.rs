//! Read-only text and table previews of Office Open XML packages.
use quick_xml::{
    escape::resolve_xml_entity,
    events::{BytesStart, Event},
    Reader,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Cursor, Read},
};
use zip::ZipArchive;

mod excel;

const INVALID: &str = "This Office file could not be previewed. Open it in Office.";
const LIMIT: &str = "This file is too large or complex to preview. Open it in Office.";
const MAX_ARCHIVE: usize = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 2048;
const MAX_PART: u64 = 8 * 1024 * 1024;
const MAX_XML: u64 = 24 * 1024 * 1024;
const MAX_SECTIONS: usize = 24;
const MAX_ROWS: usize = 300;
const MAX_COLUMNS: usize = 32;
const MAX_CELL: usize = 4096;
const MAX_TEXT: usize = 256 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

pub(super) fn preview(extension: &str, bytes: &[u8]) -> Result<Value> {
    let mut package = Package::open(bytes)?;
    let mut output = Preview::default();
    match extension {
        "docx" => output.paragraphs(&package.xml("word/document.xml")?, b"document", "Document")?,
        "pptx" => output.presentation(&mut package)?,
        "xlsx" => output.workbook(&mut package)?,
        _ => return Err(INVALID),
    }
    if output.sections.is_empty() {
        return Err(INVALID);
    }
    Ok(json!({"kind":"office", "sections":output.sections, "truncated":output.truncated}))
}

struct Package<'a> {
    archive: ZipArchive<Cursor<&'a [u8]>>,
    remaining: u64,
}

impl<'a> Package<'a> {
    fn open(bytes: &'a [u8]) -> Result<Self> {
        if bytes.len() > MAX_ARCHIVE {
            return Err(LIMIT);
        }
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
        if archive.len() > MAX_ENTRIES {
            return Err(LIMIT);
        }
        if archive.has_duplicate_names()
            || archive.has_overlapping_entries().map_err(|_| INVALID)?
        {
            return Err(INVALID);
        }
        Ok(Self {
            archive,
            remaining: MAX_XML,
        })
    }

    fn contains(&self, path: &str) -> bool {
        self.archive.index_for_name(path).is_some()
    }

    fn xml(&mut self, name: &str) -> Result<String> {
        let mut xml = String::new();
        let file = self.archive.by_name(name).map_err(|_| INVALID)?;
        let size = file.size();
        if size > MAX_PART.min(self.remaining) {
            return Err(LIMIT);
        }
        // Check the decoded bytes too. A forged length must never disable the cap.
        let read = file
            .take(size + 1)
            .read_to_string(&mut xml)
            .map_err(|_| INVALID)?;
        if read as u64 != size || xml.contains('\0') {
            return Err(INVALID);
        }
        self.remaining -= size;
        Ok(xml)
    }

    // Only resolve internal, direct XML children of the expected folder in this ZIP.
    fn relationships(
        &mut self,
        path: &str,
        kind: &str,
        folder: &str,
    ) -> Result<HashMap<String, String>> {
        let mut parts = HashMap::new();
        let xml = self.xml(path)?;
        visit(&xml, b"Relationships", |event| {
            if let Xml::Start(b"Relationship", tag) = event {
                if attr(tag, b"Type")?.rsplit('/').next() != Some(kind)
                    || !matches!(attr(tag, b"TargetMode")?.as_str(), "" | "Internal")
                {
                    return Ok(());
                }
                let target = attr(tag, b"Target")?;
                let prefix = if target.starts_with('/') {
                    folder
                } else {
                    folder.split_once('/').ok_or(INVALID)?.1
                };
                let file = target
                    .strip_prefix('/')
                    .unwrap_or(&target)
                    .strip_prefix(prefix)
                    .ok_or(INVALID)?;
                let id = attr(tag, b"Id")?;
                if parts.len() == MAX_ENTRIES {
                    return Err(LIMIT);
                }
                if !file.ends_with(".xml")
                    || file.contains(['/', '\\', ':', '?', '#', '%'])
                    || id.is_empty()
                    || parts.insert(id, format!("{folder}{file}")).is_some()
                {
                    return Err(INVALID);
                }
            }
            Ok(())
        })?;
        Ok(parts)
    }
}

fn attr(tag: &BytesStart<'_>, name: &[u8]) -> Result<String> {
    for item in tag.attributes() {
        let item = item.map_err(|_| INVALID)?;
        let key = item.key.as_ref();
        // Slides also have an unqualified, numeric id distinct from the relationship.
        if key == name || (name == b"r:id" && key.ends_with(b":id")) {
            if item.value.len() > 4096 {
                return Err(LIMIT);
            }
            let raw = std::str::from_utf8(&item.value).map_err(|_| INVALID)?;
            return Ok(quick_xml::escape::unescape(raw)
                .map_err(|_| INVALID)?
                .into_owned());
        }
    }
    Ok(String::new())
}

#[derive(Default)]
struct Preview {
    sections: Vec<Value>,
    row_count: usize,
    text_bytes: usize,
    truncated: bool,
}

impl Preview {
    fn full(&self) -> bool {
        self.row_count >= MAX_ROWS || self.text_bytes >= MAX_TEXT
    }

    fn can_add_section(&mut self) -> bool {
        let allowed = !self.full() && self.sections.len() < MAX_SECTIONS;
        self.truncated |= !allowed;
        allowed
    }

    fn clip<'a>(&mut self, text: &'a str) -> &'a str {
        if text.len() <= MAX_CELL {
            return text;
        }
        self.truncated = true;
        let mut end = MAX_CELL;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        &text[..end]
    }

    fn add_row(&mut self, rows: &mut Vec<Vec<String>>, mut row: Vec<String>) {
        if self.full() {
            self.truncated = true;
            return;
        }
        for cell in &mut row {
            cell.truncate(self.clip(cell).len());
            self.text_bytes += cell.len();
        }
        if self.text_bytes > MAX_TEXT {
            self.truncated = true;
            return;
        }
        self.row_count += 1;
        rows.push(row);
    }

    fn presentation(&mut self, package: &mut Package<'_>) -> Result<()> {
        let parts =
            package.relationships("ppt/_rels/presentation.xml.rels", "slide", "ppt/slides/")?;
        let manifest = package.xml("ppt/presentation.xml")?;
        visit(&manifest, b"presentation", |event| {
            if let Xml::Start(b"sldId", tag) = event {
                // PowerPoint also lists numeric slide IDs in section metadata.
                // Only the ordered presentation list carries relationship IDs.
                let relationship = attr(tag, b"r:id")?;
                if relationship.is_empty() || !self.can_add_section() {
                    return Ok(());
                }
                let path = parts.get(&relationship).ok_or(INVALID)?;
                let title = format!("Slide {}", self.sections.len() + 1);
                self.paragraphs(&package.xml(path)?, b"sld", &title)?;
            }
            Ok(())
        })
    }

    fn paragraphs(&mut self, xml: &str, root: &[u8], title: &str) -> Result<()> {
        let mut rows = Vec::new();
        let mut row = Vec::new();
        let mut cell = String::new();
        let mut in_cell = false;
        let mut in_run = false;
        let mut in_text = false;
        visit(xml, root, |event| {
            match event {
                Xml::Start(b"tc", _) => in_cell = true,
                Xml::Start(b"r", _) => in_run = true,
                Xml::End(b"r") => in_run = false,
                Xml::Start(b"p", _) if in_cell && !cell.is_empty() => cell.push('\n'),
                Xml::Start(b"t", _) => in_text = true,
                Xml::Text(text) if in_text => cell.push_str(text),
                Xml::End(b"t") => in_text = false,
                // The same element under paragraph settings defines a tab stop.
                Xml::Start(b"tab", _) if in_run => cell.push('\t'),
                Xml::Start(b"br" | b"cr", _) => cell.push('\n'),
                Xml::End(b"p") if !in_cell && !cell.is_empty() => {
                    self.add_row(&mut rows, vec![std::mem::take(&mut cell)]);
                }
                Xml::End(b"tc") => {
                    if row.len() < MAX_COLUMNS {
                        row.push(std::mem::take(&mut cell));
                    } else {
                        self.truncated = true;
                        cell.clear();
                    }
                    in_cell = false;
                }
                Xml::End(b"tr") if !row.is_empty() => {
                    self.add_row(&mut rows, std::mem::take(&mut row))
                }
                _ => {}
            }
            Ok(())
        })?;
        self.sections.push(json!({"title":title, "rows":rows}));
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum Xml<'a> {
    Start(&'a [u8], &'a BytesStart<'a>),
    End(&'a [u8]),
    Text(&'a str),
}

fn visit(xml: &str, root: &[u8], mut consume: impl FnMut(Xml<'_>) -> Result<()>) -> Result<()> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0;
    let mut seen = false;
    for _ in 0..1_000_000 {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) => {
                if depth == 0 && (seen || tag.local_name().as_ref() != root) {
                    return Err(INVALID);
                }
                if depth >= 64 || tag.name().as_ref().len() > 256 {
                    return Err(LIMIT);
                }
                for (index, item) in tag.attributes().enumerate() {
                    if index >= 128 {
                        return Err(LIMIT);
                    }
                    item.map_err(|_| INVALID)?;
                }
                seen = true;
                depth += 1;
                consume(Xml::Start(tag.local_name().as_ref(), &tag))?;
            }
            Event::End(tag) => {
                depth -= 1;
                consume(Xml::End(tag.local_name().as_ref()))?;
            }
            Event::Text(text) => {
                let text = text.xml10_content().map_err(|_| INVALID)?;
                if depth == 0 && !text.trim().is_empty() {
                    return Err(INVALID);
                }
                consume(Xml::Text(&text))?;
            }
            Event::CData(text) if depth > 0 => {
                consume(Xml::Text(&text.decode().map_err(|_| INVALID)?))?
            }
            Event::GeneralRef(reference) if depth > 0 => {
                if let Some(c) = reference.resolve_char_ref().map_err(|_| INVALID)? {
                    consume(Xml::Text(c.encode_utf8(&mut [0; 4])))?;
                } else {
                    let name = reference.decode().map_err(|_| INVALID)?;
                    consume(Xml::Text(resolve_xml_entity(&name).ok_or(INVALID)?))?;
                }
            }
            Event::Comment(_) => {}
            Event::Decl(_) if !seen => {}
            Event::Eof if seen && depth == 0 => return Ok(()),
            _ => return Err(INVALID),
        }
    }
    Err(LIMIT)
}

#[cfg(test)]
mod tests;
