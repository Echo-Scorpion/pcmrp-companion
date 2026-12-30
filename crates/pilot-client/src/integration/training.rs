//! Supervisor-only course and training item projections. The signed service also
//! sends authoring data and employee records. Keep those off the report surface.
use super::changes::{key, label, revision, text};
use super::skills_registration::{dates, fold, order, range, stamps, utc_day};
use super::{json, reads::query, Error, Integration, Page, Systems, TrainingPage, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const CATALOG: &str = "/lean/skills-courses";

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CourseFilter {
    pub course_id: Option<String>,
    pub title: Option<String>,
    pub skill_id: Option<String>,
    pub archived: Option<bool>,
    pub created_from: Option<String>,
    pub created_to: Option<String>,
    pub updated_from: Option<String>,
    pub updated_to: Option<String>,
    pub sort: Option<String>,
    pub descending: bool,
    pub offset: u32,
    pub limit: Option<u8>,
}

#[derive(Serialize, Deserialize)]
pub struct CourseSummary {
    pub course_id: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub title: String,
    pub revision: String,
    pub archived: bool,
    pub minutes: u16,
    pub items: usize,
    pub assignments: u32,
    pub completed: u32,
    pub waiting: u32,
    pub done: u32,
    pub assigned_items: u32,
    pub skill_ids: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub struct CourseEdition {
    pub revision: String,
    pub course: CourseView,
}

#[derive(Serialize, Deserialize)]
pub struct CourseView {
    pub manager_name: Option<String>,
    #[serde(default)]
    pub level_write_mode: super::LevelWriteMode,
    #[serde(default)]
    pub unlimited_retries: bool,
    #[serde(default)]
    pub reopen_before_retry: bool,
    #[serde(default)]
    pub lock_on_failure: bool,
    #[serde(default)]
    pub notify_manager_on_failure: bool,
    #[serde(default)]
    pub reveal_answers_on_failure: bool,
    pub course_id: String,
    pub title: String,
    pub archived: bool,
    pub description: String,
    pub minutes: u16,
    pub levels: [String; 4],
    pub retries: u8,
    pub require_signature: bool,
    pub require_photo: bool,
    #[serde(default)]
    pub trainee_photo: bool,
    pub show_failures: bool,
    pub sections: Vec<SectionView>,
}

#[derive(Serialize, Deserialize)]
pub struct SectionView {
    pub title: String,
    pub items: Vec<ActivityView>,
}

#[derive(Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ActivityCheck {
    Trainer,
    Quiz,
    #[serde(rename = "self")]
    Independent,
}

#[derive(Serialize, Deserialize)]
pub struct ActivityView {
    pub skill_id: String,
    pub skill: String,
    pub level: u8,
    pub material: String,
    pub check: ActivityCheck,
    #[serde(default)]
    pub trainer_check: bool,
    pub procedure_id: Option<String>,
    pub procedure_revision: Option<String>,
    pub renew_days: Option<u16>,
    #[serde(
        default,
        rename(deserialize = "questions"),
        deserialize_with = "count_questions"
    )]
    pub question_count: usize,
    #[serde(skip_serializing)]
    manual: Option<serde::de::IgnoredAny>,
}

fn count_questions<'de, D: serde::Deserializer<'de>>(source: D) -> Result<usize, D::Error> {
    Vec::<serde::de::IgnoredAny>::deserialize(source).map(|entries| entries.len())
}

#[derive(Deserialize)]
pub struct TrainingItem {
    pub skill_id: String,
    pub skill: String,
    pub matrix_id: Option<String>,
    pub active_targets: u32,
    pub course_id: Option<String>,
    pub title: Option<String>,
    pub revision: Option<String>,
    pub level: Option<u8>,
    pub procedure_id: Option<String>,
    pub procedure_revision: Option<String>,
    pub renew_days: Option<u16>,
    pub check: Option<ActivityCheck>,
    pub trainer_check: Option<bool>,
}

#[derive(Deserialize)]
struct Catalog {
    catalog: Vec<CourseSummary>,
    selected: Option<Value>,
}

