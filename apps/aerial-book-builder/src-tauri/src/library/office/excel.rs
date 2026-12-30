//! Spreadsheet text is literal. Formula cells contribute only the workbook's cached value.
use super::{attr, visit, Package, Preview, Result, Xml, INVALID, LIMIT, MAX_COLUMNS};
use serde_json::json;
use std::collections::HashMap;
use time::{Date, Duration, Month};

impl Preview {
    pub(super) fn workbook(&mut self, package: &mut Package<'_>) -> Result<()> {
        let parts =
            package.relationships("xl/_rels/workbook.xml.rels", "worksheet", "xl/worksheets/")?;
        let strings = shared_strings(package)?;
        let styles = date_styles(package)?;
        let mut date1904 = false;
        let manifest = package.xml("xl/workbook.xml")?;
        visit(&manifest, b"workbook", |event| {
            if let Xml::Start(b"workbookPr", tag) = event {
                date1904 = matches!(attr(tag, b"date1904")?.as_str(), "1" | "true");
            } else if let Xml::Start(b"sheet", tag) = event {
                if !matches!(attr(tag, b"state")?.as_str(), "" | "visible")
                    || !self.can_add_section()
                {
                    return Ok(());
                }
                let title = attr(tag, b"name")?;
                let path = parts.get(&attr(tag, b"r:id")?).ok_or(INVALID)?;
                let rows = self.sheet(&package.xml(path)?, &strings, &styles, date1904)?;
                self.sections.push(json!({"title":title, "rows":rows}));
            }
            Ok(())
        })
    }

    fn sheet(
        &mut self,
        xml: &str,
        strings: &[String],
        styles: &[DateStyle],
        date1904: bool,
    ) -> Result<Vec<Vec<String>>> {
        let mut rows = Vec::new();
        let mut row = Vec::new();
        let mut visible = false;
        let mut hidden = [false; MAX_COLUMNS];
        let mut column = 0;
        let mut next_column = 0;
        let mut kind = String::new();
        let mut style = DateStyle::default();
        let mut value = CellText::default();
        visit(xml, b"worksheet", |event| {
            match event {
                Xml::Start(b"col", tag)
                    if matches!(attr(tag, b"hidden")?.as_str(), "1" | "true") =>
                {
                    let first = attr(tag, b"min")?.parse::<usize>().map_err(|_| INVALID)?;
                    let last = attr(tag, b"max")?.parse::<usize>().map_err(|_| INVALID)?;
                    if first == 0 || last < first {
                        return Err(INVALID);
                    }
                    hidden[(first - 1).min(MAX_COLUMNS)..last.min(MAX_COLUMNS)].fill(true);
                }
                Xml::Start(b"row", tag) => {
                    next_column = 0;
                    visible = !matches!(attr(tag, b"hidden")?.as_str(), "1" | "true");
                    if visible && self.full() {
                        self.truncated = true;
                        visible = false;
                    }
                    row.clear();
                }
                _ if !visible => {}
                Xml::Start(b"c", tag) => {
                    // Once a sparse cell is outside the preview, row.len()
                    // no longer describes its position. An implicit successor
                    // must not appear under an earlier, visible heading.
                    column = column_index(&attr(tag, b"r")?, next_column)?;
                    next_column = column + 1;
                    kind = attr(tag, b"t")?;
                    let index = attr(tag, b"s")?.parse::<usize>().unwrap_or_default();
                    style = styles.get(index).copied().unwrap_or_default();
                    value = CellText::default();
                }
                Xml::End(b"c") => {
                    if column >= MAX_COLUMNS {
                        self.truncated = true;
                    } else if hidden[column] {
                        row.resize_with(column + 1, String::new);
                    } else {
                        let text = std::mem::take(&mut value.text);
                        let display = match (kind.as_str(), text.trim()) {
                            ("s", index) if !index.is_empty() => {
                                let index = index.parse::<usize>().map_err(|_| INVALID)?;
                                self.clip(strings.get(index).ok_or(INVALID)?).to_owned()
                            }
                            ("b", "1" | "true") => "TRUE".to_string(),
                            ("b", "0" | "false") => "FALSE".to_string(),
                            ("" | "n", number) => style.display(number, date1904).unwrap_or(text),
                            _ => text,
                        };
                        row.resize_with(column + 1, String::new);
                        row[column] = display;
                    }
                }
                Xml::End(b"row") => {
                    visible = false;
                    if row.iter().any(|text| !text.is_empty()) {
                        self.add_row(&mut rows, std::mem::take(&mut row));
                    }
                }
                other => value.collect(other),
            }
            Ok(())
        })?;
        Ok(rows)
    }
}

#[derive(Clone, Copy, Default)]
struct DateStyle {
    date: bool,
    clock: bool,
}

