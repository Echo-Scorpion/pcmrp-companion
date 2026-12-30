//! One reviewed change to a simple step list. Structural edits reject every
//! control they cannot preserve, including a future unknown field.
use super::changes::{key, label, text};
use super::revisions::{edit_release, existing};
use super::{json, DraftStep, Error, Integration, PreparedRevision, Revision, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditSteps {
    pub procedure_id: String,
    pub expected_revision: String,
    pub revision_note: String,
    pub edit: StepEdit,
}

/// One-based positions. A move's destination is the position in the final list.
#[derive(Serialize, Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum StepEdit {
    Insert { position: u8, step: DraftStep },
    Move { from: u8, to: u8 },
    Remove { position: u8 },
}

fn plain(step: &Value) -> bool {
    let Some(fields) = step.as_object() else {
        return false;
    };
    ["title", "instruction", "expected"]
        .iter()
        .all(|k| step[*k].as_str().is_some_and(text))
        && fields.iter().all(|(field, value)| match field.as_str() {
            "title" | "instruction" | "expected" => true,
            "critical" | "require_photo" => value == false,
            "instruction_marks" | "expected_marks" | "media" | "fields" | "captions"
            | "choices" => value.as_array().is_some_and(Vec::is_empty),
            "warning" | "photo" | "photo_role" | "planned_seconds" | "seconds_per_part"
            | "check" | "document_source" | "link" => value.is_null(),
            _ => false,
        })
}

impl EditSteps {
    pub(super) fn valid(&self) -> bool {
        let allowed = |n: &u8| (1..=40).contains(n);
        key(&self.procedure_id)
            && existing(&self.expected_revision)
            && text(&self.revision_note)
            && match &self.edit {
                StepEdit::Insert { position, step } => {
                    allowed(position)
                        && label(&step.title)
                        && text(&step.instruction)
                        && text(&step.expected)
                        && step.warning.as_deref().is_none_or(text)
                }
                StepEdit::Move { from, to } => from != to && allowed(from) && allowed(to),
                StepEdit::Remove { position } => allowed(position),
            }
    }
    pub(super) fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        edit_release(
            client,
            &self.procedure_id,
            &self.expected_revision,
            &self.revision_note,
            |steps| {
                if !steps.iter().all(plain) {
                    return Err(Error::ReviewRequired);
                }
                let prior = steps.clone();
                let index = |n: &u8| usize::from(*n) - 1;
                match &self.edit {
                    StepEdit::Insert { position, step }
                        if steps.len() < 40 && index(position) <= steps.len() =>
                    {
                        steps.insert(index(position), json!(step));
                    }
                    StepEdit::Move { from, to }
                        if index(from) < steps.len() && index(to) < steps.len() =>
                    {
                        let moved = steps.remove(index(from));
                        steps.insert(index(to), moved);
                    }
                    StepEdit::Remove { position }
                        if steps.len() > 1 && index(position) < steps.len() =>
                    {
                        steps.remove(index(position));
                    }
                    _ => return Err(Error::InvalidInput),
                }
                if *steps == prior {
                    return Err(Error::InvalidInput);
                }
                Ok(json!({"steps":prior,"proposed_steps":steps}))
            },
        )
    }
}

pub struct ProcedureReview {
    pub procedure_id: String,
    pub result: Result<PreparedRevision, Error>,
}

impl Revision {
    fn edit_id(&self) -> Option<&str> {
        match self {
            Self::ReviseStep(input) => Some(&input.procedure_id),
            Self::EditSteps(input) => Some(&input.procedure_id),
            Self::EditProcedure(input) => Some(&input.procedure_id),
            Self::EditStepDetails(input) => Some(&input.procedure_id),
            _ => None,
        }
    }
}

impl Integration {
    /// Prepare up to 50 distinct edits one at a time. This iterator performs
    /// reads only. Present each result and confirm or skip it before continuing.
    pub fn prepare_procedure_batch(
        &self,
        edits: Vec<Revision>,
    ) -> Result<impl Iterator<Item = ProcedureReview> + '_, Error> {
        let mut seen = HashSet::new();
        if !(1..=50).contains(&edits.len())
            || !edits
                .iter()
                .all(|row| row.edit_id().is_some_and(|id| key(id) && seen.insert(id)))
        {
            return Err(Error::InvalidInput);
        }
        Ok(edits.into_iter().map(|change| ProcedureReview {
            procedure_id: change.edit_id().unwrap_or_default().to_owned(),
            result: self.prepare_revision(change),
        }))
    }
}