#[derive(Deserialize)]
struct Materials {
    training_items: Vec<TrainingItem>,
    next_offset: Option<u32>,
}

impl CourseView {
    pub(super) fn activities(&self) -> impl Iterator<Item = &ActivityView> {
        self.sections.iter().flat_map(|s| &s.items)
    }
    fn matches(&self, entry: &CourseSummary) -> bool {
        self.course_id == entry.course_id
            && self.title == entry.title
            && self.minutes == entry.minutes
            && self.archived == entry.archived
            && self.retries <= 10
            && self.manager_name.as_deref().is_none_or(label)
            && self.levels.iter().all(|s| label(s))
            && (!self.trainee_photo || self.require_photo)
            && text(&self.description)
            && self
                .sections
                .iter()
                .all(|s| label(&s.title) && !s.items.is_empty())
            && self
                .activities()
                .map(|item| &item.skill_id)
                .eq(entry.skill_ids.iter())
            && self.activities().all(|item| {
                label(&item.skill)
                    && text(&item.material)
                    && (1..=4).contains(&item.level)
                    && item.procedure_id.is_some() == item.procedure_revision.is_some()
                    && item.procedure_id.as_deref().is_none_or(key)
                    && item.procedure_revision.as_deref().is_none_or(revision)
            })
    }
}

impl Integration {
    fn catalog(&self, criteria: Value) -> Result<Catalog, Error> {
        let result: Catalog = self.send(CATALOG, criteria, None)?;
        let mut ids = HashSet::new();
        for row in &result.catalog {
            let mut skills = HashSet::new();
            if !key(&row.course_id)
                || !stamps(&row.created_at, &row.updated_at)
                || !ids.insert(&row.course_id)
                || !revision(&row.revision)
                || !label(&row.title)
                || !(1..=10080).contains(&row.minutes)
                || !(1..=20).contains(&row.items)
                || row.items != row.skill_ids.len()
                || !row.skill_ids.iter().all(|id| key(id) && skills.insert(id))
                || row.completed > row.assignments
                || row.done > row.assigned_items
            {
                return Err(Error::InvalidReply);
            }
        }
        Ok(result)
    }

    pub fn course_managers(&self) -> Result<Vec<String>, Error> {
        self.access()?.require("skills", true)?;
        #[derive(Deserialize)]
        struct Managers {
            managers: Vec<String>,
        }
        let list: Managers = self.send(CATALOG, json!({"manager_choices":true}), None)?;
        let mut seen = HashSet::new();
        if list
            .managers
            .iter()
            .any(|name| !label(name) || !seen.insert(fold(name)))
        {
            return Err(Error::InvalidReply);
        }
        Ok(list.managers)
    }

    pub fn courses(&self) -> Result<Vec<CourseSummary>, Error> {
        self.access()?.require("skills", true)?;
        Ok(self.catalog(json!({}))?.catalog)
    }