impl DateStyle {
    fn custom(code: &str) -> Self {
        // Ignore quoted units, colors, locale codes and escaped literal characters.
        let mut result = Self::default();
        let mut chars = code.chars();
        while let Some(c) = chars.next() {
            match c {
                ';' => break,
                '"' => {
                    chars.find(|c| *c == '"');
                }
                '[' => {
                    chars.find(|c| *c == ']');
                }
                '\\' | '_' | '*' => {
                    chars.next();
                }
                'y' | 'Y' | 'd' | 'D' => result.date = true,
                'h' | 'H' | 's' | 'S' => result.clock = true,
                _ => {}
            }
        }
        result
    }

    fn display(self, text: &str, date1904: bool) -> Option<String> {
        if !self.date && !self.clock {
            return None;
        }
        let serial = text.parse::<f64>().ok()?;
        if !(0.0..2_958_466.0).contains(&serial) {
            return None;
        }
        let seconds = (serial.fract() * 86_400.0).round() as u32;
        let mut result = String::new();
        if self.date {
            let days = serial as i64 + i64::from(self.clock && seconds == 86_400);
            // Excel preserves the fictitious leap day at serial 60 for compatibility.
            if !date1904 && days == 60 {
                result.push_str("1900-02-29");
            } else {
                let (year, offset) = if date1904 {
                    (1904, 0)
                } else {
                    (1900, if days < 60 { 1 } else { 2 })
                };
                let base = Date::from_calendar_date(year, Month::January, 1).ok()?;
                result = base.checked_add(Duration::days(days - offset))?.to_string();
            }
        }
        if self.clock {
            if self.date {
                result.push(' ');
            }
            result.push_str(&format!(
                "{:02}:{:02}:{:02}",
                seconds / 3600 % 24,
                seconds / 60 % 60,
                seconds % 60
            ));
        }
        Some(result)
    }
}

fn date_styles(package: &mut Package<'_>) -> Result<Vec<DateStyle>> {
    let mut styles = Vec::new();
    if !package.contains("xl/styles.xml") {
        return Ok(styles);
    }
    let mut custom = HashMap::new();
    let mut in_cells = false;
    visit(&package.xml("xl/styles.xml")?, b"styleSheet", |event| {
        match event {
            Xml::Start(b"numFmt", tag) => {
                let id = attr(tag, b"numFmtId")?
                    .parse::<u16>()
                    .map_err(|_| INVALID)?;
                custom.insert(id, DateStyle::custom(&attr(tag, b"formatCode")?));
            }
            Xml::Start(b"cellXfs", _) => in_cells = true,
            Xml::End(b"cellXfs") => in_cells = false,
            Xml::Start(b"xf", tag) if in_cells => {
                let id = attr(tag, b"numFmtId")?.parse::<u16>().unwrap_or_default();
                styles.push(custom.get(&id).copied().unwrap_or(DateStyle {
                    date: matches!(id, 14..=17 | 22),
                    clock: matches!(id, 18..=22 | 45 | 47),
                }));
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(styles)
}

fn column_index(reference: &str, next: usize) -> Result<usize> {
    if reference.is_empty() {
        return Ok(next);
    }
    let mut column = 0;
    for letter in reference.bytes().take_while(u8::is_ascii_alphabetic) {
        column = column * 26 + usize::from(letter.to_ascii_uppercase() - b'A' + 1);
        if column > 16_384 {
            return Err(INVALID);
        }
    }
    column
        .checked_sub(1)
        .filter(|index| *index >= next)
        .ok_or(INVALID)
}

// Inline and shared strings use the same sequence of potentially styled text runs.
#[derive(Default)]
struct CellText {
    text: String,
    reading: bool,
    phonetic: bool,
}

impl CellText {
    fn collect(&mut self, event: Xml<'_>) {
        match event {
            Xml::Start(b"rPh", _) => self.phonetic = true,
            Xml::End(b"rPh") => self.phonetic = false,
            Xml::Start(b"t" | b"v", _) => self.reading = true,
            Xml::End(b"t" | b"v") => self.reading = false,
            Xml::Text(text) if self.reading && !self.phonetic => self.text.push_str(text),
            _ => {}
        }
    }
}

fn shared_strings(package: &mut Package<'_>) -> Result<Vec<String>> {
    let mut strings = Vec::new();
    let mut value = CellText::default();
    if package.contains("xl/sharedStrings.xml") {
        let xml = package.xml("xl/sharedStrings.xml")?;
        visit(&xml, b"sst", |event| {
            match event {
                Xml::End(b"si") => {
                    if strings.len() >= 100_000 {
                        return Err(LIMIT);
                    }
                    strings.push(std::mem::take(&mut value.text));
                }
                other => value.collect(other),
            }
            Ok(())
        })?;
    }
    Ok(strings)
}
