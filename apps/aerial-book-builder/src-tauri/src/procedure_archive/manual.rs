//! A controlled original is separate from both generated Word copies and step media.
//! Its signed lookup and current access are rechecked around the native Save dialog.
use super::{content, Archive, Item, Result, INVALID};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_ORIGINAL: usize = 8 * 1024 * 1024;
const PDF: &str = "application/pdf";
const DOCX: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const DAMAGED: &str = "The controlled original is missing or damaged. No ZIP was saved.";

#[derive(Deserialize)]
pub(super) struct DocumentSource<'a> {
    #[serde(default)]
    pub(super) manual: bool,
    code: &'a str,
    revision: &'a str,
    page: u8,
    sha256: &'a str,
}

#[derive(Serialize)]
pub(super) struct Manual {
    code: String,
    revision: String,
    sha256: String,
    #[serde(flatten)]
    original: Option<Original>,
}

#[derive(Serialize)]
struct Original {
    mime: String,
    size: usize,
    file: String,
}

impl DocumentSource<'_> {
    pub(super) fn inspect(&self) -> Result<Manual> {
        if !self.manual
            || self.page != 1
            || !content::digest(self.sha256)
            || !(1..=40).contains(&self.code.len())
            || !self.code.bytes().enumerate().all(|(n, c)| {
                c.is_ascii_digit()
                    || c.is_ascii_uppercase()
                    || (n > 0 && matches!(c, b'_' | b'-' | b'.'))
            })
            || !self
                .revision
                .parse::<i64>()
                .is_ok_and(|n| n > 0 && n.to_string() == self.revision)
        {
            return Err(INVALID);
        }
        Ok(Manual {
            code: self.code.into(),
            revision: self.revision.into(),
            sha256: self.sha256.into(),
            original: None,
        })
    }
}

impl Manual {
    pub(super) fn written(&self) -> bool {
        self.original.is_some()
    }

    pub(super) fn write(
        &mut self,
        archive: &mut Archive,
        item: &Item,
        digest: &str,
        mime: &str,
        data: String,
    ) -> Result<()> {
        if self.written()
            || digest != self.sha256
            || data.is_empty()
            || data.len() > MAX_ORIGINAL.div_ceil(3) * 4
        {
            return Err(DAMAGED);
        }
        let (bytes, extension) = match mime {
            PDF => {
                let bytes = STANDARD.decode(data).map_err(|_| DAMAGED)?;
                if !bytes.starts_with(b"%PDF-")
                    || !bytes
                        .iter()
                        .rposition(|b| !b.is_ascii_whitespace())
                        .is_some_and(|last| bytes[..=last].ends_with(b"%%EOF"))
                {
                    return Err(DAMAGED);
                }
                (bytes, "pdf")
            }
            DOCX => {
                let bytes = content::word(item.procedure_id.clone(), item.revision.clone(), data)
                    .map_err(|_| DAMAGED)?;
                (bytes, "docx")
            }
            _ => return Err(DAMAGED),
        };
        if bytes.len() > MAX_ORIGINAL || format!("{:x}", Sha256::digest(&bytes)) != self.sha256 {
            return Err(DAMAGED);
        }
        // Neither the controlled code nor any filename from the webview becomes a path.
        let file = format!("{}/manual.{extension}", item.folder());
        archive.bytes(&file, &bytes)?;
        self.original = Some(Original {
            mime: mime.into(),
            size: bytes.len(),
            file,
        });
        Ok(())
    }
}
