//! Bounded authoring inputs. Course updates start from the exact signed edition,
//! so an edit never supplies archived state, managed content or hidden settings.
use super::changes::{key, label, revision, text};
use super::revisions::existing;
use super::{json, ActivityCheck, Error, Integration, Systems, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LevelWriteMode {
    #[default]
    Automatic,
    ManagerSignOff,
}

/// Editable settings only. Omission retains the saved edition, including explicit false values.
#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct CoursePolicy {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manager_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level_write_mode: Option<LevelWriteMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub levels: Option<[String; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retries: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub require_photo: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub require_signature: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_failures: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trainee_photo: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unlimited_retries: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reopen_before_retry: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lock_on_failure: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notify_manager_on_failure: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reveal_answers_on_failure: Option<bool>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub clear_manager: bool,
}

impl CoursePolicy {
    fn valid(&self) -> bool {
        self.manager_name.as_deref().is_none_or(label)
            && !(self.clear_manager && self.manager_name.is_some())
            && self.retries.is_none_or(|n| n <= 10)
            && self
                .levels
                .as_ref()
                .is_none_or(|levels| levels.iter().all(|v| label(v)))
    }

    fn apply(&self, client: &Integration, course: &mut Value) -> Result<bool, Error> {
        let mut changes = json!(self);
        let fields = changes.as_object_mut().ok_or(Error::InvalidInput)?;
        fields.remove("clear_manager");
        if self.clear_manager {
            fields.insert("manager_name".into(), Value::Null);
        }
        if let Some(assigned) = self.manager_name.as_deref() {
            if !client
                .course_managers()?
                .iter()
                .any(|name| name == assigned)
            {
                return Err(Error::Conflict);
            }
        }
        let mut changed = false;
        for (field, value) in fields {
            changed |= course[field.as_str()] != *value;
            course[field.as_str()] = value.take();
        }
        if course["trainee_photo"] == true && course["require_photo"] != true {
            return Err(Error::InvalidInput);
        }
        Ok(changed)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseDraft {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub policy: Option<Box<CoursePolicy>>,
    pub course_id: String,
    pub title: String,
    pub description: String,
    pub minutes: u16,
    pub retries: u8,
    pub show_failures: bool,
    pub require_signature: bool,
    pub require_photo: bool,
    pub sections: Vec<CourseSection>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseSection {
    pub title: String,
    pub items: Vec<CourseActivity>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseActivity {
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
    #[serde(default)]
    pub questions: Vec<CourseQuestion>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseQuestion {
    pub prompt: String,
    pub choices: Vec<String>,
    pub correct: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseRevision {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub policy: Option<Box<CoursePolicy>>,
    pub course_id: String,
    pub expected_version: String,
    pub title: String,
    pub description: String,
    pub minutes: u16,
    #[serde(default)]
    pub materials: Vec<MaterialEdit>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MaterialEdit {
    pub skill_id: String,
    pub material: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseStatus {
    pub course_id: String,
    pub expected_version: String,
    pub archived: bool,
}

impl CourseQuestion {
    fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        text(&self.prompt)
            && (2..=6).contains(&self.choices.len())
            && self.correct < self.choices.len()
            && self.choices.iter().all(|c| {
                label(c)
                    && seen.insert(
                        c.split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ")
                            .to_lowercase(),
                    )
            })
    }
}

impl CourseActivity {
    pub(super) fn valid(&self) -> bool {
        key(&self.skill_id)
            && label(&self.skill)
            && text(&self.material)
            && (1..=4).contains(&self.level)
            && self.renew_days.is_none_or(|d| (1..=3650).contains(&d))
            && self.procedure_id.is_some() == self.procedure_revision.is_some()
            && self.procedure_id.as_deref().is_none_or(key)
            && self.procedure_revision.as_deref().is_none_or(revision)
            && (self.check == ActivityCheck::Quiz) != self.questions.is_empty()
            && self.questions.len() <= 10
            && self.questions.iter().all(CourseQuestion::valid)
    }
}

impl CourseDraft {
    pub(super) fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        key(&self.course_id)
            && label(&self.title)
            && text(&self.description)
            && (1..=10080).contains(&self.minutes)
            && self.retries <= 10
            && self.policy.as_ref().is_none_or(|p| {
                p.valid()
                    && !p.clear_manager
                    && p.retries.is_none()
                    && p.require_photo.is_none()
                    && p.require_signature.is_none()
                    && p.show_failures.is_none()
                    && (!p.trainee_photo.unwrap_or(false) || self.require_photo)
            })
            && (1..=20).contains(&self.sections.len())
            && self.sections.iter().all(|section| {
                label(&section.title)
                    && !section.items.is_empty()
                    && section
                        .items
                        .iter()
                        .all(|i| i.valid() && seen.insert(&i.skill_id) && seen.len() <= 20)
            })
    }

    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        linked: &mut bool,
    ) -> Result<(Value, Value), Error> {
        *linked = self
            .sections
            .iter()
            .flat_map(|s| &s.items)
            .any(|i| i.procedure_id.is_some());
        if *linked {
            access.require("procedures", false)?;
        }
        client.require_new_course(&self.course_id)?;
        let mut course = json!(self);
        if let Some(policy) = &self.policy {
            course
                .as_object_mut()
                .ok_or(Error::InvalidInput)?
                .remove("policy");
            policy.apply(client, &mut course)?;
        }
        Ok((
            json!({"course_id":self.course_id,"revision":"0"}),
            json!({"expected_version":"0","course":course}),
        ))
    }
}

impl CourseRevision {
    pub(super) fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        key(&self.course_id)
            && existing(&self.expected_version)
            && label(&self.title)
            && text(&self.description)
            && (1..=10080).contains(&self.minutes)
            && self.policy.as_ref().is_none_or(|p| p.valid())
            && self.materials.len() <= 20
            && self
                .materials
                .iter()
                .all(|i| key(&i.skill_id) && text(&i.material) && ids.insert(&i.skill_id))
    }
    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        linked: &mut bool,
    ) -> Result<(Value, Value), Error> {
        let (before, mut course) = client.exact_course(
            &self.course_id,
            &self.expected_version,
            false,
            access,
            linked,
        )?;
        let mut changed = before.course.title != self.title
            || before.course.description != self.description
            || before.course.minutes != self.minutes;
        if let Some(policy) = &self.policy {
            changed |= policy.apply(client, &mut course)?;
        }
        course["title"] = json!(self.title);
        course["description"] = json!(self.description);
        course["minutes"] = json!(self.minutes);
        for edit in &self.materials {
            let mut found = false;
            for (section, group) in before.course.sections.iter().enumerate() {
                if let Some((index, activity)) = group
                    .items
                    .iter()
                    .enumerate()
                    .find(|(_, a)| a.skill_id == edit.skill_id)
                {
                    found = true;
                    changed |= activity.material != edit.material;
                    course["sections"][section]["items"][index]["material"] = json!(edit.material);
                    break;
                }
            }
            if !found {
                return Err(Error::Conflict);
            }
        }
        if !changed {
            return Err(Error::InvalidInput);
        }
        Ok((
            json!(before),
            json!({"expected_version":self.expected_version,"course":course}),
        ))
    }
}

impl CourseStatus {
    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        linked: &mut bool,
    ) -> Result<(Value, Value), Error> {
        let (before, mut course) = client.exact_course(
            &self.course_id,
            &self.expected_version,
            !self.archived,
            access,
            linked,
        )?;
        course["archived"] = json!(self.archived);
        Ok((
            json!(before),
            json!({"expected_version":self.expected_version,"course":course}),
        ))
    }
}
