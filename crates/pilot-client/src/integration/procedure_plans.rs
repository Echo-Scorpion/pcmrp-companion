//! The draft may propose checks for eligible workers. It cannot create a task
//! directly, change anyone's alert preferences or give a contributor access.
use super::changes::date;
use super::procedure_edits::{display_label, distinct, paragraph};
use super::procedure_source::Source;
use super::{json, DraftProcedure, Error, Integration, Value};
use chrono::{Datelike, NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftHandoff {
    #[serde(default)]
    pub contributors: Vec<String>,
    pub note: Option<String>,
    #[serde(default)]
    pub ordered: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftTracking {
    pub worker_sids: Vec<String>,
    pub schedule: DraftSchedule,
    pub instruction: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftSchedule {
    pub first_on: String,
    pub due_time: String,
    pub zone: String,
    #[serde(default = "once")]
    pub repeat: String,
    #[serde(default = "one")]
    pub every: u8,
    pub through: Option<String>,
    pub remind_minutes: u16,
}

fn once() -> String {
    "once".into()
}
fn one() -> u8 {
    1
}

impl DraftSchedule {
    fn valid(&self) -> bool {
        let day = |v: &str| date(v) && ("2000-01-01"..="2199-12-31").contains(&v);
        if !day(&self.first_on)
            || self.remind_minutes > 1440
            || !(1..=52).contains(&self.every)
            || !matches!(
                self.zone.as_str(),
                "America/Chicago"
                    | "America/New_York"
                    | "America/Denver"
                    | "America/Phoenix"
                    | "America/Los_Angeles"
                    | "America/Anchorage"
                    | "Pacific/Honolulu"
                    | "UTC"
            )
            || !NaiveTime::parse_from_str(&self.due_time, "%H:%M")
                .is_ok_and(|time| time.format("%H:%M").to_string() == self.due_time)
        {
            return false;
        }
        if self.repeat == "once" {
            return self.every == 1 && self.through.is_none();
        }
        let Ok(first) = self.first_on.parse::<NaiveDate>() else {
            return false;
        };
        let Some(end) = self
            .through
            .as_deref()
            .filter(|s| day(s))
            .and_then(|s| s.parse::<NaiveDate>().ok())
        else {
            return false;
        };
        (0..=1827).contains(&(end - first).num_days())
            && (matches!(self.repeat.as_str(), "daily" | "weekly" | "monthly")
                || (self.repeat == "weekdays"
                    && self.every == 1
                    && first.weekday().number_from_monday() <= 5))
    }
}

fn people(ids: &[String], max: usize) -> bool {
    distinct(ids.iter().map(String::as_str), max)
        && ids.iter().all(|sid| {
            sid.strip_prefix("S-1-5-21-").is_some_and(|parts| {
                parts.split('-').count() == 4
                    && parts
                        .split('-')
                        .all(|value| value.parse::<u32>().is_ok_and(|n| n.to_string() == value))
            })
        })
}

fn names(rows: &Value, ids: &[String]) -> Result<Value, Error> {
    let rows = rows.as_array().ok_or(Error::InvalidReply)?;
    let mut result = Vec::new();
    for sid in ids {
        let mut matches = rows.iter().filter(|row| row["sid"] == sid.as_str());
        let name = matches.next().ok_or(Error::Denied)?["name"]
            .as_str()
            .filter(|n| !n.trim().is_empty())
            .ok_or(Error::InvalidReply)?;
        if matches.next().is_some() {
            return Err(Error::InvalidReply);
        }
        result.push(json!(name));
    }
    Ok(Value::Array(result))
}

impl DraftProcedure {
    pub(super) fn valid_plans(&self, first: bool) -> bool {
        self.approvers
            .as_ref()
            .is_none_or(|v| first && people(v, 2))
            && self.handoff.as_ref().is_none_or(|team| {
                people(&team.contributors, 8)
                    && (!team.ordered
                        || !first
                        || self.approvers.as_ref().is_some_and(|p| p.len() == 2))
                    && (!team.contributors.is_empty() || (team.ordered && team.note.is_none()))
                    && team.note.as_deref().is_none_or(paragraph)
            })
            && self.tracking.as_ref().is_none_or(|plan| {
                !plan.worker_sids.is_empty()
                    && people(&plan.worker_sids, 20)
                    && plan.schedule.valid()
                    && plan.instruction.as_deref().is_none_or(display_label)
            })
            && self.clear_tracking.is_none_or(|clear| {
                clear
                    && !first
                    && self.tracking.is_none()
                    && self.expected_status.as_deref() != Some("approved")
            })
    }

    pub(super) fn plan(
        &self,
        api: &Integration,
        source: &mut Source,
        content: &mut Value,
    ) -> Result<(), Error> {
        if self.clear_tracking == Some(true) && source.before["tracking"].is_null() {
            return Err(Error::Conflict);
        }
        if let Some(assigned) = &self.approvers {
            source.approvers.clone_from(assigned);
            content["signoffs"] = json!(assigned.len().max(1));
        }
        if self.handoff.is_some() || self.approvers.as_ref().is_some_and(|v| !v.is_empty()) {
            let tags = content.get("tags").cloned().unwrap_or_else(|| json!([]));
            let reviewers: Value = api.send(
                "/lean/sop-reviewers",
                json!({"scope":{
                    "procedure_id":self.procedure_id,"folder":content["folder"],
                    "tags":tags,"signoffs":content["signoffs"]
                }}),
                None,
            )?;
            source.before["proposed_approvers"] = names(&reviewers["people"], &source.approvers)?;
            if let Some(team) = &self.handoff {
                if team.ordered && source.approvers.len() != 2 {
                    return Err(Error::ReviewRequired);
                }
                if let Some(old) = &source.handoff {
                    if old["ordered"] != team.ordered {
                        return Err(Error::ReviewRequired);
                    }
                } else if self.expected_revision != "0" && team.ordered {
                    return Err(Error::ReviewRequired);
                }
                source.before["proposed_contributors"] =
                    names(&reviewers["people"], &team.contributors)?;
                source.handoff = Some(json!(team));
            }
        }
        if let Some(plan) = &self.tracking {
            let options: Value = api.send("/lean/task-options", json!({}), None)?;
            source.before["proposed_workers"] = names(&options["employees"], &plan.worker_sids)?;
        }
        Ok(())
    }
}
