//! Preview an explicit roster on a single active edition. A plan is never a
//! credential, an approval, an attendance claim or a replacement of other plans.
use super::changes::{date, key, label, revision};
use super::{json, CourseView, Error, Integration, Receipt, Systems, Value};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseAssignment {
    pub course_id: String,
    pub revision: String,
    pub employees: Vec<String>,
    pub due_on: Option<String>,
    pub planned_on: Option<String>,
    #[serde(default)]
    pub station_pass: bool,
}

#[derive(Deserialize)]
struct Preview {
    today: String,
    preview: String,
    targets: Vec<PlannedTarget>,
    problems: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct PlannedTarget {
    target: TargetView,
    previous_level: Option<u8>,
    previous_due_on: Option<String>,
    previous_planned_on: Option<String>,
    achieved_level: Option<u8>,
    expires_on: Option<String>,
    version: String,
}

#[derive(Deserialize, Serialize)]
struct TargetView {
    employee_id: String,
    employee: String,
    station: String,
    shift: String,
    skill_id: String,
    skill: String,
    level: u8,
    procedure_id: Option<String>,
    due_on: Option<String>,
    archived: bool,
    #[serde(skip_serializing)]
    manual: Option<serde::de::IgnoredAny>,
}

impl CourseAssignment {
    pub(super) fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        key(&self.course_id)
            && revision(&self.revision)
            && (1..=100).contains(&self.employees.len())
            && self.employees.iter().all(|id| key(id) && seen.insert(id))
            && self.due_on.as_deref().is_none_or(date)
            && self
                .planned_on
                .as_ref()
                .is_none_or(|d| date(d) && self.due_on.as_ref().is_none_or(|due| d <= due))
    }

    pub(super) fn confirms(&self, receipt: &Receipt) -> bool {
        let mut codes = HashSet::new();
        receipt.outcome == "saved"
            && receipt.revision == self.revision
            && receipt.reference.split(',').all(|code| {
                code.len() == 12
                    && codes.insert(code)
                    && code
                        .bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'A'..=b'F'))
            })
            && codes.len() == self.employees.len()
    }

    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        linked: &mut bool,
    ) -> Result<(Value, Value), Error> {
        let (edition, _) =
            client.exact_course(&self.course_id, &self.revision, false, access, linked)?;
        let mut body = json!(self);
        let proposed: Preview = client.send("/lean/skills-plan", body.clone(), None)?;
        if !date(&proposed.today)
            || proposed.preview.len() != 64
            || !proposed
                .preview
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
        {
            return Err(Error::InvalidReply);
        }
        if !proposed.problems.is_empty()
            || self
                .due_on
                .as_ref()
                .is_some_and(|due| due < &proposed.today)
            || self
                .planned_on
                .as_ref()
                .is_some_and(|on| on < &proposed.today)
            || proposed
                .targets
                .iter()
                .any(|row| row.previous_planned_on.is_some())
        {
            return Err(Error::ReviewRequired);
        }
        self.check_targets(&edition.course, &proposed.targets)?;
        let mut before = json!(edition);
        before["today"] = json!(proposed.today);
        before["targets"] = json!(proposed.targets);
        body["preview"] = json!(proposed.preview);
        Ok((before, body))
    }

    fn check_targets(&self, course: &CourseView, targets: &[PlannedTarget]) -> Result<(), Error> {
        let skills: HashMap<_, _> = course.activities().map(|i| (&i.skill_id, i)).collect();
        if targets.len() != skills.len() * self.employees.len() {
            return Err(Error::InvalidReply);
        }
        let mut seen = HashSet::new();
        let mut people = HashMap::new();
        for row in targets {
            let t = &row.target;
            let requested = skills.get(&t.skill_id).ok_or(Error::InvalidReply)?;
            let identity = (&t.employee, &t.station, &t.shift);
            if !self.employees.contains(&t.employee_id)
                || !seen.insert((&t.employee_id, &t.skill_id))
                || people
                    .insert(&t.employee_id, identity)
                    .is_some_and(|old| old != identity)
                || !label(&t.employee)
                || !label(&t.station)
                || !label(&t.shift)
                || t.skill != requested.skill
                || t.level != requested.level
                || t.procedure_id != requested.procedure_id
                || t.due_on != self.due_on
                || t.archived
                || t.manual.is_some()
                || !(row.version == "0" || revision(&row.version))
                || row.previous_level.is_some_and(|n| !(1..=4).contains(&n))
                || row.achieved_level.is_some_and(|n| n > 4)
                || !row.previous_due_on.as_deref().is_none_or(date)
                || !row.expires_on.as_deref().is_none_or(date)
            {
                return Err(Error::InvalidReply);
            }
        }
        Ok(())
    }
}
