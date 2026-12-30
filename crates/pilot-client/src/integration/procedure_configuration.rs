//! Structured approved work for a supervisor. Body bytes have a separate
//! one-based selection path. Never emit account IDs, review notes, QR grids,
//! unknown service fields or personal evidence.
use super::{json, Error, Integration, ProcedureCardLayout, ProcedureRef, Sha256, STANDARD};
use base64::Engine;
use serde::Deserialize;
use sha2::Digest;

pub struct ProcedureConfiguration {
    pub revision: String,
    pub raised_on: Option<String>,
    pub saved_on: Option<String>,
    pub feedback_enabled: bool,
    pub content: ApprovedContent,
}

#[derive(Deserialize)]
pub struct ApprovedContent {
    pub procedure_id: String,
    pub title: String,
    pub station: String,
    pub language: String,
    pub part_number: Option<String>,
    pub operation: Option<String>,
    pub occurrence: Option<String>,
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub signoffs: u8,
    pub requires_reverification: bool,
    pub review_on: Option<String>,
    pub paper: Option<ApprovedPaper>,
    pub steps: Vec<ApprovedStep>,
    #[serde(default)]
    pub translations: Vec<TranslatedSteps>,
}

#[derive(Deserialize)]
pub struct ApprovedPaper {
    pub orientation: String,
    pub steps_per_page: u8,
    pub cover: bool,
    pub colour: String,
    pub watermark: Option<String>,
    pub full_images: bool,
    pub border_colour: Option<String>,
    pub header_colour: Option<String>,
    pub header_text: Option<String>,
    pub footer_colour: Option<String>,
    pub footer_text: Option<String>,
    pub cards: Option<ProcedureCardLayout>,
    pub cover_notes: Option<InstructionCover>,
}

#[derive(Deserialize)]
pub struct InstructionCover {
    pub language: String,
    pub sections: Vec<CoverNote>,
}

#[derive(Deserialize)]
pub struct CoverNote {
    pub position: u8,
    pub heading: String,
    pub text: String,
}

#[derive(Deserialize)]
pub struct ApprovedStep {
    #[serde(flatten)]
    pub text: StepText,
    #[serde(default)]
    pub critical: bool,
    #[serde(default)]
    pub require_photo: bool,
    pub planned_seconds: Option<u32>,
    pub seconds_per_part: Option<u32>,
    pub check: Option<InstructionCheck>,
    pub photo: Option<AttachmentLabel>,
    pub photo_role: Option<String>,
    #[serde(default)]
    pub media: Vec<AttachmentLabel>,
    pub link: Option<ProcedureRef>,
}

#[derive(Deserialize)]
pub struct TranslatedSteps {
    pub language: String,
    pub title: String,
    pub steps: Vec<StepText>,
}

#[derive(Deserialize)]
pub struct StepText {
    pub title: String,
    pub instruction: String,
    pub expected: String,
    pub warning: Option<String>,
    #[serde(default)]
    pub instruction_marks: Vec<InstructionMark>,
    #[serde(default)]
    pub expected_marks: Vec<InstructionMark>,
    #[serde(default)]
    pub fields: Vec<StepField>,
    #[serde(default)]
    pub captions: Vec<String>,
    #[serde(default)]
    pub choices: Vec<String>,
}

#[derive(Deserialize)]
pub struct InstructionMark {
    pub start: usize,
    pub text: String,
    pub style: String,
}

#[derive(Deserialize)]
pub struct StepField {
    pub label: String,
    pub text: String,
    #[serde(default)]
    pub marks: Vec<InstructionMark>,
}

#[derive(Deserialize)]
pub struct InstructionCheck {
    pub kind: String,
    pub unit: Option<String>,
    pub minimum: Option<String>,
    pub maximum: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
}

#[derive(Deserialize)]
pub struct AttachmentLabel {
    pub alt: String,
    pub mime: String,
    pub size: Option<usize>,
    pub duration_ms: Option<u32>,
    pub role: Option<String>,
}

pub struct ProcedureAttachment {
    pub alt: String,
    pub mime: String,
    pub role: String,
    pub bytes: Vec<u8>,
}

#[derive(Deserialize)]
struct Chunk {
    mime: String,
    sha256: String,
    data: String,
}

