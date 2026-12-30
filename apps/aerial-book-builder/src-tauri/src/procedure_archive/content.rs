//! Verify the parts that determine archive membership and file type. The approved
//! source JSON is retained verbatim in meaning, including step checks, captions,
//! links, print settings, embedded photos and all translation fields.
use super::manual::DocumentSource;
use super::{Archive, Details, Item, Result, INVALID};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Cursor, Read};

const MEDIA: &str = "A procedure photo or video is missing or damaged. No ZIP was saved.";
const WORD: &str = "An editable procedure is damaged. No ZIP was saved.";
const MAX_PICTURE: usize = 120_000;
const MAX_VIDEO: usize = 8 * 1024 * 1024;
const MAX_REFERENCED: usize = 24 * 1024 * 1024;

#[derive(Deserialize)]
pub(super) struct Source<'a> {
    pub(super) procedure_id: &'a str,
    title: &'a str,
    station: &'a str,
    language: &'a str,
    revision_note: &'a str,
    #[serde(rename = "requires_reverification")]
    _requires_reverification: bool,
    #[serde(borrow)]
    steps: Vec<Step<'a>>,
    #[serde(default, borrow)]
    translations: Vec<Translation<'a>>,
}

#[derive(Deserialize)]
struct Translation<'a> {
    language: &'a str,
    title: &'a str,
    #[serde(borrow)]
    steps: Vec<Step<'a>>,
}

#[derive(Deserialize)]
struct Step<'a> {
    title: &'a str,
    instruction: &'a str,
    expected: &'a str,
    #[serde(borrow)]
    document_source: Option<DocumentSource<'a>>,
    #[serde(borrow)]
    photo: Option<Photo<'a>>,
    #[serde(default, borrow)]
    media: Vec<Reference<'a>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Photo<'a> {
    mime: &'a str,
    data: &'a str,
    alt: &'a str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference<'a> {
    sha256: &'a str,
    mime: &'a str,
    size: usize,
    role: &'a str,
    alt: &'a str,
    duration_ms: Option<u32>,
}

#[derive(Serialize)]
pub(super) struct Attachment {
    mime: String,
    size: usize,
    duration_ms: Option<u32>,
    file: Option<String>,
}

fn label(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 96 && !value.chars().any(char::is_control)
}

impl Step<'_> {
    fn complete(&self) -> bool {
        label(self.title) && !self.instruction.trim().is_empty() && !self.expected.trim().is_empty()
    }
}

impl Source<'_> {
    pub(super) fn inspect(&self, item: &Item, held: bool) -> Result<Details> {
        if !label(self.title)
            || !label(self.station)
            || self.revision_note.trim().is_empty()
            || !(1..=40).contains(&self.steps.len())
            || self.translations.len() + 1 != item.languages.len()
        {
            return Err(INVALID);
        }
        let mut languages = BTreeSet::from([self.language]);
        for translation in &self.translations {
            if !languages.insert(translation.language)
                || !label(translation.title)
                || translation.steps.len() != self.steps.len()
                || translation.steps.iter().any(|s| {
                    !s.complete()
                        || s.photo.is_some()
                        || !s.media.is_empty()
                        || s.document_source.is_some()
                })
            {
                return Err(INVALID);
            }
        }
        if item
            .languages
            .iter()
            .any(|code| !languages.contains(code.as_str()))
        {
            return Err(INVALID);
        }
        let mut total = 0;
        let mut manual = None;
        let mut media: BTreeMap<String, Attachment> = BTreeMap::new();
        for step in &self.steps {
            if !step.complete() || step.media.len() > 6 {
                return Err(INVALID);
            }
            if let Some(source) = step.document_source.as_ref().filter(|source| source.manual) {
                if self.steps.len() != 1 {
                    return Err(INVALID);
                }
                manual = Some(source.inspect()?);
            }
            if let Some(photo) = &step.photo {
                if !label(photo.alt) || photo.data.len() > 160_000 {
                    return Err(MEDIA);
                }
                picture(photo.mime, &STANDARD.decode(photo.data).map_err(|_| MEDIA)?)?;
            }
            for entry in &step.media {
                if !entry.valid() {
                    return Err(MEDIA);
                }
                total += entry.size;
                if total > MAX_REFERENCED {
                    return Err(MEDIA);
                }
                // One image can appear on several steps with different captions or roles.
                let attachment = media
                    .entry(entry.sha256.into())
                    .or_insert_with(|| Attachment {
                        mime: entry.mime.into(),
                        size: entry.size,
                        duration_ms: entry.duration_ms,
                        file: None,
                    });
                if attachment.mime != entry.mime
                    || attachment.size != entry.size
                    || attachment.duration_ms != entry.duration_ms
                {
                    return Err(MEDIA);
                }
            }
        }
        Ok(Details {
            title: self.title.into(),
            station: self.station.into(),
            held,
            source: format!("{}/source.json", item.folder()),
            manual,
            media,
        })
    }
}

pub(super) fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

