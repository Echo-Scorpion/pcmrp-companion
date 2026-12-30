//! Released procedure and archive status are independent versioned records.
use super::changes::{key, label, revision};
use super::revisions::existing;
use super::{json, reads::query, Error, Integration, Page, Value};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct ProcedureStatus {
    pub procedure_id: String,
    pub revision: String,
    pub title: String,
    pub station: String,
    pub archived: bool,
    pub version: String,
    pub reason: Option<String>,
    pub decided_at: Option<String>,
    pub blockers: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetProcedureArchived {
    pub procedure_id: String,
    pub revision: String,
    pub expected_version: String,
    pub archived: bool,
    pub reason: String,
}

impl SetProcedureArchived {
    pub(super) fn valid(&self) -> bool {
        key(&self.procedure_id)
            && revision(&self.revision)
            && (existing(&self.expected_version) || self.expected_version == "0" && self.archived)
            && self.reason.trim() == self.reason
            && (1..=160).contains(&self.reason.chars().count())
            && !self.reason.chars().any(char::is_control)
    }
    pub(super) fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        let current = client.exact_status(&self.procedure_id)?;
        if current.revision != self.revision
            || current.version != self.expected_version
            || current.archived == self.archived
        {
            return Err(Error::Conflict);
        }
        if !current.blockers.is_empty() {
            return Err(Error::ReviewRequired);
        }
        Ok((json!(current), json!(self)))
    }
}

impl ProcedureStatus {
    fn valid(&self) -> bool {
        key(&self.procedure_id)
            && label(&self.title)
            && label(&self.station)
            && revision(&self.revision)
            && (revision(&self.version) || !self.archived && self.version == "0")
    }
}

impl Integration {
    /// The list returns archived releases only. Use procedure_status for a single current release.
    pub fn archived_procedures(
        &self,
        search: &str,
        offset: u32,
    ) -> Result<Page<ProcedureStatus>, Error> {
        let mut criteria = query(search, offset)?;
        if search.is_empty() {
            criteria
                .as_object_mut()
                .ok_or(Error::InvalidInput)?
                .remove("search");
        }
        self.access()?.require("procedures", true)?;
        let page: Page<ProcedureStatus> = self.send("/lean/sop-lifecycle", criteria, None)?;
        page.check(offset)?;
        if page
            .items
            .iter()
            .any(|item| !item.archived || !item.valid())
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }

    pub fn procedure_status(&self, id: &str) -> Result<ProcedureStatus, Error> {
        if !key(id) {
            return Err(Error::InvalidInput);
        }
        self.access()?.require("procedures", true)?;
        self.exact_status(id)
    }

    fn exact_status(&self, id: &str) -> Result<ProcedureStatus, Error> {
        let mut page: Page<ProcedureStatus> =
            self.send("/lean/sop-lifecycle", json!({"procedure_id":id}), None)?;
        let record = page.items.pop().ok_or(Error::Conflict)?;
        if record.procedure_id != id
            || !record.valid()
            || page.next_offset.is_some()
            || !page.items.is_empty()
        {
            return Err(Error::InvalidReply);
        }
        Ok(record)
    }
}