    pub fn course_directory(
        &self,
        filter: &CourseFilter,
    ) -> Result<TrainingPage<CourseSummary>, Error> {
        let limit = filter.limit.unwrap_or(50);
        if !(1..=100).contains(&limit)
            || filter.offset > i32::MAX as u32
            || !filter.course_id.as_deref().is_none_or(key)
            || !filter.skill_id.as_deref().is_none_or(key)
            || !filter.title.as_deref().is_none_or(label)
            || !dates(&filter.created_from, &filter.created_to)
            || !dates(&filter.updated_from, &filter.updated_to)
            || !filter
                .sort
                .as_deref()
                .is_none_or(|s| matches!(s, "id" | "title" | "created" | "updated"))
        {
            return Err(Error::InvalidInput);
        }
        self.access()?.require("skills", true)?;
        let mut matches = self.catalog(json!({"include_dates":true}))?.catalog;
        matches.retain(|row| {
            row.archived == filter.archived.unwrap_or(false)
                && filter
                    .course_id
                    .as_ref()
                    .is_none_or(|id| &row.course_id == id)
                && filter
                    .skill_id
                    .as_ref()
                    .is_none_or(|id| row.skill_ids.contains(id))
                && filter
                    .title
                    .as_ref()
                    .is_none_or(|title| fold(&row.title).contains(&fold(title)))
                && range(
                    utc_day(&row.created_at),
                    &filter.created_from,
                    &filter.created_to,
                )
                && range(
                    utc_day(&row.updated_at),
                    &filter.updated_from,
                    &filter.updated_to,
                )
        });
        matches.sort_by(|a, b| {
            match filter.sort.as_deref() {
                Some("title") => order(
                    Some(&fold(&a.title)),
                    Some(&fold(&b.title)),
                    filter.descending,
                ),
                Some("created") => order(
                    a.created_at.as_deref(),
                    b.created_at.as_deref(),
                    filter.descending,
                ),
                Some("updated") => order(
                    a.updated_at.as_deref(),
                    b.updated_at.as_deref(),
                    filter.descending,
                ),
                _ => order(Some(&a.course_id), Some(&b.course_id), filter.descending),
            }
            .then(a.course_id.cmp(&b.course_id))
        });
        let total = matches.len() as u32;
        let next = filter.offset + limit as u32;
        Ok(TrainingPage {
            total,
            items: matches
                .into_iter()
                .skip(filter.offset as usize)
                .take(limit as usize)
                .collect(),
            next_offset: (next < total).then_some(next),
        })
    }

    pub(super) fn require_new_course(&self, id: &str) -> Result<(), Error> {
        if self
            .catalog(json!({}))?
            .catalog
            .iter()
            .any(|c| c.course_id == id)
        {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    pub fn course(&self, course_id: &str) -> Result<CourseEdition, Error> {
        if !key(course_id) {
            return Err(Error::InvalidInput);
        }
        let access = self.access()?;
        access.require("skills", true)?;
        let (edition, _) = self.course_detail(course_id, &access)?;
        Ok(edition)
    }

    fn course_detail(&self, id: &str, access: &Systems) -> Result<(CourseEdition, Value), Error> {
        let result = self.catalog(json!({"course_id":id}))?;
        let mut selected = result.selected.ok_or(Error::Conflict)?;
        let edition: CourseEdition =
            serde_json::from_value(selected.clone()).map_err(|_| Error::InvalidReply)?;
        let entry = result
            .catalog
            .iter()
            .find(|row| row.course_id == id)
            .ok_or(Error::InvalidReply)?;
        if edition.revision != entry.revision || !edition.course.matches(entry) {
            return Err(Error::InvalidReply);
        }
        if edition
            .course
            .activities()
            .any(|i| i.procedure_id.is_some())
        {
            access.require("procedures", false)?;
        }
        Ok((edition, selected["course"].take()))
    }

    pub(super) fn exact_course(
        &self,
        id: &str,
        version: &str,
        archived: bool,
        access: &Systems,
        linked: &mut bool,
    ) -> Result<(CourseEdition, Value), Error> {
        let (edition, raw) = self.course_detail(id, access)?;
        if edition.revision != version || edition.course.archived != archived {
            return Err(Error::Conflict);
        }
        if edition
            .course
            .activities()
            .any(|item| item.manual.is_some())
        {
            return Err(Error::ReviewRequired);
        }
        *linked = edition
            .course
            .activities()
            .any(|item| item.procedure_id.is_some());
        Ok((edition, raw))
    }

    pub fn training_items(&self, search: &str, offset: u32) -> Result<Page<TrainingItem>, Error> {
        let mut body = query(search, offset)?;
        body["training_items"] = json!(true);
        self.access()?.require("skills", true)?;
        let data: Materials = self.send("/lean/skills-matrices", body, None)?;
        let page = Page {
            items: data.training_items,
            next_offset: data.next_offset,
        };
        page.check(offset)?;
        if page.items.iter().any(|i| {
            !key(&i.skill_id)
                || !label(&i.skill)
                || i.course_id.as_deref().is_some_and(|id| !key(id))
                || i.revision.as_deref().is_some_and(|n| !revision(n))
                || i.level.is_some_and(|l| !(1..=4).contains(&l))
        }) {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }
}