fn decode_attachment(data: &str, max: usize) -> Result<Vec<u8>, Error> {
    if data.len() > max.div_ceil(3) * 4 {
        return Err(Error::InvalidReply);
    }
    let bytes = STANDARD.decode(data).map_err(|_| Error::InvalidReply)?;
    if bytes.is_empty() || bytes.len() > max {
        return Err(Error::InvalidReply);
    }
    Ok(bytes)
}

impl Integration {
    pub fn procedure_configuration(
        &self,
        source: &ProcedureRef,
    ) -> Result<ProcedureConfiguration, Error> {
        let doc = self.approved_detail(source)?;
        let content: ApprovedContent =
            serde_json::from_value(doc.content).map_err(|_| Error::InvalidReply)?;
        if !(1..=2).contains(&content.signoffs)
            || content.translations.len() > 8
            || content
                .translations
                .iter()
                .any(|tr| tr.steps.len() != content.steps.len())
            || content.steps.iter().any(|s| {
                s.media.len() > 6
                    || s.text.fields.len() > 4
                    || (s.critical
                        && !s
                            .check
                            .as_ref()
                            .is_some_and(|c| matches!(c.kind.as_str(), "pass" | "measure")))
                    || (s.require_photo && s.check.is_none())
            })
        {
            return Err(Error::InvalidReply);
        }
        Ok(ProcedureConfiguration {
            revision: source.revision.clone(),
            raised_on: doc.raised_on,
            saved_on: doc.saved_on,
            feedback_enabled: doc.feedback_enabled,
            content,
        })
    }

    /// One-based step and attachment, inline photo first when present. Read the
    /// signed descriptor afresh. An external caller supplies no hash or path.
    pub fn procedure_attachment(
        &self,
        source: &ProcedureRef,
        step: u8,
        attachment: u8,
    ) -> Result<ProcedureAttachment, Error> {
        if !(1..=40).contains(&step) || !(1..=7).contains(&attachment) {
            return Err(Error::InvalidInput);
        }
        let doc = self.approved_detail(source)?;
        let row = doc.content["steps"]
            .get(usize::from(step) - 1)
            .ok_or(Error::Conflict)?;
        let inline = !row["photo"].is_null();
        let photo = inline && attachment == 1;
        let entry = if photo {
            &row["photo"]
        } else {
            row["media"]
                .get(usize::from(attachment) - 1 - usize::from(inline))
                .ok_or(Error::Conflict)?
        };
        let descriptor: AttachmentLabel =
            serde_json::from_value(entry.clone()).map_err(|_| Error::InvalidReply)?;
        let bound = match descriptor.mime.as_str() {
            "image/jpeg" | "image/png" => 120000,
            "video/webm" | "video/mp4" if !photo => 8_388_608,
            _ => return Err(Error::InvalidReply),
        };
        let role = if photo {
            row["photo_role"].as_str().unwrap_or("show").to_string()
        } else {
            descriptor.role.ok_or(Error::InvalidReply)?
        };
        if !matches!(role.as_str(), "show" | "good" | "bad") {
            return Err(Error::InvalidReply);
        }
        let bytes = if photo {
            decode_attachment(entry["data"].as_str().ok_or(Error::InvalidReply)?, bound)?
        } else {
            let hash = entry["sha256"]
                .as_str()
                .filter(|h| {
                    h.len() == 64
                        && h.bytes()
                            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                })
                .ok_or(Error::InvalidReply)?;
            let size = descriptor
                .size
                .filter(|n| (1..=bound).contains(n))
                .ok_or(Error::InvalidReply)?;
            self.access()?.require("procedures", true)?;
            let body:Chunk=self.send("/lean/sop-media",json!({
                "procedure_id":source.procedure_id,"revision":source.revision,"sha256":hash,"approved_only":true
            }),None)?;
            let bytes = decode_attachment(&body.data, size)?;
            if bytes.len() != size
                || body.sha256 != hash
                || descriptor.mime != body.mime
                || format!("{:x}", Sha256::digest(&bytes)) != hash
            {
                return Err(Error::InvalidReply);
            }
            bytes
        };
        Ok(ProcedureAttachment {
            mime: descriptor.mime,
            alt: descriptor.alt,
            role,
            bytes,
        })
    }
}
