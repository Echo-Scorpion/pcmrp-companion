//! Prepare an entire instruction before any transfer. Optional fields patch an
//! exact saved edition. A saved safety check cannot be replaced by a job.
use super::changes::{date, key, revision};
use super::procedure_edits::{
    display_label, distinct, has_marks, merge_fields, overlay, paragraph,
};
use super::procedure_plans::{DraftHandoff, DraftTracking};
use super::procedure_source::Source;
use super::procedure_upload::{select_thumbnail, DraftThumbnail, Upload, MAX_TOTAL};
use super::revisions::existing;
use super::{
    json, DraftAttachment, Error, InstructionField, Integration, ProcedureLayout, ProcedureRef,
    Value,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftProcedure {
    pub procedure_id: String,
    pub expected_revision: String,
    pub expected_status: Option<String>,
    pub revision_note: String,
    pub title: Option<String>,
    pub station: Option<String>,
    pub language: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    pub review_on: Option<String>,
    pub paper: Option<ProcedureLayout>,
    pub thumbnail: Option<DraftThumbnail>,
    pub translations: Option<Vec<DraftLanguage>>,
    /// Named reviewers and review order can only be established on creation.
    pub approvers: Option<Vec<String>>,
    pub handoff: Option<DraftHandoff>,
    pub tracking: Option<DraftTracking>,
    pub clear_tracking: Option<bool>,
    #[serde(default)]
    pub steps: Vec<ProcedureStepDraft>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftLanguage {
    pub language: String,
    pub title: String,
    pub steps: Vec<DraftWording>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftWording {
    pub title: String,
    pub instruction: String,
    pub expected: String,
    pub warning: Option<String>,
    #[serde(default)]
    pub captions: Vec<String>,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub fields: Vec<InstructionField>,
}

impl DraftLanguage {
    fn valid(&self) -> bool {
        language(&self.language)
            && display_label(&self.title)
            && (1..=40).contains(&self.steps.len())
            && self.steps.iter().all(|s| {
                display_label(&s.title)
                    && paragraph(&s.instruction)
                    && paragraph(&s.expected)
                    && s.warning.as_deref().is_none_or(paragraph)
                    && s.captions.len() <= 7
                    && s.captions.iter().all(|v| display_label(v))
                    && distinct(s.choices.iter().map(String::as_str), 12)
                    && distinct(s.fields.iter().map(|f| f.label.as_str()), 4)
                    && s.fields.iter().all(|f| paragraph(&f.text))
            })
    }

    fn checked(&self, content: &Value, prior: Option<&Value>) -> Result<Value, Error> {
        let source = content["steps"].as_array().ok_or(Error::InvalidReply)?;
        if content["language"] == self.language || self.steps.len() != source.len() {
            return Err(Error::InvalidInput);
        }
        for (step, translated) in source.iter().zip(&self.steps) {
            let count = |v: &Value| v.as_array().map_or(0, Vec::len);
            if (!step["warning"].is_null() && translated.warning.is_none())
                || count(&step["fields"]) != translated.fields.len()
                || count(&step["check"]["options"]) != translated.choices.len()
                || count(&step["media"]) + usize::from(!step["photo"].is_null())
                    != translated.captions.len()
            {
                return Err(Error::InvalidInput);
            }
        }
        let mut result = json!(self);
        if let Some(old) = prior {
            // Preserve editor preferences. Styled text needs its exact ranges
            // reconciled in the editor before replacing the translated words.
            if old["steps"]
                .as_array()
                .ok_or(Error::InvalidReply)?
                .iter()
                .any(|s| {
                    has_marks(&s["instruction_marks"])
                        || has_marks(&s["expected_marks"])
                        || s["fields"]
                            .as_array()
                            .is_some_and(|fields| fields.iter().any(|f| has_marks(&f["marks"])))
                })
            {
                return Err(Error::ReviewRequired);
            }
            if old["auto_translate_on_save"] == true {
                result["auto_translate_on_save"] = json!(true);
            }
        }
        Ok(result)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProcedureStepDraft {
    /// One-based position to amend. Omit it to append an entire new step.
    pub position: Option<u8>,
    pub title: Option<String>,
    pub instruction: Option<String>,
    pub expected: Option<String>,
    pub warning: Option<String>,
    pub planned_seconds: Option<u32>,
    pub seconds_per_part: Option<u32>,
    pub check: Option<DraftCheck>,
    pub critical: Option<bool>,
    pub require_photo: Option<bool>,
    pub fields: Option<Vec<InstructionField>>,
    pub link: Option<ProcedureRef>,
    pub media: Option<Vec<DraftAttachment>>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum DraftCheck {
    Pass {},
    Text {},
    Confirm {},
    Choice {
        options: Vec<String>,
    },
    Measure {
        unit: String,
        minimum: String,
        maximum: String,
    },
}

fn measure(value: &str) -> Option<i64> {
    let absolute = value.strip_prefix('-').unwrap_or(value);
    let (integer, fraction) = absolute.split_once('.').unwrap_or((absolute, ""));
    if !(1..=9).contains(&integer.len())
        || (integer.starts_with('0') && integer != "0")
        || (absolute.contains('.') && !(1..=6).contains(&fraction.len()))
        || !integer
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let n = format!("{integer}{fraction:0<6}").parse::<i64>().ok()?;
    Some(if value.starts_with('-') { -n } else { n })
}

impl DraftCheck {
    fn valid(&self) -> bool {
        match self {
            Self::Choice { options } => {
                options.len() >= 2 && distinct(options.iter().map(String::as_str), 12)
            }
            Self::Measure {
                unit,
                minimum,
                maximum,
            } => {
                display_label(unit)
                    && unit.chars().count() <= 12
                    && measure(minimum)
                        .zip(measure(maximum))
                        .is_some_and(|(lo, hi)| lo <= hi)
            }
            _ => true,
        }
    }
}

fn language(s: &str) -> bool {
    let (code, region) = s.split_once('-').unwrap_or((s, ""));
    (2..=3).contains(&code.len())
        && code.bytes().all(|b| b.is_ascii_lowercase())
        && (!s.contains('-')
            || (region.len() == 2 && region.bytes().all(|b| b.is_ascii_uppercase())))
}

impl ProcedureStepDraft {
    fn valid(&self, key_here: &str) -> bool {
        let new = self.position.is_none();
        if new && (self.title.is_none() || self.instruction.is_none() || self.expected.is_none()) {
            return false;
        }
        self.position.is_none_or(|v| (1..=40).contains(&v))
            && self.title.as_deref().is_none_or(display_label)
            && [&self.instruction, &self.expected, &self.warning]
                .into_iter()
                .flatten()
                .all(|s| paragraph(s))
            && [self.planned_seconds, self.seconds_per_part]
                .into_iter()
                .flatten()
                .all(|n| (1..=86_400).contains(&n))
            && self.check.as_ref().is_none_or(DraftCheck::valid)
            && (!new
                || self.critical != Some(true)
                || matches!(
                    self.check,
                    Some(DraftCheck::Pass {} | DraftCheck::Measure { .. })
                ))
            && (!new || self.require_photo != Some(true) || self.check.is_some())
            && self.link.as_ref().is_none_or(|v| {
                key(&v.procedure_id) && v.procedure_id != key_here && revision(&v.revision)
            })
            && self.fields.as_ref().is_none_or(|fields| {
                !fields.is_empty()
                    && distinct(fields.iter().map(|f| f.label.as_str()), 4)
                    && fields.iter().all(|f| paragraph(&f.text))
            })
            && self.media.as_ref().is_none_or(|items| {
                (1..=6).contains(&items.len()) && items.iter().all(DraftAttachment::valid)
            })
    }

    fn changes_words(&self) -> bool {
        self.position.is_none()
            || self.instruction.is_some()
            || self.title.is_some()
            || self.expected.is_some()
            || self.warning.is_some()
            || self.fields.is_some()
            || self.media.is_some()
            || self.check.is_some()
    }

    fn apply(
        &self,
        api: &Integration,
        step: &mut Value,
        uploads: &mut Vec<Upload>,
    ) -> Result<(), Error> {
        if !step.is_object() {
            return Err(Error::InvalidReply);
        }
        if let Some(link) = &self.link {
            api.procedure_text(link)?;
        }
        if self.position.is_some()
            && ((self.instruction.is_some() && has_marks(&step["instruction_marks"]))
                || (self.expected.is_some() && has_marks(&step["expected_marks"]))
                || (self.check.is_some() && !step["check"].is_null())
                || (self.warning.is_some() && !step["warning"].is_null())
                || (self.link.is_some() && !step["link"].is_null())
                || (self.critical == Some(false) && step["critical"] == true)
                || (self.require_photo == Some(false) && step["require_photo"] == true))
        {
            return Err(Error::ReviewRequired);
        }
        overlay(
            step,
            json!({
                "title":self.title,"instruction":self.instruction,"expected":self.expected,"warning":self.warning,
                "planned_seconds":self.planned_seconds,"seconds_per_part":self.seconds_per_part,
                "check":self.check,"critical":self.critical,"require_photo":self.require_photo,"link":self.link
            }),
            &mut json!({}),
        )?;
        if (step["critical"] == true
            && !matches!(step["check"]["kind"].as_str(), Some("pass" | "measure")))
            || (step["require_photo"] == true && step["check"].is_null())
        {
            return Err(Error::InvalidInput);
        }
        if let Some(fields) = &self.fields {
            merge_fields(step, fields)?;
        }
        if let Some(media) = &self.media {
            if let Some(previous) = step["media"].as_array() {
                for role in ["good", "bad"] {
                    if previous.iter().any(|m| m["role"] == role)
                        && !media.iter().any(|m| m.role == role)
                    {
                        return Err(Error::ReviewRequired);
                    }
                }
            }
            let items = media
                .iter()
                .map(|m| m.prepare(uploads))
                .collect::<Result<Vec<_>, _>>()?;
            step["media"] = json!(items);
        }
        Ok(())
    }
}

impl DraftProcedure {
    pub(super) fn valid(&self) -> bool {
        let first = self.expected_revision == "0";
        let mut positions = HashSet::new();
        let encoded = self
            .steps
            .iter()
            .filter_map(|step| step.media.as_ref())
            .flatten()
            .map(|m| m.data.len())
            .sum::<usize>();
        key(&self.procedure_id)
            && paragraph(&self.revision_note)
            && self.valid_plans(first)
            && if first {
                self.expected_status.is_none()
                    && self.language.as_deref().is_some_and(language)
                    && self.title.is_some()
                    && self.station.is_some()
                    && !self.steps.is_empty()
                    && self.steps.iter().all(|s| s.position.is_none())
            } else {
                existing(&self.expected_revision)
                    && self.language.is_none()
                    && matches!(
                        self.expected_status.as_deref(),
                        Some("approved" | "draft" | "returned" | "reviewing")
                    )
            }
            && [&self.title, &self.station, &self.folder]
                .into_iter()
                .flatten()
                .all(|s| display_label(s))
            && self
                .folder
                .as_deref()
                .is_none_or(|p| p.split('/').all(|s| !s.trim().is_empty()))
            && self.review_on.as_deref().is_none_or(date)
            && self
                .tags
                .as_ref()
                .is_none_or(|tags| distinct(tags.iter().map(String::as_str), 8))
            && self.paper.as_ref().is_none_or(ProcedureLayout::valid)
            && self.thumbnail.as_ref().is_none_or(DraftThumbnail::valid)
            && self.translations.as_ref().is_none_or(|languages| {
                languages.iter().all(DraftLanguage::valid)
                    && distinct(languages.iter().map(|t| t.language.as_str()), 8)
            })
            && self.steps.len() <= 40
            && self.steps.iter().all(|s| s.valid(&self.procedure_id))
            && self
                .steps
                .iter()
                .filter_map(|s| s.position)
                .all(|n| positions.insert(n))
            && encoded <= MAX_TOTAL.div_ceil(3) * 4 + 4 * 40 * 6
    }

    pub(super) fn read(
        &self,
        api: &Integration,
        uploads: &mut Vec<Upload>,
    ) -> Result<(Value, Value), Error> {
        let mut source = Source::load(api, self)?;
        let mut content = source.content.take();
        let original = content.clone();
        overlay(
            &mut content,
            json!({"title":self.title,"station":self.station,"folder":self.folder,
            "review_on":self.review_on,"tags":self.tags,"paper":self.paper}),
            &mut json!({}),
        )?;
        let steps = content["steps"].as_array_mut().ok_or(Error::InvalidReply)?;
        let original_len = steps.len();
        for edit in &self.steps {
            let index = if let Some(position) = edit.position {
                let index = usize::from(position) - 1;
                if index >= original_len {
                    return Err(Error::Conflict);
                }
                index
            } else {
                if steps.len() >= 40 {
                    return Err(Error::InvalidInput);
                }
                steps.push(json!({}));
                steps.len() - 1
            };
            edit.apply(api, &mut steps[index], uploads)?;
        }
        if steps
            .iter()
            .filter_map(|s| s["media"].as_array())
            .flatten()
            .filter_map(|m| m["size"].as_u64())
            .sum::<u64>()
            > MAX_TOTAL as u64
        {
            return Err(Error::InvalidInput);
        }
        select_thumbnail(&mut content, self.thumbnail.as_ref())?;
        let prior = original["translations"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if let Some(changes) = &self.translations {
            if prior
                .iter()
                .any(|old| !changes.iter().any(|new| old["language"] == new.language))
            {
                return Err(Error::ReviewRequired);
            }
            let translated = changes
                .iter()
                .map(|new| {
                    new.checked(
                        &content,
                        prior.iter().find(|v| v["language"] == new.language),
                    )
                })
                .collect::<Result<Vec<_>, _>>()?;
            content["translations"] = Value::Array(translated);
        } else if !prior.is_empty()
            && (content["title"] != original["title"]
                || self.steps.iter().any(ProcedureStepDraft::changes_words))
        {
            return Err(Error::ReviewRequired);
        }
        if content == original
            && self.handoff.is_none()
            && self.tracking.is_none()
            && self.clear_tracking != Some(true)
        {
            return Err(Error::InvalidInput);
        }
        content["requires_reverification"] = json!(true);
        content["revision_note"] = json!(self.revision_note);
        self.plan(api, &mut source, &mut content)?;
        let mut body = json!({"content":content,"expected_revision":self.expected_revision,
            "expected_status":self.expected_status,"expect_no_holds":true,"approvers":source.approvers});
        if let Some(team) = source.handoff {
            body["handoff"] = team;
        }
        if let Some(plan) = &self.tracking {
            body["tracking"] = json!(plan);
        }
        if self.clear_tracking == Some(true) {
            body["clear_tracking"] = json!(true);
        }
        // Validate the final envelope size before allowing any staging writes.
        body["expected_context"] = json!(&api.context);
        if body.to_string().len() > 256 * 1024 {
            return Err(Error::InvalidInput);
        }
        Ok((source.before, body))
    }
}
