//! Additional report projections. Keep exact identifiers separate from substring
//! searches, drafts separate from releases, and archived targets visible as such.
use super::changes::{key, revision};
use super::{
    json, reads::query, CardSummary, Employee, Error, Integration, Page, Procedure, Skill,
};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct ProcedureHistoryRow {
    #[serde(flatten)]
    pub procedure: Procedure,
    pub changed_at: String,
    pub approvals: u8,
    pub signoffs: u8,
    pub requires_reverification: bool,
}

#[derive(Deserialize)]
struct History {
    selected: Procedure,
    history: Vec<ProcedureHistoryRow>,
    next_offset: Option<u32>,
}

#[derive(Deserialize)]
struct ProcedureSkills {
    targets: Vec<Skill>,
}

impl Integration {
    pub fn profile(&self, employee_id: &str) -> Result<Employee, Error> {
        if !key(employee_id) {
            return Err(Error::InvalidInput);
        }
        let mut matches = self
            .profiles()?
            .into_iter()
            .filter(|p| p.employee_id == employee_id);
        let person = matches.next().ok_or(Error::Conflict)?;
        if matches.next().is_some() {
            return Err(Error::InvalidReply);
        }
        Ok(person)
    }

    /// Roster is a single signed snapshot. Search that projection locally, 50 at a time.
    pub fn find_profiles(&self, search: &str, offset: u32) -> Result<Page<Employee>, Error> {
        query(search, offset)?;
        let needle = search.trim().to_lowercase();
        let mut matches = self
            .profiles()?
            .into_iter()
            .filter(|p| {
                [&p.employee_id, &p.employee, &p.station, &p.shift]
                    .iter()
                    .any(|s| s.to_lowercase().contains(&needle))
            })
            .skip(offset as usize);
        let items = matches.by_ref().take(50).collect();
        let next_offset = matches.next().map(|_| offset + 50);
        let page = Page { items, next_offset };
        page.check(offset)?;
        Ok(page)
    }

    pub fn card(&self, card_id: &str) -> Result<CardSummary, Error> {
        if !key(card_id) {
            return Err(Error::InvalidInput);
        }
        self.access()?.require("kanban", false)?;
        let mut page: Page<CardSummary> = self.send(
            "/lean/cards",
            json!({"card_ids":[card_id],"summary_only":true}),
            None,
        )?;
        let row = page.items.pop().ok_or(Error::Conflict)?;
        if !page.items.is_empty()
            || page.next_offset.is_some()
            || row.card.card_id != card_id
            || row.card.retired
        {
            return Err(Error::InvalidReply);
        }
        Ok(row)
    }

    pub fn pending_procedures(&self, search: &str, offset: u32) -> Result<Page<Procedure>, Error> {
        let mut request = query(search, offset)?;
        request["show"] = json!("pending");
        self.access()?.require("procedures", true)?;
        let page: Page<Procedure> = self.send("/lean/procedures", request, None)?;
        page.check(offset)?;
        if page
            .items
            .iter()
            .any(|p| !matches!(p.status.as_str(), "draft" | "reviewing"))
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }

    pub fn procedure_history(
        &self,
        procedure_id: &str,
        offset: u32,
    ) -> Result<Page<ProcedureHistoryRow>, Error> {
        if !key(procedure_id) || offset > i32::MAX as u32 {
            return Err(Error::InvalidInput);
        }
        self.access()?.require("procedures", true)?;
        let result: History = self.send(
            "/lean/procedure",
            json!({"procedure_id":procedure_id,"history_offset":offset}),
            None,
        )?;
        let page = Page {
            items: result.history,
            next_offset: result.next_offset,
        };
        page.check(offset)?;
        if result.selected.procedure_id != procedure_id
            || page.items.iter().any(|row| {
                row.procedure.procedure_id != procedure_id
                    || !revision(&row.procedure.revision)
                    || !matches!(
                        row.procedure.status.as_str(),
                        "draft" | "reviewing" | "returned" | "approved"
                    )
            })
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }

    /// Current and archived training targets. No course progress evidence or employee accounts.
    pub fn procedure_skills(&self, procedure_id: &str) -> Result<Vec<Skill>, Error> {
        if !key(procedure_id) {
            return Err(Error::InvalidInput);
        }
        let access = self.access()?;
        access.require("skills", true)?;
        access.require("procedures", false)?;
        let result: ProcedureSkills = self.send(
            "/lean/skills-report",
            json!({"procedure_id":procedure_id}),
            None,
        )?;
        if result
            .targets
            .iter()
            .any(|row| row.target.procedure_id.as_deref() != Some(procedure_id))
        {
            return Err(Error::InvalidReply);
        }
        Ok(result.targets)
    }
}
