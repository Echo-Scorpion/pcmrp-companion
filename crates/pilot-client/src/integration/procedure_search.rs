//! A catalog search narrows the service query before paging. A title lookup
//! succeeds only for one visible current approval, never the first text match.
use super::changes::{date, key, label, revision};
use super::reads::query;
use super::{
    json, ActivityPerson, Error, Integration, Page, Procedure, ProcedureConfiguration, ProcedureRef,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ProcedureSearch {
    pub search: String,
    pub exact_id: Option<String>,
    pub exact_title: Option<String>,
    pub site: Option<String>,
    pub station: Option<String>,
    pub folder: Option<String>,
    pub tag: Option<String>,
    pub created_by: Option<String>,
    pub owned_by: Option<String>,
    pub written_by: Option<String>,
    pub created_from: Option<String>,
    pub created_to: Option<String>,
    pub date_field: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub sort: Option<String>,
    pub show: Option<String>,
    pub steps_only: bool,
    pub kinds: Vec<String>,
}

#[derive(Deserialize)]
pub struct ProcedureListing {
    #[serde(flatten)]
    pub procedure: Procedure,
    pub languages: Vec<String>,
    pub part_number: Option<String>,
    pub operation: Option<String>,
    pub creator: Option<String>,
    pub writer: Option<String>,
    pub owner_name: Option<String>,
    pub raised_on: String,
    pub changed_at: String,
    pub review_on: Option<String>,
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub step_count: Option<u8>,
    pub planned_seconds: Option<u32>,
    pub seconds_per_part: Option<u32>,
}

fn ordered_dates(first: &Option<String>, last: &Option<String>) -> bool {
    first.as_deref().is_none_or(date)
        && last.as_deref().is_none_or(date)
        && first
            .as_ref()
            .zip(last.as_ref())
            .is_none_or(|(a, b)| a <= b)
}

impl ProcedureSearch {
    fn valid(&self) -> bool {
        let mut kinds = HashSet::new();
        self.exact_id.as_deref().is_none_or(key)
            && [
                &self.exact_title,
                &self.site,
                &self.station,
                &self.folder,
                &self.tag,
                &self.created_by,
                &self.owned_by,
                &self.written_by,
            ]
            .into_iter()
            .flatten()
            .all(|s| label(s))
            && ordered_dates(&self.created_from, &self.created_to)
            && ordered_dates(&self.date_from, &self.date_to)
            && self
                .date_field
                .as_deref()
                .is_none_or(|s| matches!(s, "review" | "changed"))
            && self.show.as_deref().is_none_or(|s| {
                matches!(
                    s,
                    "approved" | "pending" | "all" | "draft" | "reviewing" | "returned"
                )
            })
            && self.sort.as_deref().is_none_or(|s| {
                matches!(
                    s,
                    "id" | "id_desc"
                        | "title"
                        | "title_desc"
                        | "oldest"
                        | "recent"
                        | "due"
                        | "due_desc"
                )
            })
            && self.kinds.iter().all(|s| {
                matches!(
                    s.as_str(),
                    "advanced"
                        | "tracked"
                        | "checklist"
                        | "video"
                        | "photo"
                        | "manual"
                        | "critical"
                        | "translated"
                ) && kinds.insert(s)
            })
    }

    fn accepts(&self, item: &ProcedureListing) -> bool {
        let p = &item.procedure;
        let status = match self.show.as_deref().unwrap_or("approved") {
            "pending" => matches!(p.status.as_str(), "draft" | "reviewing"),
            "all" => matches!(
                p.status.as_str(),
                "approved" | "draft" | "reviewing" | "returned"
            ),
            state => p.status == state,
        };
        status
            && key(&p.procedure_id)
            && revision(&p.revision)
            && date(&item.raised_on)
            && self
                .exact_id
                .as_ref()
                .is_none_or(|id| id == &p.procedure_id)
            && self
                .exact_title
                .as_ref()
                .is_none_or(|title| p.title.trim().to_lowercase() == title.trim().to_lowercase())
            && self
                .created_from
                .as_ref()
                .is_none_or(|day| day <= &item.raised_on)
            && self
                .created_to
                .as_ref()
                .is_none_or(|day| day >= &item.raised_on)
    }
}

#[derive(Deserialize, Serialize)]
pub struct ProcedureAssignment {
    pub task_id: String,
    pub procedure_id: String,
    pub revision: String,
    pub current: String,
    pub title: String,
    pub station: String,
    pub due_on: String,
    pub due_at: String,
    pub worker: ActivityPerson,
    pub worker_enabled: bool,
    pub status: String,
    pub missed: bool,
    pub operation_held: bool,
}

impl ProcedureAssignment {
    /// Open work may be blocked. Compare revision, enabled status and holds
    /// before directing anyone to the work. Only Companion can start it.
    pub fn is_open(&self) -> bool {
        !matches!(self.status.as_str(), "done" | "cancelled")
    }
}

impl Integration {
    pub fn find_procedures(
        &self,
        scope: &ProcedureSearch,
        offset: u32,
    ) -> Result<Page<ProcedureListing>, Error> {
        query(&scope.search, offset)?;
        if !scope.valid() {
            return Err(Error::InvalidInput);
        }
        let mut body = json!(scope);
        body.as_object_mut()
            .ok_or(Error::InvalidInput)?
            .retain(|_, v| !v.is_null());
        body["finder"] = json!(true);
        body["include_created"] = json!(true);
        body["show"] = json!(scope.show.as_deref().unwrap_or("approved"));
        body["offset"] = json!(offset);
        self.access()?.require("procedures", true)?;
        let page: Page<ProcedureListing> = self.send("/lean/procedures", body, None)?;
        page.check(offset)?;
        let mut ids = HashSet::new();
        if page.items.len() > 30
            || page
                .items
                .iter()
                .any(|p| !scope.accepts(p) || !ids.insert(&p.procedure.procedure_id))
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }

    /// Multiple matches require the reviewer to choose an explicit ID and revision.
    pub fn procedure_by_title(&self, title: &str) -> Result<ProcedureConfiguration, Error> {
        let filter = ProcedureSearch {
            exact_title: Some(title.trim().to_owned()),
            ..Default::default()
        };
        let mut page = self.find_procedures(&filter, 0)?;
        if page.next_offset.is_some() || page.items.len() != 1 {
            return Err(Error::Conflict);
        }
        let p = page.items.pop().ok_or(Error::Conflict)?.procedure;
        let selected = self.procedure_configuration(&ProcedureRef {
            procedure_id: p.procedure_id,
            revision: p.revision,
        })?;
        if selected.content.title != p.title {
            return Err(Error::Conflict);
        }
        Ok(selected)
    }

    /// Exact filter, including upcoming assignments and changes of worker.
    /// The board applies dispatch and site visibility before counting and paging.
    pub fn procedure_assignments(
        &self,
        procedure_id: Option<&str>,
        offset: u32,
    ) -> Result<Page<ProcedureAssignment>, Error> {
        let mut request = query("", offset)?;
        if let Some(id) = procedure_id {
            if !key(id) {
                return Err(Error::InvalidInput);
            }
            request["procedure_id"] = json!(id);
        }
        request["view"] = json!("all");
        self.access()?.require("procedures", true)?;
        let page: Page<ProcedureAssignment> = self.send("/lean/task-board", request, None)?;
        page.check(offset)?;
        let mut seen = HashSet::new();
        if page.items.len() > 20
            || page.items.iter().any(|item| {
                !key(&item.procedure_id)
                    || procedure_id.is_some_and(|id| item.procedure_id != id)
                    || !key(&item.task_id)
                    || !revision(&item.revision)
                    || !revision(&item.current)
                    || !date(&item.due_on)
                    || !seen.insert((&item.task_id, &item.due_on))
                    || !matches!(
                        item.status.as_str(),
                        "planned" | "due" | "started" | "held" | "recheck" | "done" | "cancelled"
                    )
            })
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }
}
