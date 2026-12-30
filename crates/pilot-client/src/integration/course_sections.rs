//! Edit the chosen course edition. Preserve settings and unmentioned lessons by default.
use super::changes::{key, label};
use super::revisions::existing;
use super::skills_registration::fold;
use super::{json, CourseSection, Error, Integration, Systems, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditCourseSections {
    pub course_id: String,
    pub expected_version: String,
    #[serde(default)]
    pub replace_sections: bool,
    pub sections: Vec<CourseSection>,
}

impl EditCourseSections {
    pub(super) fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        let mut titles = HashSet::new();
        key(&self.course_id)
            && existing(&self.expected_version)
            && (1..=20).contains(&self.sections.len())
            && self.sections.iter().all(|s| {
                label(&s.title)
                    && titles.insert(fold(&s.title))
                    && !s.items.is_empty()
                    && s.items
                        .iter()
                        .all(|i| i.valid() && ids.insert(&i.skill_id) && ids.len() <= 20)
            })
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
        if self
            .sections
            .iter()
            .flat_map(|s| &s.items)
            .any(|item| item.procedure_id.is_some())
        {
            access.require("procedures", false)?;
            *linked = true;
        }
        let old = course["sections"].clone();
        if self.replace_sections {
            course["sections"] = json!(self.sections);
        } else {
            let parts = course["sections"]
                .as_array_mut()
                .ok_or(Error::InvalidReply)?;
            for next in &self.sections {
                let matches: Vec<_> = parts
                    .iter_mut()
                    .filter(|s| {
                        s["title"]
                            .as_str()
                            .is_some_and(|v| fold(v) == fold(&next.title))
                    })
                    .collect();
                if matches.is_empty() {
                    parts.push(json!(next));
                    continue;
                }
                if matches.len() != 1 {
                    return Err(Error::Conflict);
                }
                let current = matches.into_iter().next().ok_or(Error::InvalidReply)?;
                let items = current["items"].as_array_mut().ok_or(Error::InvalidReply)?;
                for update in &next.items {
                    if let Some(item) = items.iter_mut().find(|v| v["skill_id"] == update.skill_id)
                    {
                        *item = json!(update);
                    } else {
                        items.push(json!(update));
                    }
                }
            }
        }
        let parts = course["sections"].as_array().ok_or(Error::InvalidReply)?;
        let mut seen = HashSet::new();
        if parts.len() > 20 || old == course["sections"] {
            return Err(Error::InvalidInput);
        }
        for section in parts {
            for item in section["items"].as_array().ok_or(Error::InvalidReply)? {
                let id = item["skill_id"].as_str().ok_or(Error::InvalidReply)?;
                if !seen.insert(id) || seen.len() > 20 {
                    return Err(Error::InvalidInput);
                }
            }
        }
        Ok((
            json!(before),
            json!({"expected_version":self.expected_version,"course":course}),
        ))
    }
}
