//! A job can contribute bytes, never a storage key, path or evidence reference.
//! Every piece has its own stable command ID for an explicitly requested retry.
use super::procedure_edits::display_label;
use super::{json, Error, Integration, Receipt, Sha256, Uuid, Value, STANDARD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::Digest;

const CHUNK: usize = 180_000;
const MAX_VIDEO: usize = 8_388_608;
pub(super) const MAX_TOTAL: usize = 24 * 1024 * 1024;

/// Select one non-rejected picture by the same positions used for an
/// authorized attachment read. Its digest is calculated or supplied by the service.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftThumbnail {
    pub step: u8,
    pub attachment: u8,
}

impl DraftThumbnail {
    pub(super) fn valid(&self) -> bool {
        (1..=40).contains(&self.step) && (1..=7).contains(&self.attachment)
    }
}

pub(super) fn select_thumbnail(
    content: &mut Value,
    pick: Option<&DraftThumbnail>,
) -> Result<(), Error> {
    if pick.is_none() && content["thumbnail_sha256"].is_null() {
        return Ok(());
    }
    let mut selected = None;
    for (index, step) in content["steps"]
        .as_array()
        .ok_or(Error::InvalidReply)?
        .iter()
        .enumerate()
    {
        let inline = !step["photo"].is_null();
        let pictures = step
            .get("photo")
            .filter(|v| !v.is_null())
            .into_iter()
            .chain(step["media"].as_array().into_iter().flatten());
        for (slot, media) in pictures.enumerate() {
            let photo = inline && slot == 0;
            if pick.is_some_and(|v| {
                usize::from(v.step) != index + 1 || usize::from(v.attachment) != slot + 1
            }) || !matches!(media["mime"].as_str(), Some("image/jpeg" | "image/png"))
                || (if photo {
                    &step["photo_role"]
                } else {
                    &media["role"]
                }) == "bad"
            {
                continue;
            }
            let digest = if photo {
                let bytes = STANDARD
                    .decode(media["data"].as_str().ok_or(Error::InvalidReply)?)
                    .map_err(|_| Error::InvalidReply)?;
                format!("{:x}", Sha256::digest(bytes))
            } else {
                media["sha256"]
                    .as_str()
                    .ok_or(Error::InvalidReply)?
                    .to_owned()
            };
            if pick.is_some() || content["thumbnail_sha256"] == digest {
                selected = Some(digest);
            }
        }
    }
    let failure = if pick.is_some() {
        Error::InvalidInput
    } else {
        Error::ReviewRequired
    };
    content["thumbnail_sha256"] = json!(selected.ok_or(failure)?);
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftAttachment {
    pub mime: String,
    pub role: String,
    pub alt: String,
    pub data: String,
    pub duration_ms: Option<u32>,
}

impl DraftAttachment {
    pub(super) fn valid(&self) -> bool {
        if !display_label(&self.alt) || !matches!(self.role.as_str(), "show" | "good" | "bad") {
            return false;
        }
        match self.mime.as_str() {
            "image/jpeg" | "image/png" => {
                self.duration_ms.is_none() && (4..=160_000).contains(&self.data.len())
            }
            "video/mp4" | "video/webm" => {
                self.role == "show"
                    && self.duration_ms.is_some_and(|n| (1..60_000).contains(&n))
                    && (4..=MAX_VIDEO.div_ceil(3) * 4).contains(&self.data.len())
            }
            _ => false,
        }
    }

    pub(super) fn prepare(&self, uploads: &mut Vec<Upload>) -> Result<Value, Error> {
        let bytes = STANDARD
            .decode(&self.data)
            .map_err(|_| Error::InvalidInput)?;
        let size = bytes.len();
        // The signed service verifies the complete image or clip before binding.
        if !match self.mime.as_str() {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "video/webm" => bytes.starts_with(b"\x1a\x45\xdf\xa3") && size <= MAX_VIDEO,
            "video/mp4" => bytes.get(4..8) == Some(b"ftyp") && size <= MAX_VIDEO,
            _ => false,
        } {
            return Err(Error::InvalidInput);
        }
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let descriptor = json!({"mime":self.mime,"role":self.role,"alt":self.alt,
            "sha256":hash,"size":size,"duration_ms":self.duration_ms});
        if let Some(same) = uploads.iter().find(|upload| upload.hash == hash) {
            if same.mime != self.mime || same.duration_ms != self.duration_ms {
                return Err(Error::InvalidInput);
            }
        } else {
            uploads.push(Upload {
                hash,
                commands: (0..size.div_ceil(CHUNK)).map(|_| Uuid::new_v4()).collect(),
                bytes,
                mime: self.mime.clone(),
                duration_ms: self.duration_ms,
            });
        }
        Ok(descriptor)
    }
}

pub(super) struct Upload {
    hash: String,
    bytes: Vec<u8>,
    mime: String,
    duration_ms: Option<u32>,
    commands: Vec<Uuid>,
}

impl Upload {
    pub(super) fn stage(&self, api: &Integration) -> Result<(), Error> {
        for (part, chunk) in self.bytes.chunks(CHUNK).enumerate() {
            let receipt: Receipt = api.send(
                "/lean/sop-upload",
                json!({"purpose":"instruction","sha256":self.hash,"size":self.bytes.len(),
                       "part":part,"data":STANDARD.encode(chunk)}),
                Some(self.commands[part]),
            )?;
            if receipt.outcome != "saved"
                || receipt.reference != self.hash
                || receipt.revision != (part + 1).to_string()
            {
                return Err(Error::Unconfirmed);
            }
        }
        Ok(())
    }
}
