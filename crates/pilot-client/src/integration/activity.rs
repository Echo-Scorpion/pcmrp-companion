//! Read a scoped, signed activity page. Only a service-supplied task and date
//! associate a run with its schedule. Audit details never export free text.
use super::changes::{date, key, revision};
use super::{json, Error, Integration, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const PATH: &str = "/lean/sop-insights";

/// Both dates omitted selects all available history since 2000.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ActivityQuery {
    pub procedure_id: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct ActivityPage {
    source: String,
    offset: u32,
}

#[derive(Deserialize, Serialize)]
pub struct ProcedureActivity {
    pub now: String,
    pub start_date: String,
    pub end_date: String,
    pub records: Vec<ActivityRecord>,
    pub dates: Vec<ScheduledWork>,
    pub next_page: Option<ActivityPage>,
    #[serde(default, skip_serializing)]
    audit_ready: bool,
}

#[derive(Deserialize, Serialize)]
pub struct ActivityRecord {
    pub record_id: String,
    pub procedure_id: String,
    pub revision: String,
    pub title: String,
    pub station: String,
    pub action: String,
    pub recorded_at: String,
    pub actor: ActivityPerson,
    pub failed: Vec<u8>,
    pub critical_failed: Vec<u8>,
    pub stopped: bool,
    pub resolved_at: Option<String>,
    pub assignee: Option<ActivityPerson>,
    pub task_id: Option<String>,
    pub due_on: Option<String>,
    pub audit: Option<AuditResult>,
}

#[derive(Deserialize, Serialize)]
pub struct AuditResult {
    pub started_at: Option<String>,
    pub quantity: Option<u32>,
    pub planned_seconds: Option<u64>,
    pub passed: Vec<u8>,
}

#[derive(Deserialize, Serialize)]
pub struct ScheduledWork {
    pub procedure_id: String,
    pub revision: String,
    pub title: String,
    pub station: String,
    pub task_id: String,
    pub due_on: String,
    pub due_at: String,
    pub zone: String,
    pub worker: ActivityPerson,
    pub action: Option<String>,
    pub missed: bool,
    pub was_started: bool,
    pub failed_count: u32,
    pub resolved: bool,
    pub finished_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(from = "EmployeeRef")]
pub struct ActivityPerson {
    pub name: Option<String>,
}

#[derive(Deserialize)]
struct EmployeeRef {
    sid: String,
    name: String,
}

impl From<EmployeeRef> for ActivityPerson {
    fn from(value: EmployeeRef) -> Self {
        // An unavailable display name may be represented by an account ID.
        let available = value.name != value.sid
            && !value.name.starts_with("S-1-")
            && !value.name.trim().is_empty();
        Self {
            name: available.then_some(value.name),
        }
    }
}

fn day(value: &str) -> bool {
    date(value) && ("2000-01-01"..="2199-12-31").contains(&value)
}

impl ActivityQuery {
    fn body(&self) -> Result<Value, Error> {
        if self.procedure_id.as_deref().is_some_and(|id| !key(id)) {
            return Err(Error::InvalidInput);
        }
        let mut body = match (&self.start_date, &self.end_date) {
            (None, None) => json!({"full_history":true}),
            (Some(start), Some(end)) if day(start) && day(end) && start <= end => {
                json!({"start_date":start,"end_date":end})
            }
            _ => return Err(Error::InvalidInput),
        };
        if let Some(id) = &self.procedure_id {
            body["procedure_id"] = json!(id);
        }
        Ok(body)
    }

    fn accepts(&self, result: &ProcedureActivity) -> bool {
        if !day(&result.start_date)
            || !day(&result.end_date)
            || result.start_date > result.end_date
            || result.start_date != self.start_date.as_deref().unwrap_or("2000-01-01")
            || self
                .end_date
                .as_ref()
                .is_some_and(|d| d != &result.end_date)
            || result.records.len() + result.dates.len() > 3000
        {
            return false;
        }
        let approved = |id: &str, n: &str| {
            key(id) && revision(n) && self.procedure_id.as_deref().is_none_or(|v| id == v)
        };
        let mut records = HashSet::new();
        let mut dates = HashSet::new();
        result.records.iter().all(|r| {
            approved(&r.procedure_id, &r.revision)
                && key(&r.record_id)
                && records.insert(&r.record_id)
                && matches!(r.action.as_str(), "read" | "run" | "feedback")
                && r.task_id.is_some() == r.due_on.is_some()
                && r.failed.iter().all(|step| (1..=40).contains(step))
                && r.critical_failed.iter().all(|n| r.failed.contains(n))
                && r.audit.as_ref().is_none_or(|a| {
                    a.passed
                        .iter()
                        .all(|n| (1..=40).contains(n) && !r.failed.contains(n))
                })
        }) && result.dates.iter().all(|t| {
            approved(&t.procedure_id, &t.revision)
                && key(&t.task_id)
                && dates.insert((&t.task_id, &t.due_on))
                && day(&t.due_on)
                && t.due_on >= result.start_date
                && t.due_on <= result.end_date
                && t.action.as_deref().is_none_or(|a| {
                    matches!(a, "started" | "failed" | "done" | "moved" | "cancelled")
                })
        })
    }
}

impl ActivityPage {
    fn valid(&self) -> bool {
        matches!(self.source.as_str(), "dates" | "records") && self.offset <= i32::MAX as u32
    }
    fn progresses(&self, result: &ProcedureActivity) -> bool {
        let dates = self.source == "dates";
        if dates && !result.records.is_empty() {
            return false;
        }
        let Some(next) = &result.next_page else {
            return true;
        };
        if !next.valid() || result.records.is_empty() && result.dates.is_empty() {
            return false;
        }
        if next.source == "records" {
            !dates
                && result.dates.is_empty()
                && next.offset == self.offset + result.records.len() as u32
        } else {
            let first = if dates { self.offset } else { 0 };
            next.offset == first + result.dates.len() as u32
        }
    }
}

impl Integration {
    pub fn procedure_activity(
        &self,
        scope: &ActivityQuery,
        page: Option<&ActivityPage>,
    ) -> Result<ProcedureActivity, Error> {
        let initial = ActivityPage {
            source: "records".into(),
            offset: 0,
        };
        let page = page.unwrap_or(&initial);
        if !page.valid() {
            return Err(Error::InvalidInput);
        }
        let mut body = scope.body()?;
        body["page"] = json!(page);
        self.access()?.require("procedures", true)?;
        let result: ProcedureActivity = self.send(PATH, body, None)?;
        if !scope.accepts(&result)
            || !page.progresses(&result)
            || result.records.iter().any(|r| r.audit.is_some())
        {
            return Err(Error::InvalidReply);
        }
        Ok(result)
    }

    /// Read timing, quantities and checked steps for exactly the selected visible records.
    pub fn procedure_audit(
        &self,
        scope: &ActivityQuery,
        record_ids: &[&str],
    ) -> Result<Vec<ActivityRecord>, Error> {
        let mut body = scope.body()?;
        let mut requested = HashSet::new();
        if !(1..=100).contains(&record_ids.len())
            || !record_ids.iter().all(|id| key(id) && requested.insert(*id))
        {
            return Err(Error::InvalidInput);
        }
        body["audit_ids"] = json!(record_ids);
        self.access()?.require("procedures", true)?;
        let result: ProcedureActivity = self.send(PATH, body, None)?;
        if !scope.accepts(&result)
            || !result.audit_ready
            || result.next_page.is_some()
            || !result.dates.is_empty()
            || result
                .records
                .iter()
                .any(|row| row.audit.is_none() || !requested.remove(row.record_id.as_str()))
        {
            return Err(Error::InvalidReply);
        }
        if !requested.is_empty() {
            return Err(Error::Conflict);
        }
        Ok(result.records)
    }
}
