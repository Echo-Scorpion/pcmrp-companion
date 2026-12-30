use super::{json, Error, Integration, ServiceContext, Uuid, Value};
use serde::{Deserialize, Serialize};

/// Closed input for a human reviewer. No field can select a destination or a caller.
#[derive(Serialize, Deserialize)]
#[serde(
    tag = "action",
    content = "fields",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Change {
    Procedure(ProcedureDraft),
    Profile(Profile),
    Observation(Observation),
    Kanban(KanbanDraft),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProcedureDraft {
    pub procedure_id: String,
    pub title: String,
    pub station: String,
    pub language: String,
    pub revision_note: String,
    pub steps: Vec<DraftStep>,
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub approvers: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftStep {
    pub title: String,
    pub instruction: String,
    pub expected: String,
    pub warning: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub employee_id: String,
    pub employee: String,
    pub station: String,
    pub shift: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProcedureRef {
    pub procedure_id: String,
    pub revision: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Observation {
    pub employee_id: String,
    pub skill_id: String,
    pub expected_version: String,
    pub level: u8,
    pub assessed_on: String,
    pub expires_on: Option<String>,
    pub trainer: String,
    pub evidence: String,
    pub procedure: Option<ProcedureRef>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Buy,
    Make,
    Move,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KanbanDraft {
    pub card_id: String,
    pub part_number: String,
    pub source_kind: SourceKind,
    pub source: String,
    pub area: String,
    pub bin: String,
    pub stock_unit: String,
    pub trigger: String,
    pub refill: String,
    pub note: String,
    pub expected_policy: String,
}

/// Retain this immutable value until the reviewed operation has a confirmed outcome.
pub struct Prepared {
    context: ServiceContext,
    installation: [u8; 32],
    command_id: Uuid,
    change: Change,
}

impl Prepared {
    pub fn change(&self) -> &Change {
        &self.change
    }
    pub fn command_id(&self) -> Uuid {
        self.command_id
    }
}

#[derive(Debug, Deserialize)]
pub struct Receipt {
    pub outcome: String,
    pub revision: String,
    pub reference: String,
}

pub(super) fn revision(value: &str) -> bool {
    value
        .parse::<i64>()
        .is_ok_and(|n| n > 0 && n.to_string() == value)
}

pub(super) fn key(value: &str) -> bool {
    (1..=31).contains(&value.len())
        && value.bytes().enumerate().all(|(n, b)| {
            b.is_ascii_uppercase()
                || b.is_ascii_digit()
                || (n > 0 && matches!(b, b'.' | b'_' | b'-'))
        })
}

pub(super) fn label(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 96 && !value.chars().any(char::is_control)
}

pub(super) fn text(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 1200
}

pub(super) fn date(value: &str) -> bool {
    chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .is_ok_and(|day| day.to_string() == value && value >= "1900-01-01")
}

pub(super) fn quantity(value: &str, positive: bool) -> bool {
    let (whole, decimal) = value.split_once('.').unwrap_or((value, ""));
    (1..=9).contains(&whole.len())
        && (!whole.starts_with('0') || whole == "0")
        && (!value.contains('.') || (1..=3).contains(&decimal.len()))
        && whole
            .bytes()
            .chain(decimal.bytes())
            .all(|b| b.is_ascii_digit())
        && (!positive || value.bytes().any(|b| matches!(b, b'1'..=b'9')))
}

impl Change {
    fn valid(&self) -> bool {
        match self {
            Self::Procedure(v) => {
                key(&v.procedure_id)
                    && label(&v.title)
                    && label(&v.station)
                    && text(&v.revision_note)
                    && label(&v.language)
                    && v.folder.as_deref().is_none_or(label)
                    && v.tags.len() <= 8
                    && v.tags.iter().all(|tag| label(tag))
                    && v.approvers.len() <= 2
                    && v.approvers.iter().all(|sid| label(sid))
                    && (1..=40).contains(&v.steps.len())
                    && v.steps.iter().all(|step| {
                        label(&step.title)
                            && text(&step.instruction)
                            && text(&step.expected)
                            && step.warning.as_deref().is_none_or(text)
                    })
            }
            Self::Profile(v) => {
                key(&v.employee_id) && label(&v.employee) && label(&v.station) && label(&v.shift)
            }
            Self::Observation(v) => {
                key(&v.employee_id)
                    && key(&v.skill_id)
                    && v.level <= 4
                    && revision(&v.expected_version)
                    && v.expected_version != i64::MAX.to_string()
                    && date(&v.assessed_on)
                    && v.expires_on
                        .as_ref()
                        .is_none_or(|d| date(d) && d >= &v.assessed_on)
                    && text(&v.evidence)
                    && label(&v.trainer)
                    && v.procedure
                        .as_ref()
                        .is_none_or(|r| key(&r.procedure_id) && revision(&r.revision))
            }
            Self::Kanban(v) => {
                key(&v.card_id)
                    && label(&v.part_number)
                    && v.part_number.chars().count() <= 48
                    && label(&v.source)
                    && label(&v.area)
                    && label(&v.bin)
                    && label(&v.stock_unit)
                    && v.stock_unit.chars().count() <= 12
                    && label(&v.note)
                    && revision(&v.expected_policy)
                    && quantity(&v.trigger, false)
                    && quantity(&v.refill, true)
            }
        }
    }

    fn wire(&self) -> (&'static str, Value) {
        match self {
            Self::Procedure(v) => (
                "/lean/save-procedure",
                json!({
                    "expected_revision":"0","expected_status":null,"expect_no_holds":true,
                    "approvers":v.approvers,
                    "content":{"procedure_id":v.procedure_id,"station":v.station,"title":v.title,
                        "language":v.language,"revision_note":v.revision_note,"requires_reverification":true,
                        "tags":v.tags,"folder":v.folder,"signoffs":v.approvers.len().max(1),"steps":v.steps}
                }),
            ),
            Self::Profile(v) => (
                "/lean/skills-people",
                json!({"people":[{"expected_version":"0",
                "employee_id":v.employee_id,"employee":v.employee,"station":v.station,"shift":v.shift}]}),
            ),
            Self::Observation(v) => (
                "/lean/assess",
                json!({"employee_id":v.employee_id,"skill_id":v.skill_id,
                "expected_version":v.expected_version,"assessment":{"kind":"observed","level":v.level,
                "assessed_on":v.assessed_on,"expires_on":v.expires_on,"trainer":v.trainer,"evidence":v.evidence,
                "procedure_id":v.procedure.as_ref().map(|r| &r.procedure_id),
                "procedure_revision":v.procedure.as_ref().map(|r| &r.revision)}}),
            ),
            Self::Kanban(v) => (
                "/lean/save-cards",
                json!({"expected_policy":v.expected_policy,"note":v.note,
                "rows":[{"expected_version":"0","card":{"card_id":v.card_id,"part_number":v.part_number,
                    "source_kind":v.source_kind,"source":v.source,"area":v.area,"bin":v.bin,
                    "stock_unit":v.stock_unit,"trigger":v.trigger,"refill":v.refill}}]}),
            ),
        }
    }

    fn confirms(&self, r: &Receipt) -> bool {
        match self {
            Self::Procedure(v) => {
                r.outcome == "draft" && r.revision == "1" && r.reference == v.procedure_id
            }
            Self::Profile(_) => {
                r.outcome == "saved" && r.revision == "1" && r.reference == "1 training record(s)"
            }
            Self::Observation(v) => {
                r.outcome == "assessed"
                    && r.reference == format!("{}/{}", v.employee_id, v.skill_id)
                    && v.expected_version
                        .parse::<i64>()
                        .is_ok_and(|n| (n + 1).to_string() == r.revision)
            }
            Self::Kanban(v) => {
                r.outcome == "kanban_submitted" && r.reference == v.card_id && revision(&r.revision)
            }
        }
    }
}

impl Integration {
    /// Validate and prepare locally. The changes remain available for a human review.
    pub fn prepare(&self, change: Change) -> Result<Prepared, Error> {
        if !change.valid() {
            return Err(Error::InvalidInput);
        }
        Ok(Prepared {
            context: self.context.clone(),
            installation: self.installation,
            change,
            command_id: Uuid::new_v4(),
        })
    }

    /// Invoke only after a person reviews this exact change. A retry uses the same Prepared value.
    pub fn submit_reviewed(&self, reviewed: &Prepared) -> Result<Receipt, Error> {
        if reviewed.context != self.context || reviewed.installation != self.installation {
            return Err(Error::Identity);
        }
        let access = self.access()?;
        match &reviewed.change {
            Change::Procedure(_) => access.require("procedures", true)?,
            Change::Profile(_) => access.require("skills", true)?,
            Change::Observation(v) => {
                access.require("skills", true)?;
                if v.procedure.is_some() {
                    access.require("procedures", false)?;
                }
            }
            Change::Kanban(v) => {
                access.require("kanban", true)?;
                self.require_review(&v.card_id, &v.expected_policy)?;
            }
        }
        let (path, body) = reviewed.change.wire();
        let receipt: Receipt = self.send(path, body, Some(reviewed.command_id))?;
        if !reviewed.change.confirms(&receipt) {
            return Err(Error::Unconfirmed);
        }
        Ok(receipt)
    }
}
