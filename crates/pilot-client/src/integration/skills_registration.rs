//! Training definitions and active records. Keep assignments, evidence and changes separate.
use super::changes::{date, key, label, revision, text};
use super::revisions::existing;
use super::{json, Error, Integration, Systems, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
pub struct TrainingPage<T> {
    pub items: Vec<T>,
    pub total: u32,
    pub next_offset: Option<u32>,
}

impl<T> TrainingPage<T> {
    pub(super) fn check(&self, offset: u32, limit: u8) -> Result<(), Error> {
        let take = self.total.saturating_sub(offset).min(limit as u32);
        if self.items.len() != take as usize
            || self.next_offset
                != (offset.saturating_add(take) < self.total).then_some(offset.saturating_add(take))
        {
            return Err(Error::InvalidReply);
        }
        Ok(())
    }
}

pub(super) fn fold(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(super) fn tags_ok(tags: &[String]) -> bool {
    let mut distinct = HashSet::new();
    tags.len() <= 12 && tags.iter().all(|t| label(t) && distinct.insert(fold(t)))
}

pub(super) fn dates(from: &Option<String>, to: &Option<String>) -> bool {
    from.as_deref().is_none_or(date)
        && to.as_deref().is_none_or(date)
        && (from.is_none() || to.is_none() || from <= to)
}

pub(super) fn range(value: Option<&str>, from: &Option<String>, to: &Option<String>) -> bool {
    from.as_deref()
        .is_none_or(|start| value.is_some_and(|v| v >= start))
        && to
            .as_deref()
            .is_none_or(|end| value.is_some_and(|v| v <= end))
}

pub(super) fn stamps(created: &Option<String>, updated: &Option<String>) -> bool {
    match (created, updated) {
        (None, None) => true,
        (Some(first), Some(last)) => match (
            chrono::DateTime::parse_from_rfc3339(first),
            chrono::DateTime::parse_from_rfc3339(last),
        ) {
            (Ok(a), Ok(b)) => {
                a.offset().local_minus_utc() == 0 && b.offset().local_minus_utc() == 0 && a <= b
            }
            _ => false,
        },
        _ => false,
    }
}

pub(super) fn utc_day(stamp: &Option<String>) -> Option<&str> {
    stamp.as_deref().and_then(|s| s.get(..10))
}

pub(super) fn order(a: Option<&str>, b: Option<&str>, descending: bool) -> std::cmp::Ordering {
    match (a, b) {
        (Some(a), Some(b)) if descending => b.cmp(a),
        (Some(a), Some(b)) => a.cmp(b),
        _ => b.is_some().cmp(&a.is_some()),
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct CatalogFilter {
    pub skill_id: Option<String>,
    pub search: String,
    pub site: Option<String>,
    pub tag: Option<String>,
    pub created_from: Option<String>,
    pub created_to: Option<String>,
    pub updated_from: Option<String>,
    pub updated_to: Option<String>,
    pub offset: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort: Option<String>,
    pub descending: bool,
}

#[derive(Serialize, Deserialize)]
pub struct SkillDefinition {
    pub skill_id: String,
    pub skill: String,
    pub site: String,
    pub revision: String,
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DefineSkill {
    pub skill_id: String,
    pub expected_version: String,
    pub skill: String,
    pub site: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
}

impl DefineSkill {
    pub(super) fn valid(&self) -> bool {
        key(&self.skill_id)
            && label(&self.skill)
            && label(&self.site)
            && (self.expected_version == "0" || existing(&self.expected_version))
            && self.tags.as_deref().is_none_or(tags_ok)
    }
    pub(super) fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        let mut entries = client.catalog_page(&CatalogFilter {
            skill_id: Some(self.skill_id.clone()),
            ..Default::default()
        })?;
        let before = match (entries.total, entries.items.pop()) {
            (0, None) if self.expected_version == "0" => {
                json!({"skill_id":self.skill_id,"revision":"0"})
            }
            (1, Some(item)) if item.revision == self.expected_version => {
                if self.skill == item.skill
                    && self.site == item.site
                    && self.tags.as_ref().is_none_or(|t| t == &item.tags)
                {
                    return Err(Error::InvalidInput);
                }
                json!(item)
            }
            _ => return Err(Error::Conflict),
        };
        Ok((before, json!(self)))
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct TrainingFilter {
    pub employee_id: Option<String>,
    pub skill_id: Option<String>,
    pub procedure_id: Option<String>,
    pub course_id: Option<String>,
    pub matrix_id: Option<String>,
    pub employee: Option<String>,
    pub skill: Option<String>,
    pub matrix: Option<String>,
    pub site: Option<String>,
    pub level_below: Option<u8>,
    pub level_min: Option<u8>,
    pub overdue: Option<bool>,
    pub expiry_from: Option<String>,
    pub expiry_to: Option<String>,
    pub plan_from: Option<String>,
    pub plan_to: Option<String>,
    pub offset: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort: Option<String>,
    pub descending: bool,
}

impl TrainingFilter {
    fn valid(&self) -> bool {
        self.offset <= i32::MAX as u32
            && (1..=100).contains(&self.limit.unwrap_or(50))
            && self.sort.as_deref().is_none_or(|k| {
                matches!(
                    k,
                    "id" | "employee"
                        | "skill"
                        | "level"
                        | "expires_on"
                        | "planned_on"
                        | "assessed_on"
                )
            })
            && [
                &self.employee_id,
                &self.skill_id,
                &self.procedure_id,
                &self.course_id,
                &self.matrix_id,
            ]
            .iter()
            .all(|k| k.as_deref().is_none_or(key))
            && [&self.employee, &self.skill, &self.matrix, &self.site]
                .iter()
                .all(|v| v.as_deref().is_none_or(label))
            && self.level_min.unwrap_or(0) < self.level_below.unwrap_or(5)
            && self.level_below.unwrap_or(5) <= 5
            && dates(&self.expiry_from, &self.expiry_to)
            && dates(&self.plan_from, &self.plan_to)
    }

    fn matches(&self, row: &TrainingRecord) -> bool {
        self.employee_id
            .as_ref()
            .is_none_or(|id| id == &row.employee_id)
            && self.skill_id.as_ref().is_none_or(|id| id == &row.skill_id)
            && self
                .procedure_id
                .as_ref()
                .is_none_or(|_| self.procedure_id == row.procedure_id)
            && self
                .matrix_id
                .as_ref()
                .is_none_or(|_| self.matrix_id == row.matrix_id)
            && self
                .course_id
                .as_ref()
                .is_none_or(|id| row.courses.contains(id))
            && self
                .matrix
                .as_deref()
                .is_none_or(|name| row.matrix.as_deref().is_some_and(|m| fold(name) == fold(m)))
            && self
                .site
                .as_deref()
                .is_none_or(|site| fold(site) == fold(&row.site))
            && self.overdue.is_none_or(|late| late == row.overdue)
            && self.level_min.unwrap_or(0) <= row.level.unwrap_or(0)
            && row.level.unwrap_or(0) < self.level_below.unwrap_or(5)
            && range(
                row.expires_on.as_deref(),
                &self.expiry_from,
                &self.expiry_to,
            )
            && range(row.planned_on.as_deref(), &self.plan_from, &self.plan_to)
    }
}

#[derive(Serialize, Deserialize)]
pub struct TrainingRecord {
    pub employee_id: String,
    pub employee: String,
    pub trainer: Option<String>,
    #[serde(default)]
    pub gaps: Vec<String>,
    pub site: String,
    pub skill_id: String,
    pub skill: String,
    pub version: String,
    pub matrix_id: Option<String>,
    pub matrix: Option<String>,
    pub matrix_version: Option<String>,
    pub procedure_id: Option<String>,
    pub current_revision: Option<String>,
    pub courses: Vec<String>,
    pub target_level: u8,
    pub level: Option<u8>,
    pub assessed_on: Option<String>,
    pub expires_on: Option<String>,
    pub planned_on: Option<String>,
    pub overdue: bool,
    pub require_signatures: bool,
    pub notes: Option<String>,
    pub activity_details: Option<String>,
    pub assessment_version: Option<String>,
    #[serde(default)]
    pub has_signatures: bool,
    #[serde(default)]
    pub has_certificate: bool,
    #[serde(default)]
    pub has_photo: bool,
}

#[derive(Serialize, Deserialize)]
struct Preview {
    #[serde(skip_serializing)]
    digest: String,
    level: Option<u8>,
    expires_on: Option<String>,
    planned_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    matrix_id: Option<String>,
}

#[derive(Deserialize)]
struct Records {
    today: String,
    preview: Option<Preview>,
    #[serde(flatten)]
    entries: TrainingPage<TrainingRecord>,
}

impl Records {
    fn check(&self, offset: u32, limit: u8, access: &Systems) -> Result<(), Error> {
        self.entries.check(offset, limit)?;
        let mut seen = HashSet::new();
        if !date(&self.today) {
            return Err(Error::InvalidReply);
        }
        for row in &self.entries.items {
            if row.procedure_id.is_some() {
                access.require("procedures", false)?;
            }
            if !key(&row.employee_id)
                || !key(&row.skill_id)
                || !revision(&row.version)
                || !seen.insert((&row.employee_id, &row.skill_id, &row.matrix_id))
                || !label(&row.employee)
                || !row.trainer.as_deref().is_none_or(label)
                || !row.notes.as_deref().is_none_or(text)
                || !row.activity_details.as_deref().is_none_or(text)
                || row.assessment_version.as_deref().is_some_and(|version| {
                    !revision(version)
                        || version.parse::<i64>().ok() > row.version.parse::<i64>().ok()
                })
                || !row.gaps.iter().all(|gap| {
                    matches!(
                        gap.as_str(),
                        "unassessed"
                            | "below_target"
                            | "expired"
                            | "reverify"
                            | "unavailable"
                            | "archived"
                            | "name_conflict"
                    )
                })
                || !label(&row.skill)
                || !label(&row.site)
                || !(1..=4).contains(&row.target_level)
                || row.level.is_some_and(|v| v > 4)
                || !row.matrix_id.as_deref().is_none_or(key)
                || !row.matrix.as_deref().is_none_or(label)
                || row.matrix_id.is_some() != row.matrix.is_some()
                || row.matrix_id.is_some() != row.matrix_version.is_some()
                || !row.matrix_version.as_deref().is_none_or(revision)
                || !row.procedure_id.as_deref().is_none_or(key)
                || !row.current_revision.as_deref().is_none_or(revision)
                || !row.courses.iter().all(|c| key(c))
                || !dates(&row.assessed_on, &row.expires_on)
                || !row.planned_on.as_deref().is_none_or(date)
                || row.overdue != row.expires_on.as_ref().is_some_and(|v| v < &self.today)
            {
                return Err(Error::InvalidReply);
            }
        }
        Ok(())
    }
}

impl Integration {
    pub fn defined_skills(
        &self,
        filter: &CatalogFilter,
    ) -> Result<TrainingPage<SkillDefinition>, Error> {
        self.access()?.require("skills", true)?;
        self.catalog_page(filter)
    }
    fn catalog_page(&self, filter: &CatalogFilter) -> Result<TrainingPage<SkillDefinition>, Error> {
        let limit = filter.limit.unwrap_or(50);
        if !(1..=100).contains(&limit)
            || filter.offset > i32::MAX as u32
            || !filter.skill_id.as_deref().is_none_or(key)
            || !filter.site.as_deref().is_none_or(label)
            || !filter.tag.as_deref().is_none_or(label)
            || !dates(&filter.created_from, &filter.created_to)
            || !dates(&filter.updated_from, &filter.updated_to)
            || !filter
                .sort
                .as_deref()
                .is_none_or(|v| matches!(v, "id" | "skill" | "created" | "updated"))
            || (!filter.search.is_empty() && !label(&filter.search))
        {
            return Err(Error::InvalidInput);
        }
        let page: TrainingPage<SkillDefinition> =
            self.send("/lean/skills-library", json!(filter), None)?;
        page.check(filter.offset, limit)?;
        let mut ids = HashSet::new();
        for item in &page.items {
            if !key(&item.skill_id)
                || !ids.insert(&item.skill_id)
                || !revision(&item.revision)
                || !label(&item.skill)
                || !label(&item.site)
                || !tags_ok(&item.tags)
                || filter
                    .skill_id
                    .as_ref()
                    .is_some_and(|id| id != &item.skill_id)
                || filter
                    .site
                    .as_deref()
                    .is_some_and(|site| fold(site) != fold(&item.site))
                || filter
                    .tag
                    .as_deref()
                    .is_some_and(|tag| !item.tags.iter().any(|t| fold(t) == fold(tag)))
                || chrono::DateTime::parse_from_rfc3339(&item.created_at).is_err()
                || chrono::DateTime::parse_from_rfc3339(&item.updated_at).is_err()
                || !range(
                    item.created_at.get(..10),
                    &filter.created_from,
                    &filter.created_to,
                )
                || !range(
                    item.updated_at.get(..10),
                    &filter.updated_from,
                    &filter.updated_to,
                )
            {
                return Err(Error::InvalidReply);
            }
        }
        Ok(page)
    }

    pub fn training_records(
        &self,
        filter: &TrainingFilter,
    ) -> Result<TrainingPage<TrainingRecord>, Error> {
        if !filter.valid() {
            return Err(Error::InvalidInput);
        }
        let access = self.access()?;
        access.require("skills", true)?;
        let result: Records = self.send("/lean/skills-register", json!(filter), None)?;
        result.check(filter.offset, filter.limit.unwrap_or(50), &access)?;
        if result.preview.is_some() || result.entries.items.iter().any(|row| !filter.matches(row)) {
            return Err(Error::InvalidReply);
        }
        Ok(result.entries)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ObservedLevel {
    pub level: u8,
    pub assessed_on: String,
    pub trainer: String,
    pub evidence: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity_details: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clear_notes: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clear_activity: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original: Option<super::TrainingPhoto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub certificate: Option<super::TrainingCertificate>,
    pub expires_on: Option<String>,
    #[serde(default)]
    pub clear_expiry: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordTraining {
    pub employee_id: String,
    pub skill_id: String,
    pub expected_version: String,
    pub matrix_id: Option<String>,
    pub observation: Option<ObservedLevel>,
    pub planned_on: Option<String>,
    #[serde(default)]
    pub clear_plan: bool,
}

impl RecordTraining {
    pub(super) fn valid(&self) -> bool {
        key(&self.employee_id)
            && key(&self.skill_id)
            && existing(&self.expected_version)
            && self.matrix_id.as_deref().is_none_or(key)
            && (self.planned_on.is_some() || self.clear_plan || self.observation.is_some())
            && !(self.planned_on.is_some() && self.clear_plan)
            && self.planned_on.as_deref().is_none_or(date)
            && self.observation.as_ref().is_none_or(|o| {
                o.level <= 4
                    && date(&o.assessed_on)
                    && label(&o.trainer)
                    && text(&o.evidence)
                    && o.notes.as_deref().is_none_or(text)
                    && o.activity_details.as_deref().is_none_or(text)
                    && !(o.clear_notes && o.notes.is_some())
                    && !(o.clear_activity && o.activity_details.is_some())
                    && o.original.as_ref().is_none_or(|p| p.valid())
                    && o.certificate.as_ref().is_none_or(|c| c.valid())
                    && !(o.clear_expiry && o.expires_on.is_some())
                    && o.expires_on
                        .as_ref()
                        .is_none_or(|d| date(d) && d >= &o.assessed_on)
            })
    }

    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        linked: &mut bool,
        uploads: &mut Vec<super::training_upload::Upload>,
    ) -> Result<(Value, Value), Error> {
        let mut change = json!(self);
        if let Some(cert) = self
            .observation
            .as_ref()
            .and_then(|o| o.certificate.as_ref())
        {
            let (file, id) = cert.prepare(self, uploads)?;
            change["observation"]["certificate"] = file;
            change["observation"]["upload_id"] = json!(id);
        }
        let result: Records = client.send(
            "/lean/skills-register",
            json!({"validate_only":change}),
            None,
        )?;
        result.check(0, 100, access)?;
        let preview = result.preview.ok_or(Error::InvalidReply)?;
        let rows = &result.entries.items;
        let first = rows.first().ok_or(Error::Conflict)?;
        if !self
            .matrix_id
            .as_ref()
            .is_none_or(|id| rows.iter().any(|row| row.matrix_id.as_ref() == Some(id)))
            || rows.iter().any(|r| {
                r.employee_id != self.employee_id
                    || r.skill_id != self.skill_id
                    || r.version != self.expected_version
                    || r.procedure_id != first.procedure_id
                    || r.current_revision != first.current_revision
                    || r.level != first.level
                    || r.expires_on != first.expires_on
                    || r.assessment_version != first.assessment_version
                    || r.notes != first.notes
                    || r.activity_details != first.activity_details
                    || r.has_photo != first.has_photo
                    || r.has_certificate != first.has_certificate
                    || r.has_signatures != first.has_signatures
            })
            || preview.digest.len() != 64
            || !preview
                .digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(Error::InvalidReply);
        }
        let mut expiry = first.expires_on.as_ref();
        if let Some(grade) = &self.observation {
            if rows.iter().any(|r| r.require_signatures) {
                return Err(Error::ReviewRequired);
            }
            if grade.assessed_on > result.today {
                return Err(Error::InvalidReply);
            }
            if grade.clear_expiry || grade.expires_on.is_some() {
                expiry = grade.expires_on.as_ref();
            }
        }
        if preview.level != self.observation.as_ref().map(|g| g.level).or(first.level)
            || preview.expires_on.as_ref() != expiry
            || preview.planned_on != self.planned_on
            || preview.matrix_id != self.matrix_id
        {
            return Err(Error::InvalidReply);
        }
        *linked = first.procedure_id.is_some();
        Ok((
            json!({"items":rows,"today":result.today,"preview":preview}),
            json!({"change":change,"preview":preview.digest}),
        ))
    }
}
