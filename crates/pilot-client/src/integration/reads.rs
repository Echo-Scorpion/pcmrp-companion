use super::changes::{key, revision};
use super::{json, Error, Integration, ProcedureRef, Value};
use serde::Deserialize;

// Return the fields needed by an integration, never an opaque service payload.
#[derive(Deserialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_offset: Option<u32>,
}

#[derive(Deserialize)]
pub struct Procedure {
    pub procedure_id: String,
    pub title: String,
    pub revision: String,
    pub station: String,
    pub status: String,
}

#[derive(Deserialize)]
pub struct Instruction {
    pub title: String,
    pub instruction: String,
    pub expected: String,
    pub warning: Option<String>,
    #[serde(default)]
    pub critical: bool,
}

#[derive(Deserialize)]
pub struct ProcedureText {
    pub procedure_id: String,
    pub title: String,
    pub station: String,
    pub language: String,
    pub steps: Vec<Instruction>,
}

#[derive(Deserialize)]
pub(super) struct Detail {
    current: Option<Procedure>,
    selected: Procedure,
    pub(super) content: Value,
    pub(super) raised_on: Option<String>,
    pub(super) saved_on: Option<String>,
    #[serde(default = "allowed_by_default")]
    pub(super) feedback_enabled: bool,
    held: bool,
    #[serde(default)]
    link_review_required: bool,
    #[serde(default)]
    links_changed: Vec<serde::de::IgnoredAny>,
    #[serde(default)]
    source_review_required: bool,
    manual: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    source_status: Vec<serde::de::IgnoredAny>,
    #[serde(default = "allowed_by_default")]
    reader_print: bool,
}

// ProcedureResponse explicitly omits a true reader_print.
fn allowed_by_default() -> bool {
    true
}

#[derive(Deserialize)]
pub struct Employee {
    pub employee_id: String,
    pub employee: String,
    pub station: String,
    pub shift: String,
    pub version: String,
    pub archived: bool,
}

#[derive(Deserialize)]
struct Roster {
    people: Vec<Employee>,
}

#[derive(Deserialize)]
pub struct Target {
    #[serde(default)]
    pub archived: bool,
    pub employee_id: String,
    pub skill_id: String,
    pub skill: String,
    pub level: u8,
    pub procedure_id: Option<String>,
}

#[derive(Deserialize)]
pub struct Skill {
    pub target: Target,
    pub version: String,
    pub level: Option<u8>,
    pub current_revision: Option<String>,
    pub gaps: Vec<String>,
    #[serde(default)]
    pub require_signatures: bool,
}

#[derive(Deserialize)]
pub struct Card {
    pub card_id: String,
    #[serde(default)]
    pub retired: bool,
    pub part_number: String,
    pub area: String,
    pub bin: String,
    pub stock_unit: String,
    pub trigger: String,
    pub refill: String,
}

#[derive(Deserialize)]
pub struct CardSummary {
    pub card: Card,
    pub version: String,
    pub needs_label: bool,
}

#[derive(Deserialize)]
pub struct Policy {
    pub approval_required: bool,
}

#[derive(Deserialize)]
pub struct CardAccess {
    pub revision: String,
    pub policy: Option<Policy>,
}

#[derive(Deserialize)]
pub struct Cards {
    pub access: Option<CardAccess>,
    #[serde(flatten)]
    pub page: Page<CardSummary>,
}

pub(super) fn query(search: &str, offset: u32) -> Result<Value, Error> {
    if offset > i32::MAX as u32
        || search.chars().count() > 96
        || search.chars().any(char::is_control)
    {
        return Err(Error::InvalidInput);
    }
    Ok(json!({"search":search,"offset":offset}))
}

impl<T> Page<T> {
    pub(super) fn check(&self, offset: u32) -> Result<(), Error> {
        if self
            .next_offset
            .is_some_and(|n| n <= offset || n > i32::MAX as u32)
        {
            return Err(Error::InvalidReply);
        }
        Ok(())
    }
}

