//! Selective edits on the exact approved edition. Inputs cannot supply a raw
//! procedure, a replacement workflow, or any actor or grant.
use super::changes::{date, key, label, revision, text};
use super::revisions::{edit_content, edit_release, existing};
use super::{json, Error, Integration, ProcedureRef, Value, STANDARD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditProcedure {
    pub procedure_id: String,
    pub expected_revision: String,
    pub revision_note: String,
    pub title: Option<String>,
    pub station: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    pub review_on: Option<String>,
    pub paper: Option<ProcedureLayout>,
    pub clear_folder: Option<bool>,
    pub clear_review_on: Option<bool>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct ProcedureLayout {
    pub orientation: Option<String>,
    pub steps_per_page: Option<u8>,
    pub cover: Option<bool>,
    pub full_images: Option<bool>,
    pub watermark: Option<String>,
    pub border_colour: Option<String>,
    pub header_colour: Option<String>,
    pub header_text: Option<String>,
    pub footer_colour: Option<String>,
    pub footer_text: Option<String>,
    pub cards: Option<ProcedureCardLayout>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct ProcedureCardLayout {
    pub pending_label: Option<String>,
    pub pending_note: Option<String>,
    pub pending_colour: Option<String>,
    pub pending_text: Option<String>,
    pub passed_label: Option<String>,
    pub passed_colour: Option<String>,
    pub passed_text: Option<String>,
    pub passed_first: Option<bool>,
}

fn colour(v: &str) -> bool {
    v.len() == 7 && v.starts_with('#') && v.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

pub(super) fn display_label(s: &str) -> bool {
    label(s) && s.trim() == s
}

pub(super) fn paragraph(s: &str) -> bool {
    text(s)
        && s.trim() == s
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
}

pub(super) fn distinct<'a>(values: impl Iterator<Item = &'a str>, max: usize) -> bool {
    let mut seen = HashSet::new();
    for v in values {
        if !display_label(v) || !seen.insert(v.to_lowercase()) || seen.len() > max {
            return false;
        }
    }
    true
}

impl ProcedureLayout {
    pub(super) fn valid(&self) -> bool {
        self.orientation
            .as_deref()
            .is_none_or(|s| matches!(s, "portrait" | "landscape"))
            && self
                .steps_per_page
                .is_none_or(|n| matches!(n, 1 | 2 | 4 | 6))
            && self.watermark.as_deref().is_none_or(display_label)
            && [&self.header_text, &self.footer_text]
                .into_iter()
                .flatten()
                .all(|s| matches!(s.as_str(), "black" | "white"))
            && [
                &self.header_colour,
                &self.footer_colour,
                &self.border_colour,
            ]
            .into_iter()
            .flatten()
            .all(|s| colour(s))
            && self.cards.as_ref().is_none_or(|c| {
                [&c.pending_label, &c.passed_label]
                    .into_iter()
                    .flatten()
                    .all(|s| display_label(s) && s.chars().count() <= 16)
                    && c.pending_note.as_deref().is_none_or(display_label)
                    && [
                        &c.pending_colour,
                        &c.pending_text,
                        &c.passed_colour,
                        &c.passed_text,
                    ]
                    .into_iter()
                    .flatten()
                    .all(|s| colour(s))
            })
    }
}

// Descend only through objects serialized from the closed layout types above.
// An omitted option never clears a saved field. Keep logo bytes and unrelated
// controls out of the host comparison even when nested several levels deep.
pub(super) fn overlay(target: &mut Value, patch: Value, before: &mut Value) -> Result<bool, Error> {
    let fields = patch.as_object().ok_or(Error::InvalidInput)?;
    let mut changed = false;
    if !target.is_null() && !target.is_object() {
        return Err(Error::InvalidReply);
    }
    for (field, next) in fields {
        if next.is_null() {
            continue;
        }
        if next.is_object() {
            let mut nested = json!({});
            let mut previous = target[field].clone();
            if overlay(&mut previous, next.clone(), &mut nested)? {
                target[field] = previous;
                before[field] = nested;
                changed = true;
            }
        } else if target[field] != *next {
            before[field] = target[field].take();
            target[field] = next.clone();
            changed = true;
        }
    }
    Ok(changed)
}

impl EditProcedure {
    pub(super) fn valid(&self) -> bool {
        key(&self.procedure_id)
            && existing(&self.expected_revision)
            && paragraph(&self.revision_note)
            && [&self.title, &self.station, &self.folder]
                .into_iter()
                .flatten()
                .all(|s| display_label(s))
            && self.review_on.as_deref().is_none_or(date)
            && self
                .folder
                .as_deref()
                .is_none_or(|s| s.split('/').all(|part| !part.trim().is_empty()))
            && !(self.clear_folder == Some(true) && self.folder.is_some())
            && !(self.clear_review_on == Some(true) && self.review_on.is_some())
            && self
                .tags
                .as_ref()
                .is_none_or(|v| distinct(v.iter().map(String::as_str), 8))
            && self.paper.as_ref().is_none_or(ProcedureLayout::valid)
            && (self.title.is_some()
                || self.station.is_some()
                || self.folder.is_some()
                || self.review_on.is_some()
                || self.tags.is_some()
                || self.paper.is_some()
                || self.clear_folder == Some(true)
                || self.clear_review_on == Some(true))
    }

    pub(super) fn read(&self, api: &Integration) -> Result<(Value, Value), Error> {
        edit_content(
            api,
            &self.procedure_id,
            &self.expected_revision,
            &self.revision_note,
            true,
            |content| {
                if (!content["translations"].as_array().is_none_or(Vec::is_empty)
                    && self
                        .title
                        .as_ref()
                        .is_some_and(|t| content["title"] != t.as_str()))
                    || (!content["paper"]["cover_notes"].is_null()
                        && self.paper.as_ref().is_some_and(|p| p.cover == Some(false)))
                {
                    return Err(Error::ReviewRequired);
                }
                let mut before = json!({"station":content["station"],"folder":content["folder"],
                "tags":content["tags"],"review_on":content["review_on"]});
                let mut changed = overlay(
                    content,
                    json!({
                        "title":self.title,"station":self.station,"folder":self.folder,
                        "tags":self.tags,"review_on":self.review_on,"paper":self.paper
                    }),
                    &mut before,
                )?;
                for (field, clear) in [
                    ("folder", self.clear_folder),
                    ("review_on", self.clear_review_on),
                ] {
                    if clear == Some(true) && !content[field].is_null() {
                        content
                            .as_object_mut()
                            .ok_or(Error::InvalidReply)?
                            .remove(field);
                        changed = true;
                    }
                }
                if !changed {
                    return Err(Error::InvalidInput);
                }
                Ok(before)
            },
        )
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstructionField {
    pub label: String,
    pub text: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepIllustration {
    pub mime: String,
    pub alt: String,
    pub data: String,
    pub role: String,
}

impl StepIllustration {
    fn valid(&self) -> bool {
        display_label(&self.alt)
            && matches!(self.role.as_str(), "show" | "good" | "bad")
            && self.data.len() <= 160_000
            && STANDARD
                .decode(&self.data)
                .is_ok_and(|b| match self.mime.as_str() {
                    "image/png" => b.starts_with(b"\x89PNG\r\n\x1a\n"),
                    "image/jpeg" => b.starts_with(b"\xff\xd8\xff"),
                    _ => false,
                })
    }
}

/// Add or update supporting details by exact heading. Existing check methods,
/// warnings, evidence requirements and measurements are never silently replaced.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditStepDetails {
    pub procedure_id: String,
    pub expected_revision: String,
    pub revision_note: String,
    pub step: u8,
    pub title: Option<String>,
    pub instruction: Option<String>,
    pub expected: Option<String>,
    pub planned_seconds: Option<u32>,
    pub seconds_per_part: Option<u32>,
    pub critical: Option<bool>,
    pub fields: Option<Vec<InstructionField>>,
    pub link: Option<ProcedureRef>,
    pub illustration: Option<StepIllustration>,
}

impl EditStepDetails {
    pub(super) fn valid(&self) -> bool {
        key(&self.procedure_id)
            && existing(&self.expected_revision)
            && (1..=40).contains(&self.step)
            && paragraph(&self.revision_note)
            && self.title.as_deref().is_none_or(display_label)
            && self.instruction.as_deref().is_none_or(paragraph)
            && self.expected.as_deref().is_none_or(paragraph)
            && self.critical != Some(false)
            && [self.planned_seconds, self.seconds_per_part]
                .into_iter()
                .flatten()
                .all(|n| (1..=86400).contains(&n))
            && self.fields.as_ref().is_none_or(|fields| {
                !fields.is_empty()
                    && distinct(fields.iter().map(|f| f.label.as_str()), 4)
                    && fields.iter().all(|f| paragraph(&f.text))
            })
            && self.link.as_ref().is_none_or(|r| {
                key(&r.procedure_id) && r.procedure_id != self.procedure_id && revision(&r.revision)
            })
            && self
                .illustration
                .as_ref()
                .is_none_or(StepIllustration::valid)
            && (self.title.is_some()
                || self.instruction.is_some()
                || self.expected.is_some()
                || self.fields.is_some()
                || self.link.is_some()
                || self.planned_seconds.is_some()
                || self.seconds_per_part.is_some()
                || self.critical.is_some()
                || self.illustration.is_some())
    }

    pub(super) fn read(&self, api: &Integration) -> Result<(Value, Value), Error> {
        let linked_title = self
            .link
            .as_ref()
            .map(|source| api.procedure_text(source).map(|doc| doc.title))
            .transpose()?;
        edit_release(
            api,
            &self.procedure_id,
            &self.expected_revision,
            &self.revision_note,
            |steps| {
                let step = steps
                    .get_mut(usize::from(self.step) - 1)
                    .ok_or(Error::Conflict)?;
                if !step.is_object() || !step["title"].is_string() {
                    return Err(Error::InvalidReply);
                }
                if (self.instruction.is_some() && has_marks(&step["instruction_marks"]))
                    || (self.expected.is_some() && has_marks(&step["expected_marks"]))
                    || (self.critical == Some(true)
                        && !matches!(step["check"]["kind"].as_str(), Some("pass" | "measure")))
                    || (self.illustration.is_some() && !step["photo"].is_null())
                {
                    return Err(Error::ReviewRequired);
                }
                let before = json!({"step":self.step,"step_title":step["title"],"warning":step["warning"],
                "critical":step["critical"]==true,"require_photo":step["require_photo"]==true,
                "instruction":step["instruction"],"expected":step["expected"],"check":step["check"],
                "planned_seconds":step["planned_seconds"],"seconds_per_part":step["seconds_per_part"],
                "fields":step["fields"],"linked_title":linked_title});
                let mut changes = json!({});
                let mut changed = overlay(
                    step,
                    json!({"title":self.title,"instruction":self.instruction,"expected":self.expected,
                "planned_seconds":self.planned_seconds,"seconds_per_part":self.seconds_per_part,
                "critical":self.critical,"link":self.link}),
                    &mut changes,
                )?;
                if let Some(fields) = &self.fields {
                    changed |= merge_fields(step, fields)?;
                }
                if let Some(photo) = &self.illustration {
                    step["photo"] = json!({"alt":photo.alt,"mime":photo.mime,"data":photo.data});
                    step["photo_role"] = json!(photo.role);
                    changed = true;
                }
                if !changed {
                    return Err(Error::InvalidInput);
                }
                Ok(before)
            },
        )
    }
}

pub(super) fn has_marks(value: &Value) -> bool {
    !value.is_null() && !value.as_array().is_some_and(Vec::is_empty)
}

pub(super) fn merge_fields(step: &mut Value, fields: &[InstructionField]) -> Result<bool, Error> {
    if step.get("fields").is_none() {
        step["fields"] = json!([]);
    }
    let prior = step["fields"].as_array_mut().ok_or(Error::InvalidReply)?;
    let mut changed = false;
    for field in fields {
        if let Some(old) = prior.iter_mut().find(|f| {
            f["label"]
                .as_str()
                .is_some_and(|s| s.to_lowercase() == field.label.to_lowercase())
        }) {
            if old["label"] != field.label || has_marks(&old["marks"]) {
                return Err(Error::ReviewRequired);
            }
            if old["text"] != field.text {
                old["text"] = json!(field.text);
                changed = true;
            }
        } else {
            if prior.len() >= 4 {
                return Err(Error::InvalidInput);
            }
            prior.push(json!(field));
            changed = true;
        }
    }
    Ok(changed)
}
