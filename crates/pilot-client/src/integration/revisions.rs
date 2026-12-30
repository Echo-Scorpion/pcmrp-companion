//! Human-reviewed changes to an exact existing record. Only signed service reads
//! supply protected fields. No opaque document, route or identity is accepted from a job.
use super::changes::{key, label, quantity, revision, text};
use super::{
    json, CourseAssignment, CourseDraft, CourseRevision, CourseStatus, EditSteps, Error,
    Integration, Receipt, ServiceContext, SetProcedureArchived, Uuid, Value,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "action",
    content = "fields",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Revision {
    ReviseStep(StepRevision),
    EditSteps(EditSteps),
    EditProcedure(Box<super::EditProcedure>),
    EditStepDetails(Box<super::EditStepDetails>),
    DraftProcedure(Box<super::DraftProcedure>),
    SetProcedureArchived(SetProcedureArchived),
    UpdateProfile(ProfileRevision),
    AmendPerson(Box<super::AmendPerson>),
    DefineSkill(super::DefineSkill),
    RecordTraining(Box<super::RecordTraining>),
    EditCourseSections(super::EditCourseSections),
    UpdateCard(CardRevision),
    ConfigureCard(Box<super::ConfigureCard>),
    SetCardRetired(super::SetCardRetired),
    CreateCourse(CourseDraft),
    ReviseCourse(CourseRevision),
    SetCourseArchived(CourseStatus),
    AssignCourse(CourseAssignment),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepRevision {
    pub procedure_id: String,
    pub expected_revision: String,
    pub step: u8,
    pub instruction: String,
    pub expected: String,
    pub revision_note: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileRevision {
    pub employee_id: String,
    pub expected_version: String,
    pub employee: String,
    pub station: String,
    pub shift: String,
    pub archived: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardRevision {
    pub card_id: String,
    pub expected_version: String,
    pub expected_policy: String,
    pub part_number: String,
    pub stock_unit: String,
    pub area: String,
    pub bin: String,
    pub trigger: String,
    pub refill: String,
    pub retired: bool,
    pub note: String,
}

/// Display before() and change() together. Only a human may choose to submit.
/// Show pictures, clips and certificate contents privately. Never log the full JSON.
/// Reuse this exact value on an uncertain response. Do not serialize service data.
pub struct PreparedRevision {
    context: ServiceContext,
    installation: [u8; 32],
    command_id: Uuid,
    change: Revision,
    before: Value,
    body: Value,
    procedure_uploads: Vec<super::procedure_upload::Upload>,
    training_uploads: Vec<super::training_upload::Upload>,
    requires_procedures: bool,
    requires_purchasing: bool,
}

impl PreparedRevision {
    pub fn before(&self) -> &Value {
        &self.before
    }
    pub fn change(&self) -> &Revision {
        &self.change
    }
    pub fn command_id(&self) -> Uuid {
        self.command_id
    }
}

pub(super) fn existing(value: &str) -> bool {
    revision(value) && value != i64::MAX.to_string()
}
pub(super) fn advanced(previous: &str, receipt: &Receipt) -> bool {
    previous
        .parse::<i64>()
        .ok()
        .and_then(|n| n.checked_add(1))
        .is_some_and(|v| receipt.revision == v.to_string())
}

impl Revision {
    fn full_card(&self) -> bool {
        matches!(self, Self::ConfigureCard(_) | Self::SetCardRetired(_))
    }

    fn system(&self) -> &'static str {
        match self {
            Self::ReviseStep(_)
            | Self::EditSteps(_)
            | Self::EditProcedure(_)
            | Self::EditStepDetails(_)
            | Self::DraftProcedure(_)
            | Self::SetProcedureArchived(_) => "procedures",
            Self::UpdateProfile(_)
            | Self::AmendPerson(_)
            | Self::DefineSkill(_)
            | Self::RecordTraining(_)
            | Self::EditCourseSections(_)
            | Self::CreateCourse(_)
            | Self::ReviseCourse(_)
            | Self::SetCourseArchived(_)
            | Self::AssignCourse(_) => "skills",
            Self::UpdateCard(_) | Self::ConfigureCard(_) | Self::SetCardRetired(_) => "kanban",
        }
    }
    fn valid(&self) -> bool {
        match self {
            Self::ConfigureCard(v) => v.valid(),
            Self::SetCardRetired(v) => v.valid(),
            Self::DefineSkill(v) => v.valid(),
            Self::RecordTraining(v) => v.valid(),
            Self::AmendPerson(v) => v.valid(),
            Self::EditCourseSections(v) => v.valid(),
            Self::CreateCourse(v) => v.valid(),
            Self::SetProcedureArchived(v) => v.valid(),
            Self::EditSteps(v) => v.valid(),
            Self::EditProcedure(v) => v.valid(),
            Self::EditStepDetails(v) => v.valid(),
            Self::DraftProcedure(v) => v.valid(),
            Self::ReviseCourse(v) => v.valid(),
            Self::SetCourseArchived(v) => key(&v.course_id) && existing(&v.expected_version),
            Self::AssignCourse(v) => v.valid(),
            Self::ReviseStep(v) => {
                key(&v.procedure_id)
                    && existing(&v.expected_revision)
                    && (1..=40).contains(&v.step)
                    && text(&v.instruction)
                    && text(&v.expected)
                    && text(&v.revision_note)
            }
            Self::UpdateProfile(v) => {
                key(&v.employee_id)
                    && existing(&v.expected_version)
                    && label(&v.employee)
                    && label(&v.station)
                    && label(&v.shift)
            }
            Self::UpdateCard(v) => {
                key(&v.card_id)
                    && existing(&v.expected_version)
                    && revision(&v.expected_policy)
                    && label(&v.part_number)
                    && v.part_number.chars().count() <= 48
                    && label(&v.stock_unit)
                    && v.stock_unit.chars().count() <= 12
                    && label(&v.bin)
                    && label(&v.area)
                    && label(&v.note)
                    && quantity(&v.trigger, false)
                    && quantity(&v.refill, true)
            }
        }
    }
    fn confirms(&self, receipt: &Receipt) -> bool {
        match self {
            Self::ConfigureCard(v) => super::kanban_edits::submitted(&v.card_id,receipt),
            Self::SetCardRetired(v) => super::kanban_edits::submitted(&v.card_id,receipt),
            Self::AmendPerson(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == "1 training record(s)"
                    && advanced(&v.expected_version, receipt)
            }
            Self::DefineSkill(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == v.skill_id
                    && advanced(&v.expected_version, receipt)
            }
            Self::RecordTraining(v) => {
                let outcome = if v.observation.is_some() { "assessed" } else { "saved" };
                receipt.outcome == outcome
                    && receipt.reference == format!("{}/{}", v.employee_id, v.skill_id)
                    && advanced(&v.expected_version, receipt)
            }
            Self::EditCourseSections(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == v.course_id
                    && advanced(&v.expected_version, receipt)
            }
            Self::CreateCourse(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == v.course_id
                    && receipt.revision == "1"
            }
            Self::ReviseCourse(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == v.course_id
                    && advanced(&v.expected_version, receipt)
            }
            Self::SetCourseArchived(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == v.course_id
                    && advanced(&v.expected_version, receipt)
            }
            Self::AssignCourse(v) => v.confirms(receipt),
            Self::EditSteps(v) => {
                receipt.outcome == "draft"
                    && receipt.reference == v.procedure_id
                    && advanced(&v.expected_revision, receipt)
            }
            Self::EditProcedure(v) => {
                receipt.outcome == "draft"
                    && receipt.reference == v.procedure_id
                    && advanced(&v.expected_revision, receipt)
            }
            Self::EditStepDetails(v) => {
                receipt.outcome == "draft"
                    && receipt.reference == v.procedure_id
                    && advanced(&v.expected_revision, receipt)
            }
            Self::DraftProcedure(v) => {
                receipt.outcome == "draft"
                    && receipt.reference == v.procedure_id
                    && advanced(&v.expected_revision, receipt)
            }
            Self::SetProcedureArchived(v) => {
                receipt.outcome == "recorded"
                    && receipt.reference == v.procedure_id
                    && advanced(&v.expected_version, receipt)
            }
            Self::ReviseStep(v) => {
                receipt.outcome == "draft"
                    && receipt.reference == v.procedure_id
                    && advanced(&v.expected_revision, receipt)
            }
            Self::UpdateProfile(v) => {
                receipt.outcome == "saved"
                    && receipt.reference == "1 training record(s)"
                    && advanced(&v.expected_version, receipt)
            }
            Self::UpdateCard(v) => {
                receipt.outcome == "kanban_submitted"
                    && receipt.reference == v.card_id
                    && revision(&receipt.revision)
            }
        }
    }
}

impl Integration {
    /// Reads the exact source for comparison. This function never writes.
    pub fn prepare_revision(&self, change: Revision) -> Result<PreparedRevision, Error> {
        if !change.valid() {
            return Err(Error::InvalidInput);
        }
        let access = self.scoped_access(change.full_card())?;
        access.require(change.system(), true)?;
        let mut requires_procedures = false;
        let mut requires_purchasing = false;
        let mut procedure_uploads = Vec::new();
        let mut training_uploads = Vec::new();
        let (before, body) = match &change {
            Revision::ReviseStep(input) => input.read(self)?,
            Revision::EditSteps(input) => input.read(self)?,
            Revision::EditProcedure(input) => input.read(self)?,
            Revision::EditStepDetails(input) => input.read(self)?,
            Revision::DraftProcedure(input) => input.read(self, &mut procedure_uploads)?,
            Revision::SetProcedureArchived(input) => input.read(self)?,
            Revision::UpdateProfile(input) => input.read(self)?,
            Revision::AmendPerson(input) => input.read(self)?,
            Revision::DefineSkill(input) => input.read(self)?,
            Revision::RecordTraining(input) => input.read(
                self, &access, &mut requires_procedures, &mut training_uploads,
            )?,
            Revision::EditCourseSections(input) => {
                input.read(self, &access, &mut requires_procedures)?
            }
            Revision::UpdateCard(input) => input.read(self)?,
            Revision::ConfigureCard(input) => input.read(
                self, &access, &mut requires_procedures, &mut requires_purchasing,
            )?,
            Revision::SetCardRetired(input) => input.read(
                self, &access, &mut requires_procedures, &mut requires_purchasing,
            )?,
            Revision::CreateCourse(input) => input.read(self, &access, &mut requires_procedures)?,
            Revision::ReviseCourse(input) => input.read(self, &access, &mut requires_procedures)?,
            Revision::SetCourseArchived(input) => {
                input.read(self, &access, &mut requires_procedures)?
            }
            Revision::AssignCourse(input) => input.read(self, &access, &mut requires_procedures)?,
        };
        Ok(PreparedRevision {
            context: self.context.clone(),
            installation: self.installation,
            command_id: Uuid::new_v4(),
            change,
            before,
            body,
            procedure_uploads,
            training_uploads,
            requires_procedures,
            requires_purchasing,
        })
    }

    /// The service enforces versions and holds atomically. Do not reconstruct a reviewed
    /// request from the new live record on a retry after a missing response.
    pub fn submit_reviewed_revision(&self, reviewed: &PreparedRevision) -> Result<Receipt, Error> {
        if reviewed.context != self.context || reviewed.installation != self.installation {
            return Err(Error::Identity);
        }
        let access = self.scoped_access(reviewed.change.full_card())?;
        access.require(reviewed.change.system(), true)?;
        if reviewed.requires_purchasing && !access.purchasing {
            return Err(Error::Denied);
        }
        if reviewed.requires_procedures {
            access.require("procedures", false)?;
        }
        for upload in &reviewed.procedure_uploads {
            upload.stage(self)?;
        }
        for upload in &reviewed.training_uploads {
            upload.stage(self)?;
        }
        let path = match &reviewed.change {
            Revision::CreateCourse(_)
            | Revision::EditCourseSections(_)
            | Revision::ReviseCourse(_)
            | Revision::SetCourseArchived(_) => "/lean/skills-course",
            Revision::AssignCourse(_) => "/lean/skills-assign",
            Revision::ReviseStep(_)
            | Revision::EditSteps(_)
            | Revision::EditProcedure(_)
            | Revision::DraftProcedure(_)
            | Revision::EditStepDetails(_) => "/lean/save-procedure",
            Revision::SetProcedureArchived(_) => "/lean/sop-set-archived",
            Revision::UpdateProfile(_) | Revision::AmendPerson(_) => "/lean/skills-people",
            Revision::DefineSkill(_) => "/lean/skills-definition",
            Revision::RecordTraining(_) => "/lean/skills-record",
            Revision::UpdateCard(card) => {
                self.require_review(&card.card_id, &card.expected_policy)?;
                "/lean/save-cards"
            }
            Revision::ConfigureCard(card) => {
                self.require_review(&card.card_id, &card.expected_policy)?;
                "/lean/save-cards"
            }
            Revision::SetCardRetired(card) => {
                self.require_review(&card.card_id, &card.expected_policy)?;
                "/lean/save-cards"
            }
        };
        let receipt: Receipt = self.send(path, reviewed.body.clone(), Some(reviewed.command_id))?;
        if !reviewed.change.confirms(&receipt) {
            return Err(Error::Unconfirmed);
        }
        Ok(receipt)
    }
}

fn populated(v: &Value) -> bool {
    !v.is_null() && !v.as_array().is_some_and(Vec::is_empty)
}

pub(super) fn edit_release(
    client: &Integration,
    procedure_id: &str,
    expected_revision: &str,
    revision_note: &str,
    transform: impl FnOnce(&mut Vec<Value>) -> Result<Value, Error>,
) -> Result<(Value, Value), Error> {
    edit_content(
        client,
        procedure_id,
        expected_revision,
        revision_note,
        false,
        |content| transform(content["steps"].as_array_mut().ok_or(Error::InvalidReply)?),
    )
}

pub(super) fn edit_content(
    client: &Integration,
    procedure_id: &str,
    expected_revision: &str,
    revision_note: &str,
    metadata_only: bool,
    transform: impl FnOnce(&mut Value) -> Result<Value, Error>,
) -> Result<(Value, Value), Error> {
    let mut doc:Value=client.send("/lean/procedure",
            json!({"procedure_id":procedure_id,"revision":expected_revision,"check_library_holds":true}),None)?;
    if doc.get("reader_print").is_some_and(|allowed| allowed != true) {
        return Err(Error::Denied);
    }
    for name in ["selected", "current", "latest"] {
        let head = &doc[name];
        if head["procedure_id"] != procedure_id
            || head["status"] != "approved"
            || head["revision"] != expected_revision
        {
            return Err(Error::Conflict);
        }
    }
    let mut content = doc["content"].take();
    if doc["held"] != false
        || content["procedure_id"] != procedure_id
        || !content["title"].is_string()
        || content["title"] != doc["selected"]["title"]
        || content["station"] != doc["selected"]["station"]
        || doc["source_review_required"] == true
        || doc["link_review_required"] == true
        || populated(&doc["links_changed"])
    {
        return Err(Error::Conflict);
    }
    // Changing a step can invalidate translations or a quoted cover note.
    // Metadata-only edits keep those blocks and their source steps intact.
    if doc["review_pool"] == true
        || ["manual", "handoff", "source_status", "source_snapshot"]
            .iter()
            .any(|key| populated(&doc[*key]))
        || (!metadata_only && (populated(&content["translations"]) || populated(&content["paper"]["cover_notes"])))
    {
        return Err(Error::ReviewRequired);
    }
    let mut approvers = Vec::new();
    if let Some(people) = doc.get("approvers") {
        for person in people.as_array().ok_or(Error::InvalidReply)? {
            let sid = person["sid"]
                .as_str()
                .filter(|sid| label(sid))
                .ok_or(Error::InvalidReply)?;
            if approvers.contains(&sid) {
                return Err(Error::InvalidReply);
            }
            approvers.push(sid);
        }
    }
    let signoffs = content["signoffs"]
        .as_u64()
        .filter(|n| (1..=2).contains(n))
        .ok_or(Error::InvalidReply)?;
    if !approvers.is_empty() && approvers.len() != signoffs as usize {
        return Err(Error::ReviewRequired);
    }
    let steps = content["steps"].as_array().ok_or(Error::InvalidReply)?;
    if steps
        .iter()
        .any(|item| populated(&item["document_source"]) || populated(&item["link"]))
    {
        return Err(Error::ReviewRequired);
    }
    if !(1..=40).contains(&steps.len()) {
        return Err(Error::InvalidReply);
    }
    let mut before = transform(&mut content)?;
    before["procedure_id"] = json!(procedure_id);
    before["revision"] = json!(expected_revision);
    before["title"] = doc["selected"]["title"].clone();
    before["signoffs"] = json!(signoffs);
    content["requires_reverification"] = json!(true);
    content["revision_note"] = json!(revision_note);
    Ok((
        before,
        json!({"content":content,"expected_revision":expected_revision,
            "expected_status":"approved","expect_no_holds":true,"approvers":approvers}),
    ))
}

impl StepRevision {
    fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        edit_release(
            client,
            &self.procedure_id,
            &self.expected_revision,
            &self.revision_note,
            |steps| {
                let step = steps
                    .get_mut(usize::from(self.step) - 1)
                    .ok_or(Error::Conflict)?;
                if [
                    "instruction_marks",
                    "expected_marks",
                    "fields",
                    "choices",
                    "check",
                ]
                .iter()
                .any(|key| populated(&step[*key]))
                {
                    return Err(Error::ReviewRequired);
                }
                let old = step["instruction"].as_str().ok_or(Error::InvalidReply)?;
                let expected = step["expected"].as_str().ok_or(Error::InvalidReply)?;
                if old == self.instruction && expected == self.expected {
                    return Err(Error::InvalidInput);
                }
                let before = json!({"step":self.step,"step_title":step["title"],"instruction":old,
            "expected":expected,"warning":step["warning"],"critical":step["critical"]==true});
                step["instruction"] = json!(self.instruction);
                step["expected"] = json!(self.expected);
                Ok(before)
            },
        )
    }
}

// Changing archive status is a separate review. Do not smuggle a location, name
// or quantity change into archiving or restoration. Reject an unchanged input too.
fn separate_status(archived: bool, desired: bool, changed: bool) -> Result<(), Error> {
    let valid = if archived == desired {
        !archived && changed
    } else {
        !changed
    };
    if !valid {
        return Err(Error::InvalidInput);
    }
    Ok(())
}

impl ProfileRevision {
    fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        let roster: Value = client.send("/lean/skills-roster", json!({}), None)?;
        let mut matches = roster["people"]
            .as_array()
            .ok_or(Error::InvalidReply)?
            .iter()
            .filter(|row| row["employee_id"] == self.employee_id);
        let current = matches.next().ok_or(Error::Conflict)?;
        if matches.next().is_some() || current["version"] != self.expected_version {
            return Err(Error::Conflict);
        }
        if current.get("account_sid") != Some(&Value::Null) || current["active_access"] != false {
            return Err(Error::ReviewRequired);
        }
        let archived = current["archived"].as_bool().ok_or(Error::InvalidReply)?;
        if ["employee", "station", "shift"]
            .iter()
            .any(|key| !current[*key].is_string())
        {
            return Err(Error::InvalidReply);
        }
        separate_status(
            archived,
            self.archived,
            current["employee"] != self.employee
                || current["station"] != self.station
                || current["shift"] != self.shift,
        )?;
        let before = json!({"employee_id":self.employee_id,"employee":current["employee"],"station":current["station"],
            "shift":current["shift"],"archived":archived,"version":self.expected_version});
        Ok((before, json!({"people":[self]})))
    }
}

impl CardRevision {
    fn read(&self, client: &Integration) -> Result<(Value, Value), Error> {
        let mut page: Value = client.send(
            "/lean/cards",
            json!({"card_ids":[self.card_id],
            "summary_only":false,"show":"all"}),
            None,
        )?;
        if page["access"]["policy"]["approval_required"] != true {
            return Err(Error::ReviewRequired);
        }
        if page["access"]["revision"] != self.expected_policy
            || !page["next_offset"].is_null()
            || !page["items"].as_array().is_some_and(|rows| rows.len() == 1)
        {
            return Err(Error::Conflict);
        }
        let row = &mut page["items"][0];
        let mut card = row["card"].take();
        if row["version"] != self.expected_version
            || row["pending"] != false
            || card["card_id"] != self.card_id
            || card["part_number"] != self.part_number
            || card["stock_unit"] != self.stock_unit
            || !(row.get("refill") == Some(&Value::Null)
                || matches!(
                    row["refill"]["state"].as_str(),
                    Some("cancelled" | "refilled")
                ))
        {
            return Err(Error::Conflict);
        }
        if row["has_supplier"] != false || populated(&card["supplier"]) {
            return Err(Error::ReviewRequired);
        }
        let retired = card["retired"].as_bool().ok_or(Error::InvalidReply)?;
        let mut before = json!({"card_id":self.card_id,"part_number":self.part_number,"stock_unit":self.stock_unit,
            "version":self.expected_version,"retired":retired,"second_bin":card["second_bin"]});
        let mut changed = false;
        for (name, value) in [
            ("area", &self.area),
            ("bin", &self.bin),
            ("trigger", &self.trigger),
            ("refill", &self.refill),
        ] {
            let original = card[name].as_str().ok_or(Error::InvalidReply)?;
            changed |= original != value.as_str();
            before[name] = json!(original);
            card[name] = json!(value);
        }
        separate_status(retired, self.retired, changed)?;
        card["retired"] = json!(self.retired);
        Ok((
            before,
            json!({"expected_policy":self.expected_policy,"note":self.note,
            "rows":[{"card":card,"expected_version":self.expected_version}]}),
        ))
    }
}
