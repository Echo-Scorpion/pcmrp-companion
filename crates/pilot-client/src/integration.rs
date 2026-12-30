//! Narrow blocking client for an approved Windows integration. Construct on the worker
//! that owns the enrolled identity. No arbitrary routes, SQL, credentials or automatic writes.
use crate::{Client, Enrollment, Reply, Request, ServiceContext};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

mod activity;
mod changes;
mod course_edits;
mod course_plan;
mod course_sections;
mod kanban;
mod kanban_edits;
mod kanban_values;
mod lifecycle;
mod lookups;
mod procedure_draft;
mod procedure_plans;
mod procedure_source;
mod procedure_upload;
mod procedure_edits;
mod procedure_configuration;
mod procedure_search;
mod reads;
mod revisions;
mod skill_people;
mod skills_registration;
mod step_edits;
mod training;
mod training_upload;
pub use activity::*;
pub use changes::*;
pub use course_edits::*;
pub use course_plan::*;
pub use course_sections::*;
pub use kanban::*;
pub use kanban_edits::*;
pub use kanban_values::*;
pub use lifecycle::*;
pub use lookups::*;
pub use procedure_draft::*;
pub use procedure_plans::{DraftHandoff, DraftSchedule, DraftTracking};
pub use procedure_upload::{DraftAttachment, DraftThumbnail};
pub use procedure_edits::*;
pub use procedure_configuration::*;
pub use procedure_search::*;
pub use reads::*;
pub use revisions::*;
pub use skill_people::*;
pub use skills_registration::*;
pub use step_edits::*;
pub use training::*;
pub use training_upload::{TrainingCertificate, TrainingPhoto};
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Enrollment,
    Identity,
    Denied,
    ReviewRequired,
    InvalidInput,
    Conflict,
    Unavailable,
    InvalidReply,
    /// A write may have committed. Keep the same Prepared value for manual recovery.
    Unconfirmed,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Enrollment => "Check the approved Companion enrollment.",
            Self::Identity => "Check the enrolled Windows identity and service.",
            Self::Denied => "The current account does not have this access.",
            Self::ReviewRequired => "Open Companion to review the approval requirements.",
            Self::InvalidInput => "Check the named fields and versions.",
            Self::Conflict => "Refresh and review the current record.",
            Self::Unavailable => "The service is unavailable.",
            Self::InvalidReply => "The response could not be verified.",
            Self::Unconfirmed => {
                "Outcome unknown. Recheck or retry the identical reviewed command."
            }
        })
    }
}

impl std::error::Error for Error {}

trait Transport: Send + Sync {
    fn send(&self, request: Request) -> Result<Reply, Error>;
}

impl Transport for Client {
    fn send(&self, request: Request) -> Result<Reply, Error> {
        // Leave all account and credential handling inside the existing client.
        if self
            .employee_account(json!({"action":"status"}))
            .map_err(|_| Error::Identity)?
            != json!({"status":"windows"})
        {
            return Err(Error::Identity);
        }
        self.http(request).map_err(|_| Error::Unavailable)
    }
}

pub struct Integration {
    transport: Box<dyn Transport>,
    context: ServiceContext,
    installation: [u8; 32],
}

fn verify_installation(
    bytes: &[u8],
    approved: [u8; 32],
    context: &ServiceContext,
) -> Result<(), Error> {
    let enrolled = Enrollment::parse_service(bytes).map_err(|_| Error::Enrollment)?;
    let actual: [u8; 32] = Sha256::digest(bytes).into();
    if actual != approved {
        return Err(Error::Enrollment);
    }
    if !context.valid_for(enrolled.instance_id) || context.actor_sid.starts_with("S-1-5-21-0-0-1-")
    {
        return Err(Error::Identity);
    }
    Ok(())
}

#[derive(Deserialize)]
struct Answer<T> {
    contract: String,
    context: ServiceContext,
    #[serde(flatten)]
    data: T,
}

#[derive(Deserialize)]
struct Access {
    systems: Systems,
    #[serde(default)]
    permissions: BuyerAccess,
}

#[derive(Default, Deserialize)]
struct BuyerAccess {
    #[serde(default)]
    purchasing: bool,
}

#[derive(Deserialize)]
struct Systems {
    enabled: Vec<String>,
    supervised: Vec<String>,
    #[serde(skip)]
    purchasing: bool,
}

impl Systems {
    fn require(&self, system: &str, supervisor: bool) -> Result<(), Error> {
        if !self.enabled.iter().any(|name| name == system)
            || (supervisor && !self.supervised.iter().any(|name| name == system))
        {
            return Err(Error::Denied);
        }
        Ok(())
    }
}

impl Integration {
    /// The trusted host supplies the expected actor, instance and digest from its
    /// independent deployment approval. Never derive them from an incoming job.
    pub fn open(
        bytes: &[u8],
        approved_enrollment_sha256: [u8; 32],
        expected: ServiceContext,
    ) -> Result<Self, Error> {
        verify_installation(bytes, approved_enrollment_sha256, &expected)?;
        let client = Client::new_service(bytes).map_err(|_| Error::Enrollment)?;
        Ok(Self {
            transport: Box::new(client),
            context: expected,
            installation: approved_enrollment_sha256,
        })
    }

    fn access(&self) -> Result<Systems, Error> {
        self.scoped_access(false)
    }

    fn scoped_access(&self, include_purchasing: bool) -> Result<Systems, Error> {
        let mut body=json!({"include_systems":true});
        if include_purchasing {
            body["include_purchasing"]=json!(true);
        }
        let mut access: Access = self.send("/users/access", body, None)?;
        access.systems.purchasing=include_purchasing && access.permissions.purchasing;
        Ok(access.systems)
    }

    fn send<T: DeserializeOwned>(
        &self,
        path: &'static str,
        mut body: Value,
        id: Option<Uuid>,
    ) -> Result<T, Error> {
        if path != "/users/access" {
            body["expected_context"] = json!(&self.context);
        }
        let request = Request {
            method: "POST".into(),
            path: path.into(),
            contract: "companion-v1".into(),
            command_id: id.map(|id| id.to_string()).unwrap_or_default(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: body.to_string(),
        };
        request
            .validate_for(crate::Surface::Companion)
            .map_err(|_| Error::InvalidInput)?;
        let unverified = if id.is_some() {
            Error::Unconfirmed
        } else {
            Error::InvalidReply
        };
        let reply = self.transport.send(request).map_err(|error| match error {
            Error::Unavailable if id.is_some() => Error::Unconfirmed,
            _ => error,
        })?;
        match reply.status {
            200 => {}
            401 | 403 => return Err(Error::Denied),
            409 => return Err(Error::Conflict),
            400 | 422 => return Err(Error::InvalidInput),
            _ if id.is_some() => return Err(Error::Unconfirmed),
            _ => return Err(Error::Unavailable),
        }
        let bytes = STANDARD.decode(reply.body_base64).map_err(|_| unverified)?;
        let answer: Answer<T> = serde_json::from_slice(&bytes).map_err(|_| unverified)?;
        if answer.context != self.context || answer.contract != "companion-v1" {
            return Err(if id.is_some() {
                Error::Unconfirmed
            } else {
                Error::Identity
            });
        }
        Ok(answer.data)
    }
}