impl Integration {
    pub fn procedures(&self, search: &str, offset: u32) -> Result<Page<Procedure>, Error> {
        let mut body = query(search, offset)?;
        body["show"] = json!("approved");
        self.access()?.require("procedures", false)?;
        let page: Page<Procedure> = self.send("/lean/procedures", body, None)?;
        page.check(offset)?;
        if page.items.iter().any(|p| p.status != "approved") {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }

    /// Text for supervised analysis. No media, signed evidence, source files or approval notes.
    pub fn procedure_text(&self, source: &ProcedureRef) -> Result<ProcedureText, Error> {
        serde_json::from_value(self.approved_detail(source)?.content).map_err(|_| Error::InvalidReply)
    }

    /// Bind every projection to the same current approved visibility and source checks.
    pub(super) fn approved_detail(&self, source: &ProcedureRef) -> Result<Detail, Error> {
        if !key(&source.procedure_id) || !revision(&source.revision) {
            return Err(Error::InvalidInput);
        }
        // The library-wide hold check requires supervision, even on a released revision.
        self.access()?.require("procedures", true)?;
        let doc: Detail = self.send(
            "/lean/procedure",
            json!({
                "procedure_id":source.procedure_id,"revision":source.revision,"check_library_holds":true
            }),
            None,
        )?;
        if !doc.reader_print {
            return Err(Error::Denied);
        }
        let approved = |p: &Procedure| {
            p.status == "approved"
                && p.procedure_id == source.procedure_id
                && p.revision == source.revision
        };
        if !approved(&doc.selected)
            || !doc.current.as_ref().is_some_and(approved)
            || doc.content["procedure_id"] != source.procedure_id
            || doc.content["title"] != doc.selected.title
            || doc.content["station"] != doc.selected.station
            || doc.held
            || doc.link_review_required
            || !doc.links_changed.is_empty()
            || doc.source_review_required
            || doc.manual.is_some()
            || !doc.source_status.is_empty()
        {
            return Err(Error::Conflict);
        }
        let steps = doc.content["steps"].as_array().ok_or(Error::InvalidReply)?;
        if !(1..=40).contains(&steps.len()) {
            return Err(Error::InvalidReply);
        }
        if steps.iter().any(|step| !step["document_source"].is_null()) {
            return Err(Error::Conflict);
        }
        Ok(doc)
    }

    pub fn profiles(&self) -> Result<Vec<Employee>, Error> {
        self.access()?.require("skills", true)?;
        let roster: Roster = self.send("/lean/skills-roster", json!({}), None)?;
        Ok(roster.people)
    }

    pub fn skills(&self, search: &str, offset: u32) -> Result<Page<Skill>, Error> {
        let body = query(search, offset)?;
        self.access()?.require("skills", true)?;
        let page: Page<Skill> = self.send("/lean/skills", body, None)?;
        page.check(offset)?;
        Ok(page)
    }

    pub fn cards(&self, search: &str, offset: u32) -> Result<Cards, Error> {
        self.card_page(search, offset, false)
    }

    /// Check the exact version and units before a separately reviewed restoration.
    pub fn retired_cards(&self, search: &str, offset: u32) -> Result<Cards, Error> {
        self.card_page(search, offset, true)
    }

    fn card_page(&self, search: &str, offset: u32, retired: bool) -> Result<Cards, Error> {
        let mut body = query(search, offset)?;
        body["summary_only"] = json!(true);
        if retired {
            body["show"] = json!("retired");
        }
        self.access()?.require("kanban", retired)?;
        let cards: Cards = self.send("/lean/cards", body, None)?;
        cards.page.check(offset)?;
        if cards
            .page
            .items
            .iter()
            .any(|item| item.card.retired != retired)
        {
            return Err(Error::InvalidReply);
        }
        Ok(cards)
    }

    pub(super) fn require_review(&self, card_id: &str, expected_policy: &str) -> Result<(), Error> {
        let cards: Cards = self.send(
            "/lean/cards",
            json!({"card_ids":[card_id],"summary_only":true}),
            None,
        )?;
        let rights = cards.access.ok_or(Error::ReviewRequired)?;
        if !rights.policy.is_some_and(|policy| policy.approval_required) {
            return Err(Error::ReviewRequired);
        }
        // The exact policy is checked again atomically by /lean/save-cards.
        if rights.revision != expected_policy {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}