impl Reference<'_> {
    fn valid(&self) -> bool {
        digest(self.sha256)
            && label(self.alt)
            && match self.mime {
                "image/png" | "image/jpeg" => {
                    (1..=MAX_PICTURE).contains(&self.size)
                        && self.duration_ms.is_none()
                        && matches!(self.role, "show" | "good" | "bad")
                }
                "video/mp4" | "video/webm" => {
                    (1..=MAX_VIDEO).contains(&self.size)
                        && matches!(self.duration_ms, Some(1..=59_999))
                        && self.role == "show"
                }
                _ => false,
            }
    }
}

fn picture(mime: &str, bytes: &[u8]) -> Result<&'static str> {
    let (format, extension) = match mime {
        "image/png" => (ImageFormat::Png, "png"),
        "image/jpeg" => (ImageFormat::Jpeg, "jpg"),
        _ => return Err(MEDIA),
    };
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(1600);
    limits.max_image_height = Some(1600);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(|_| MEDIA)?;
    Ok(extension)
}

impl Attachment {
    pub(super) fn written(&self) -> bool {
        self.file.is_some()
    }

    pub(super) fn write(
        &mut self,
        archive: &mut Archive,
        item: &Item,
        digest: &str,
        mime: &str,
        data: &str,
    ) -> Result<()> {
        if self.written() || mime != self.mime || data.len() != self.size.div_ceil(3) * 4 {
            return Err(MEDIA);
        }
        let bytes = STANDARD.decode(data).map_err(|_| MEDIA)?;
        // The service checks duration, tracks and container structure on every read.
        // Bind those exact approved bytes to the source and check the local file signature.
        if bytes.len() != self.size || format!("{:x}", Sha256::digest(&bytes)) != digest {
            return Err(MEDIA);
        }
        let extension = match mime {
            "video/mp4"
                if bytes.get(4..8) == Some(b"ftyp")
                    && bytes.windows(4).any(|w| w == b"moov")
                    && bytes.windows(4).any(|w| w == b"mdat") =>
            {
                "mp4"
            }
            "video/webm"
                if bytes.starts_with(b"\x1a\x45\xdf\xa3")
                    && bytes.windows(4).any(|w| w == b"webm")
                    && bytes.windows(4).any(|w| w == b"\x1f\x43\xb6\x75") =>
            {
                "webm"
            }
            _ => picture(mime, &bytes)?,
        };
        let name = format!("{}/media/{digest}.{extension}", item.folder());
        archive.bytes(&name, &bytes)?;
        self.file = Some(name);
        Ok(())
    }
}

pub(super) fn word(procedure: String, revision: String, data: String) -> Result<Vec<u8>> {
    // Move the large base64 string through the single-document validator.
    let fields = [
        ("procedure", procedure),
        ("revision", revision),
        ("encoded", data),
    ];
    let params = Value::Object(
        fields
            .into_iter()
            .map(|(key, value)| (key.to_owned(), Value::String(value)))
            .collect(),
    );
    let (_, bytes) = crate::sop_word::prepare(params)?;
    // Reading the ZIP directory alone doesn't detect a damaged member. Read each
    // member through its CRC check with a cumulative decompression ceiling.
    let mut package = zip::ZipArchive::new(Cursor::new(&bytes)).map_err(|_| WORD)?;
    let mut remaining = 64 * 1024 * 1024_u64;
    if package.len() > 1024 {
        return Err(WORD);
    }
    for i in 0..package.len() {
        let member = package.by_index(i).map_err(|_| WORD)?;
        let size = member.size();
        remaining = remaining.checked_sub(size).ok_or(WORD)?;
        let name = member.name().map_err(|_| WORD)?;
        let is_document = name == "word/document.xml";
        let is_types = name == "[Content_Types].xml";
        let mut payload = member.take(size + 1);
        if is_document || is_types {
            let mut xml = Vec::new();
            if size > 8 * 1024 * 1024
                || payload.read_to_end(&mut xml).map_err(|_| WORD)? as u64 != size
            {
                return Err(WORD);
            }
            check_xml(&xml, is_document)?;
        } else if io::copy(&mut payload, &mut io::sink()).map_err(|_| WORD)? != size {
            return Err(WORD);
        }
    }
    drop(package);
    Ok(bytes)
}

fn check_xml(xml: &[u8], document: bool) -> Result<()> {
    let expected: &[u8] = if document { b"document" } else { b"Types" };
    let mut reader = Reader::from_reader(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0_u32;
    let mut root = false;
    let mut body = false;
    loop {
        match reader.read_event().map_err(|_| WORD)? {
            Event::Start(element) => {
                if depth == 0 {
                    if root || element.local_name().as_ref() != expected {
                        return Err(WORD);
                    }
                    root = true;
                } else if depth == 1 && element.local_name().as_ref() == b"body" {
                    body = true;
                }
                depth += 1;
                if depth > 128 {
                    return Err(WORD);
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or(WORD)?,
            Event::DocType(_) => return Err(WORD),
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 || !root || document && !body {
        return Err(WORD);
    }
    Ok(())
}
