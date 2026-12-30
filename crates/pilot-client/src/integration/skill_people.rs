//! Personnel details are visible only to a Skills supervisor. No account or image bytes.
use super::changes::{key, label, revision};
use super::revisions::existing;
use super::skills_registration::{dates, fold, order, range, stamps, tags_ok, utc_day};
use super::{json, Error, Integration, TrainingPage, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PersonnelDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    pub clock_number: Option<String>,
    pub department: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

impl PersonnelDetails {
    fn valid(&self) -> bool {
        self.site.as_deref().is_none_or(label)
            && self.department.as_deref().is_none_or(label)
            && self
                .clock_number
                .as_deref()
                .is_none_or(|v| label(v) && v.chars().count() <= 32)
            && tags_ok(&self.tags)
    }
}

#[derive(Serialize, Deserialize)]
pub struct TrainingPerson {
    pub employee_id: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub employee: String,
    pub station: String,
    pub shift: String,
    pub version: String,
    pub details: Option<PersonnelDetails>,
    #[serde(default)]
    pub has_photo: bool,
    pub archived: bool,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct PersonnelFilter {
    pub employee_id: Option<String>,
    pub created_from: Option<String>,
    pub created_to: Option<String>,
    pub updated_from: Option<String>,
    pub updated_to: Option<String>,
    pub sort: Option<String>,
    pub descending: bool,
    pub name: Option<String>,
    pub station: Option<String>,
    pub shift: Option<String>,
    pub site: Option<String>,
    pub department: Option<String>,
    pub clock_number: Option<String>,
    pub tag: Option<String>,
    pub offset: u32,
    pub limit: Option<u8>,
}

fn match_field(desired: &Option<String>, value: Option<&str>) -> bool {
    desired
        .as_deref()
        .is_none_or(|d| value.is_some_and(|v| fold(v) == fold(d)))
}

// Bounded adjacent-transposition edit distance. Work on one word at a time.
// Never repair a clock number or an ID, even when only one character differs.
fn similar(token: &str, word: &str) -> bool {
    if word.contains(token) {
        return true;
    }
    let chars = token.chars().collect::<Vec<_>>();
    if chars.len() < 3 || chars.iter().any(|c| !c.is_alphabetic()) {
        return false;
    }
    let allowance = match chars.len() {
        3..=5 => 1,
        6..=9 => 2,
        _ => 3,
    };
    let other = word
        .chars()
        .take(chars.len() + allowance)
        .collect::<Vec<_>>();
    if other.len() + allowance < chars.len() {
        return false;
    }
    let mut last = (0..=other.len()).collect::<Vec<_>>();
    let mut prior = last.clone();
    for (i, c) in chars.iter().enumerate() {
        let mut row = vec![i + 1; other.len() + 1];
        for (j, d) in other.iter().enumerate() {
            row[j + 1] = (last[j] + usize::from(c != d))
                .min(last[j + 1] + 1)
                .min(row[j] + 1);
            if i > 0 && j > 0 && c == &other[j - 1] && d == &chars[i - 1] {
                row[j + 1] = row[j + 1].min(prior[j - 1] + 1);
            }
        }
        prior = last;
        last = row;
    }
    last.into_iter()
        .skip(chars.len() - allowance)
        .any(|v| v <= allowance)
}

impl PersonnelFilter {
    fn matches(&self, person: &TrainingPerson) -> Option<u8> {
        let details = person.details.as_ref();
        if person.archived
            || !range(
                utc_day(&person.created_at),
                &self.created_from,
                &self.created_to,
            )
            || !range(
                utc_day(&person.updated_at),
                &self.updated_from,
                &self.updated_to,
            )
            || self
                .employee_id
                .as_ref()
                .is_some_and(|id| id != &person.employee_id)
            || !match_field(&self.station, Some(&person.station))
            || !match_field(&self.shift, Some(&person.shift))
            || !match_field(
                &self.site,
                Some(details.and_then(|d| d.site.as_deref()).unwrap_or("ALL")),
            )
            || !match_field(
                &self.department,
                details.and_then(|d| d.department.as_deref()),
            )
            || !match_field(
                &self.clock_number,
                details.and_then(|d| d.clock_number.as_deref()),
            )
            || self.tag.as_deref().is_some_and(|tag| {
                !details.is_some_and(|d| d.tags.iter().any(|t| fold(t) == fold(tag)))
            })
        {
            return None;
        }
        let Some(name) = &self.name else {
            return Some(0);
        };
        let needle = fold(name);
        let candidate = fold(&person.employee);
        if candidate.contains(&needle) {
            return Some(0);
        }
        needle
            .split_whitespace()
            .all(|t| candidate.split_whitespace().any(|w| similar(t, w)))
            .then_some(1)
    }
}

impl Integration {
    pub fn people(&self, query: &PersonnelFilter) -> Result<TrainingPage<TrainingPerson>, Error> {
        let limit = query.limit.unwrap_or(50);
        if !(1..=100).contains(&limit)
            || query.offset > i32::MAX as u32
            || !query.employee_id.as_deref().is_none_or(key)
            || !dates(&query.created_from, &query.created_to)
            || !dates(&query.updated_from, &query.updated_to)
            || !query
                .sort
                .as_deref()
                .is_none_or(|s| matches!(s, "id" | "name" | "created" | "updated"))
            || [
                &query.name,
                &query.station,
                &query.shift,
                &query.site,
                &query.department,
                &query.clock_number,
                &query.tag,
            ]
            .iter()
            .any(|v| !v.as_deref().is_none_or(label))
        {
            return Err(Error::InvalidInput);
        }
        self.access()?.require("skills", true)?;
        #[derive(Deserialize)]
        struct Roster {
            people: Vec<TrainingPerson>,
        }
        let result: Roster =
            self.send("/lean/skills-roster", json!({"include_dates":true}), None)?;
        let mut matches = Vec::new();
        let mut seen = HashSet::new();
        for person in result.people {
            if !key(&person.employee_id)
                || !seen.insert(person.employee_id.clone())
                || !(person.version == "0" || revision(&person.version))
                || !label(&person.employee)
                || !label(&person.station)
                || !label(&person.shift)
                || !stamps(&person.created_at, &person.updated_at)
                || person.details.as_ref().is_some_and(|d| !d.valid())
            {
                return Err(Error::InvalidReply);
            }
            if let Some(rank) = query.matches(&person) {
                matches.push((rank, person));
            }
        }
        matches.sort_by(|(r, p), (s, q)| {
            r.cmp(s)
                .then_with(|| match query.sort.as_deref() {
                    Some("name") => order(
                        Some(&fold(&p.employee)),
                        Some(&fold(&q.employee)),
                        query.descending,
                    ),
                    Some("created") => order(
                        p.created_at.as_deref(),
                        q.created_at.as_deref(),
                        query.descending,
                    ),
                    Some("updated") => order(
                        p.updated_at.as_deref(),
                        q.updated_at.as_deref(),
                        query.descending,
                    ),
                    _ => order(Some(&p.employee_id), Some(&q.employee_id), query.descending),
                })
                .then(p.employee_id.cmp(&q.employee_id))
        });
        let total = matches.len() as u32;
        let next = query.offset + limit as u32;
        let items = matches
            .into_iter()
            .skip(query.offset as usize)
            .take(limit as usize)
            .map(|(_, p)| p)
            .collect();
        Ok(TrainingPage {
            items,
            total,
            next_offset: (next < total).then_some(next),
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AmendPerson {
    pub employee_id: String,
    pub expected_version: String,
    pub employee: Option<String>,
    pub station: Option<String>,
    pub shift: Option<String>,
    pub site: Option<String>,
    pub department: Option<String>,
    pub clock_number: Option<String>,
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub photo: Option<super::TrainingPhoto>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub remove_photo: bool,
}

impl AmendPerson {
    pub(super) fn valid(&self) -> bool {
        key(&self.employee_id)
            && (existing(&self.expected_version)
                || (self.expected_version == "0"
                    && self.employee.is_some()
                    && self.station.is_some()
                    && self.shift.is_some()))
            && [
                &self.employee,
                &self.station,
                &self.shift,
                &self.site,
                &self.department,
                &self.clock_number,
            ]
            .iter()
            .all(|v| v.as_deref().is_none_or(label))
            && self
                .clock_number
                .as_deref()
                .is_none_or(|v| v.chars().count() <= 32)
            && self.tags.as_deref().is_none_or(tags_ok)
            && self.photo.as_ref().is_none_or(|p| p.valid())
            && !(self.remove_photo && (self.photo.is_some() || self.expected_version == "0"))
    }

    pub(super) fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        let roster: Value = client.send("/lean/skills-roster", json!({}), None)?;
        let mut people = roster["people"]
            .as_array()
            .ok_or(Error::InvalidReply)?
            .iter()
            .filter(|r| r["employee_id"] == self.employee_id);
        let current = people.next();
        if people.next().is_some() {
            return Err(Error::InvalidReply);
        }
        let previous = match current {
            None if self.expected_version == "0" => None,
            Some(row)
                if row["version"] == self.expected_version && self.expected_version != "0" =>
            {
                if row.get("account_sid") != Some(&Value::Null)
                    || row["active_access"] != false
                    || row["archived"] != false
                {
                    return Err(Error::ReviewRequired);
                }
                Some(
                    serde_json::from_value::<TrainingPerson>(row.clone())
                        .map_err(|_| Error::InvalidReply)?,
                )
            }
            _ => return Err(Error::Conflict),
        };
        let before = match &previous {
            Some(person) => json!(person),
            None => json!({"employee_id":self.employee_id,"version":"0"}),
        };
        let mut details = previous.and_then(|p| p.details).unwrap_or_default();
        if let Some(value) = &self.site {
            details.site = Some(value.clone());
        }
        if let Some(value) = &self.clock_number {
            details.clock_number = Some(value.clone());
        }
        if let Some(value) = &self.department {
            details.department = Some(value.clone());
        }
        if let Some(values) = &self.tags {
            details.tags = values.clone();
        }
        if !details.valid() {
            return Err(Error::InvalidReply);
        }
        let mut person = json!({"employee_id":self.employee_id,"expected_version": self.expected_version,"details":details});
        for (name, new) in [
            ("employee", &self.employee),
            ("station", &self.station),
            ("shift", &self.shift),
        ] {
            person[name] = match new {
                Some(value) => json!(value),
                None => before[name].clone(),
            };
            if !person[name].as_str().is_some_and(label) {
                return Err(Error::InvalidReply);
            }
        }
        if let Some(photo) = &self.photo {
            person["photo"] = json!(photo);
        } else if self.remove_photo {
            if before["has_photo"] != true {
                return Err(Error::InvalidInput);
            }
            person["remove_photo"] = json!(true);
        } else if ["employee", "station", "shift", "details"]
            .iter()
            .all(|k| person[*k] == before[*k])
        {
            return Err(Error::InvalidInput);
        }
        Ok((before, json!({"people":[person]})))
    }
}
