//! Enrolled pilot HTTP only. No SQL, domain-sidecar or caller-selected origin.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use uuid::Uuid;

#[cfg(windows)]
mod artifacts;
#[cfg(windows)]
pub mod card_image;
#[cfg(windows)]
mod client;
#[cfg(windows)]
mod employee;
#[cfg(windows)]
pub mod integration;
#[cfg(windows)]
mod device_files;
#[cfg(windows)]
mod linked;
#[cfg(windows)]
pub use linked::{LinkedFolders, LinkedItem};
#[cfg(windows)]
mod suppliers;
#[cfg(windows)]
pub use suppliers::SupplierSelection;
#[cfg(windows)]
mod library;
#[cfg(windows)]
pub use library::{DrawingSelection, DrawingStore};
#[cfg(windows)]
mod reports;
#[cfg(windows)]
pub use reports::{ReportOriginal, ReportSelection, ReportStore};
#[cfg(windows)]
mod print_identity;
#[cfg(windows)]
mod protected_bytes;
#[cfg(windows)]
mod print_spooler;
#[cfg(windows)]
mod printing;
#[cfg(windows)]
pub use printing::{
    PrintGroupHistory, PrintGroupRequest, PrintGroupStatus, PrintGroupStore, PrintHistory,
    PrintOutcome, PrintReceipt, PrintRejection, PrintRejectionReason, PrintRequest, PrintStore,
    PrinterCapabilities, PrinterQueue, SpoolEvidence, SpoolState, Staple, SubmissionState,
};
#[cfg(windows)]
mod viewer;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use artifacts::{ArtifactInfo, ArtifactStore};
#[cfg(windows)]
pub use client::{Chunk, Client};
#[cfg(all(test, windows))]
mod test_server;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ServiceContext {
    pub instance_id: String,
    pub actor_sid: String,
}

#[cfg(windows)]
impl ServiceContext {
    pub(crate) fn valid_for(&self, instance: Uuid) -> bool {
        let sid: Vec<_> = self.actor_sid.split('-').collect();
        self.instance_id == instance.to_string()
            && sid.len() == 8
            && sid[..4] == ["S", "1", "5", "21"]
            && sid[4..]
                .iter()
                .all(|part| part.parse::<u32>().is_ok_and(|n| n.to_string() == *part))
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Enrollment {
    version: u32,
    instance_id: Uuid,
    host: String,
    port: u16,
    certificate_sha256: String,
    #[serde(default)]
    contract: Option<String>,
    #[serde(skip)]
    surface: Surface,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum Surface {
    #[default]
    Pilot,
    Companion,
}

impl Enrollment {
    pub fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        Self::parse_for(bytes, Surface::Pilot)
    }

    /// Explicit service enrollment has a different version and contract marker.
    /// The installed pilot record cannot be adopted as a service destination.
    pub fn parse_service(bytes: &[u8]) -> Result<Self, &'static str> {
        Self::parse_for(bytes, Surface::Companion)
    }

    fn parse_for(bytes: &[u8], surface: Surface) -> Result<Self, &'static str> {
        if bytes.len() > 4096 {
            return Err("Pilot enrollment is too large");
        }
        let mut value: Self =
            serde_json::from_slice(bytes).map_err(|_| "Invalid service enrollment")?;
        let address: Ipv4Addr = value.host.parse().map_err(|_| "Invalid pilot address")?;
        let valid_surface = match surface {
            Surface::Pilot => value.version == 1 && value.port == 18448 && value.contract.is_none(),
            Surface::Companion => {
                value.version == 2
                    && value.port != 0
                    && value.contract.as_deref() == Some("companion-v1")
            }
        };
        if !valid_surface
            || value.instance_id.is_nil()
            || !address.is_private()
            || address.to_string() != value.host
            || value.certificate_sha256.len() != 64
            || !value
                .certificate_sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b))
        {
            return Err("Invalid pilot enrollment");
        }
        value.surface = surface;
        Ok(value)
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    pub method: String,
    pub path: String,
    pub contract: String,
    pub command_id: String,
    pub cursor: String,
    pub content_type: String,
    pub body: String,
}

impl std::fmt::Debug for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Request")
            .field("method", &self.method)
            .field("path", &self.path)
            .field("contract", &self.contract)
            .finish_non_exhaustive()
    }
}

fn canonical_uuid(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value)
}

/// Both native admission points use the same route and concurrency limits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HttpLane {
    Ordinary,
    OriginalContent,
    PolicyRead,
    Classification,
}

impl HttpLane {
    pub fn limit(self) -> usize {
        match self {
            Self::Ordinary | Self::OriginalContent => 2,
            Self::PolicyRead | Self::Classification => 1,
        }
    }
}

impl Request {
    pub fn http_lane(&self, service: bool) -> HttpLane {
        if !service || self.contract != "companion-v1" {
            return HttpLane::Ordinary;
        }
        match (self.method.as_str(), self.path.as_str()) {
            ("GET", "/policy") => HttpLane::PolicyRead,
            ("POST", "/policy/classifications") => HttpLane::Classification,
            _ if self.is_original_content() => HttpLane::OriginalContent,
            _ => HttpLane::Ordinary,
        }
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        self.validate_for(Surface::Pilot)
    }

    pub(crate) fn validate_for(&self, surface: Surface) -> Result<(), &'static str> {
        let accepted_contract = match surface {
            Surface::Pilot => matches!(self.contract.as_str(), "pilot-v1" | "pilot-v2"),
            Surface::Companion => self.contract == "companion-v1",
        };
        if !accepted_contract {
            return Err("Unsupported pilot contract");
        }
        if self.body.len()
            > if surface == Surface::Pilot || self.path.starts_with("/agent-tools/") {
                4096
            } else {
                256 * 1024
            }
        {
            return Err("Pilot body exceeds limit");
        }
        let report = self.path.strip_prefix("/reports/");
        let report_read = report
            .is_some_and(|value| canonical_uuid(value.strip_suffix("/artifact").unwrap_or(value)));
        let report_retry = report
            .and_then(|value| value.strip_suffix("/retry"))
            .is_some_and(canonical_uuid);
        let allow_areas = surface == Surface::Pilot && self.contract == "pilot-v2";
        let areas = allow_areas && self.path == "/inventory-areas";
        if self.method == "GET" {
            let events = self.path == "/events"
                || (surface == Surface::Companion && self.path == "/events/poll");
            let history = allow_areas
                && self
                    .path
                    .strip_prefix("/inventory-areas/history/")
                    .is_some_and(|n| {
                        (1..=18).contains(&n.len())
                            && !n.starts_with('0')
                            && n.bytes().all(|c| c.is_ascii_digit())
                    });
            if !(self.path == "/policy"
                || events
                || (surface == Surface::Pilot && report_read)
                || areas
                || history)
                || !self.body.is_empty()
                || !self.content_type.is_empty()
                || !self.command_id.is_empty()
            {
                return Err("Invalid pilot read");
            }
            if !self.cursor.is_empty()
                && (!events
                    || !self
                        .cursor
                        .parse::<i64>()
                        .is_ok_and(|value| value >= 0 && value.to_string() == self.cursor))
            {
                return Err("Invalid pilot cursor");
            }
        } else if self.method == "POST" {
            let read = surface == Surface::Companion
                && matches!(
                    self.path.as_str(),
                    "/inventory/query"
                        | "/agent-tools/connections"
                        | "/agent-tools/read"
                        | "/inventory/assemblies"
                        | "/inventory/components"
                        | "/inventory/work-order-components"
                        | "/inventory/supply-preview"
                        | "/inventory/plan-review"
                        | "/sales-orders/search"
                        | "/sales/source"
                        | "/sales/orders"
                        | "/sales/customers"
                        | "/sales/parts"
                        | "/sales/list"
                        | "/sales/detail"
                        | "/sales/report"
                        | "/users/access"
                        | "/profile/status"
                        | "/users/systems"
                        | "/workspace/lookup"
                        | "/documents/list"
                        | "/documents/detail"
                        | "/documents/content"
                        | "/forms/list"
                        | "/forms/detail"
                        | "/lean/cards"
                        | "/lean/kanban-desk"
                        | "/lean/kanban-reorder"
                        | "/lean/procedures"
                        | "/lean/procedure"
                        | "/lean/procedure-log"
                        | "/lean/sop-media"
                        | "/lean/sop-reviewers"
                        | "/lean/sop-requests"
                        | "/lean/sop-word"
                        | "/lean/sop-insights"
                        | "/lean/sop-impact"
                        | "/lean/sop-lifecycle"
                        | "/lean/sop-approval-pdfs"
                        | "/lean/sop-protected-pdf"
                        | "/lean/sop-copy"
                        | "/lean/sop-copies"
                        | "/lean/sop-access"
                        | "/lean/sop-site-team"
                        | "/lean/sop-posts"
                        | "/lean/sop-feedback-policy"
                        | "/lean/sop-brand"
                        | "/lean/sop-capture"
                        | "/lean/sop-my-feedback"
                        | "/lean/skills"
                        | "/lean/skill-history"
                        | "/lean/task-board"
                        | "/lean/task-alerts"
                        | "/lean/task-detail"
                        | "/lean/task-options"
                        | "/lean/skills-roster"
                        | "/lean/skills-sessions"
                        | "/lean/skills-matrices"
                        | "/lean/skills-courses"
                        | "/lean/skills-plan"
                        | "/lean/skills-queue"
                        | "/lean/skills-mine"
                        | "/lean/skills-assignment"
                        | "/lean/skills-passes"
                        | "/lean/skills-boards"
                        | "/lean/skills-witness"
                        | "/lean/skills-witness-desk"
                        | "/lean/skills-class"
                        | "/lean/skills-page"
                        | "/lean/skills-illustration"
                        | "/lean/skills-file"
                        | "/lean/skills-report"
                        | "/lean/skills-library"
                        | "/lean/skills-register"
                        | "/lean/skills-slips"
                        | "/schedule/sources"
                        | "/schedule/preview"
                        | "/schedule/list"
                        | "/schedule/open"
                        | "/users/list"
                        | "/users/requests"
                        | "/auth/sign-in"
                        | "/auth/activate"
                        | "/auth/request-code"
                        | "/auth/use-code"
                        | "/auth/company-policy"
                        | "/auth/company-start"
                        | "/auth/company-finish"
                        | "/auth/change-password"
                        | "/auth/sign-out"
                        | "/users/search-accounts"
                        | "/suggestions/list"
                        | "/suggestions/mine"
                        | "/operations/recovery"
                        | "/operations/readiness"
                        | "/operations/trace"
                        | "/operations/binder-history"
                        | "/dispatch/sources"
                        | "/dispatch/preview"
                        | "/dispatch/queue"
                        | "/dispatch/job"
                        | "/dispatch/receipt"
                        | "/engineering/bom/open"
                        | "/engineering/bom/workspace"
                        | "/engineering/bom/analysis"
                        | "/quotes/list"
                        | "/quotes/detail"
                        | "/purchase-orders/list"
                        | "/purchase-orders/detail"
                        | "/purchase-orders/report"
                        | "/purchase-orders/promise-score"
                        | "/picking/jobs"
                        | "/picking/sheet"
                        | "/lead-times/query"
                        | "/lead-times/history"
                        | "/inventory/detail"
                        | "/inventory/filters"
                        | "/inventory/where-used"
                        | "/inventory/count-reviews"
                        | "/inventory/lot-trace"
                        | "/inventory/policy-preview"
                        | "/library/status"
                        | "/library/query"
                        | "/library/content"
                        | "/reports/status"
                        | "/reports/job-status"
                        | "/reports/pdf-content"
                        | "/work-orders/job-status"
                        | "/work-orders/pdf-content"
                        | "/books/job-status"
                        | "/books/pdf-content"
                );
            let write = match surface {
                Surface::Pilot => {
                    matches!(self.path.as_str(), "/policy" | "/reports") || report_retry || areas
                }
                Surface::Companion => matches!(
                    self.path.as_str(),
                    "/policy/classifications"
                        | "/agent-tools/connect"
                        | "/agent-tools/revoke"
                        | "/users/save"
                        | "/users/decide-request"
                        | "/users/configure-systems"
                        | "/users/configure-catalog"
                        | "/documents/upload"
                        | "/documents/approve"
                        | "/documents/withdraw"
                        | "/documents/pin"
                        | "/forms/approve"
                        | "/forms/withdraw"
                        | "/forms/issue"
                        | "/forms/respond"
                        | "/lean/save-cards"
                        | "/lean/kanban-bulk"
                        | "/lean/kanban-review"
                        | "/lean/kanban-settings"
                        | "/lean/kanban-reorder-send"
                        | "/lean/confirm-labels"
                        | "/lean/refill"
                        | "/lean/save-procedure"
                        | "/lean/sop-organize"
                        | "/lean/review-procedure"
                        | "/lean/record-procedure"
                        | "/lean/resolve-record"
                        | "/lean/sop-upload"
                        | "/lean/sop-start"
                        | "/lean/sop-request"
                        | "/lean/sop-decide"
                        | "/lean/sop-assign"
                        | "/lean/sop-set-access"
                        | "/lean/sop-set-site-team"
                        | "/lean/sop-set-archived"
                        | "/lean/sop-post"
                        | "/lean/sop-set-feedback"
                        | "/lean/sop-set-brand"
                        | "/lean/sop-pair"
                        | "/lean/sop-issue"
                        | "/lean/sop-placement"
                        | "/lean/save-target"
                        | "/lean/assess"
                        | "/lean/task-assign"
                        | "/lean/task-set-alerts"
                        | "/lean/task-change"
                        | "/lean/task-start"
                        | "/lean/task-submit"
                        | "/lean/skills-people"
                        | "/lean/skills-course"
                        | "/lean/skills-assign"
                        | "/lean/skills-group"
                        | "/lean/skills-matrix"
                        | "/lean/skills-pass"
                        | "/lean/skills-board"
                        | "/lean/skills-item"
                        | "/lean/skills-definition"
                        | "/lean/skills-record"
                        | "/lean/skills-session"
                        | "/lean/skills-signoff"
                        | "/lean/skills-pair"
                        | "/lean/skills-answer"
                        | "/lean/skills-upload"
                        | "/lean/skills-observation"
                        | "/lean/skills-submit"
                        | "/lean/skills-check"
                        | "/lean/skills-goal"
                        | "/schedule/command"
                        | "/users/create-managed"
                        | "/users/reset-password"
                        | "/suggestions/submit"
                        | "/inventory/plan-action"
                        | "/inventory/recount"
                        | "/suggestions/review"
                        | "/users/navigation"
                        | "/profile/change"
                        | "/profile/require-mfa"
                        | "/users/language"
                        | "/operations/binder-check"
                        | "/dispatch/release"
                        | "/dispatch/action"
                        | "/engineering/bom/save"
                        | "/engineering/bom/command"
                        | "/quotes/create"
                        | "/quotes/create-batch"
                        | "/quotes/reply"
                        | "/quotes/reply-batch"
                        | "/purchase-orders/save"
                        | "/purchase-orders/command"
                        | "/sales/change"
                        | "/sales/save-customer"
                        | "/picking/command"
                        | "/lead-times/review"
                        | "/policy/part-lead"
                        | "/policy/type-default"
                        | "/policy/part-types/create"
                        | "/policy/part-types/update"
                        | "/policy/part-types/delete"
                        | "/reports/prepare"
                        | "/reports/table"
                        | "/reports/generate"
                        | "/work-orders/prepare"
                        | "/work-orders/bom"
                        | "/work-orders/generate"
                        | "/books/prepare"
                        | "/books/generate"
                        | "/books/print-claim"
                ),
            };
            if !(read || write)
                || self.body.is_empty()
                || self.content_type != "application/json"
                || (write && !canonical_uuid(&self.command_id))
                || (read && !self.command_id.is_empty())
                || !self.cursor.is_empty()
            {
                return Err("Invalid pilot command");
            }
        } else {
            return Err("Invalid pilot method");
        }
        Ok(())
    }

    pub fn is_stream(&self) -> bool {
        self.path == "/events"
    }

    pub fn is_report_content(&self) -> bool {
        self.is_original_content() && self.path == "/reports/pdf-content"
    }

    pub fn is_original_content(&self) -> bool {
        self.contract == "companion-v1"
            && self.method == "POST"
            && matches!(
                self.path.as_str(),
                "/reports/pdf-content" | "/work-orders/pdf-content" | "/books/pdf-content"
            )
    }

    pub fn artifact_id(&self) -> Option<Uuid> {
        self.path
            .strip_prefix("/reports/")?
            .strip_suffix("/artifact")?
            .parse()
            .ok()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body_base64: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request() -> Request {
        serde_json::from_value(
            json!({"method":"GET", "path":"/policy", "contract":"pilot-v2",
            "commandId":"", "cursor":"", "contentType":"", "body":""}),
        )
        .unwrap()
    }

    #[test]
    fn request_rejects_origin_actor_and_unbounded_counter_selection() {
        let original = request();
        assert!(original.validate().is_ok());
        for path in [
            "https://elsewhere.invalid/policy",
            "/policy?actor=admin",
            "/reports/../policy",
            "/events/",
        ] {
            assert!(Request {
                path: path.into(),
                ..original.clone()
            }
            .validate()
            .is_err());
        }
        for cursor in ["-1", "01", "9223372036854775808", "1\r\nInjected: yes"] {
            assert!(Request {
                path: "/events".into(),
                cursor: cursor.into(),
                ..original.clone()
            }
            .validate()
            .is_err());
        }
        let mut extra = json!({"method":"GET", "path":"/policy", "contract":"pilot-v2",
            "commandId":"", "cursor":"", "contentType":"", "body":""});
        extra["actor"] = json!("Administrator");
        assert!(serde_json::from_value::<Request>(extra).is_err());
    }

    #[test]
    fn inventory_area_requests_are_exclusive_to_pilot_v2() {
        let view = Request {
            path: "/inventory-areas".into(),
            ..request()
        };
        let command = Request {
            method: "POST".into(),
            body: "{}".into(),
            content_type: "application/json".into(),
            command_id: Uuid::new_v4().to_string(),
            ..view.clone()
        };
        let page = Request {
            path: "/inventory-areas/history/3".into(),
            ..view.clone()
        };
        for area in [view.clone(), command.clone(), page.clone()] {
            assert!(area.validate().is_ok());
            assert!(Request {
                contract: "pilot-v1".into(),
                ..area.clone()
            }
            .validate()
            .is_err());
            assert!(Request {
                contract: "companion-v1".into(),
                ..area
            }
            .validate_for(Surface::Companion)
            .is_err());
        }
        for suffix in ["0", "01", "-1", "3?sid=1", "3/4", "1000000000000000000"] {
            assert!(Request {
                path: format!("/inventory-areas/history/{suffix}"),
                ..view.clone()
            }
            .validate()
            .is_err());
        }
        assert!(Request {
            path: page.path,
            ..command.clone()
        }
        .validate()
        .is_err());
        assert!(Request {
            command_id: String::new(),
            ..command
        }
        .validate()
        .is_err());
    }

    #[test]
    fn event_poll_is_an_ordinary_companion_read_with_a_bounded_cursor() {
        let poll = Request {
            path: "/events/poll".into(),
            contract: "companion-v1".into(),
            cursor: "2".into(),
            ..request()
        };
        assert!(poll.validate_for(Surface::Companion).is_ok());
        assert!(!poll.is_stream());
        assert!(Request {
            contract: "pilot-v2".into(),
            ..poll.clone()
        }
        .validate()
        .is_err());
        assert!(Request {
            cursor: "01".into(),
            ..poll
        }
        .validate_for(Surface::Companion)
        .is_err());
    }

    #[test]
    fn writes_require_a_canonical_command_and_exact_content_type() {
        let original = Request {
            method: "POST".into(),
            command_id: Uuid::new_v4().to_string(),
            content_type: "application/json".into(),
            body: "{}".into(),
            ..request()
        };
        assert!(original.validate().is_ok());
        assert!(Request {
            command_id: String::new(),
            ..original.clone()
        }
        .validate()
        .is_err());
        assert!(Request {
            content_type: "text/plain".into(),
            ..original.clone()
        }
        .validate()
        .is_err());
        assert!(Request {
            body: "x".repeat(4097),
            ..original
        }
        .validate()
        .is_err());
    }

    #[test]
    fn enrollment_uses_public_iis_and_rejects_private_service_ports() {
        for (port, accepted) in [(18448, true), (18447, false), (18446, false)] {
            let value = json!({"version":1, "instanceId":Uuid::new_v4(), "host":"192.168.1.8", "port":port,
                "certificateSha256":"AB".repeat(32)});
            assert_eq!(
                Enrollment::parse(&serde_json::to_vec(&value).unwrap()).is_ok(),
                accepted,
                "Unexpected enrollment admission for port {port}"
            );
        }
    }

    #[test]
    fn enrollment_is_a_bounded_distinct_pilot_and_never_contains_credentials() {
        let valid = json!({"version":1, "instanceId":Uuid::new_v4(), "host":"192.168.1.8", "port":18448,
            "certificateSha256":"AB".repeat(32)});
        assert!(Enrollment::parse(&serde_json::to_vec(&valid).unwrap()).is_ok());
        for (key, value) in [
            ("host", json!("127.0.0.1")),
            ("port", json!(443)),
            ("password", json!("never accepted")),
        ] {
            let mut invalid = valid.clone();
            invalid[key] = value;
            assert!(Enrollment::parse(&serde_json::to_vec(&invalid).unwrap()).is_err());
        }
    }

    #[test]
    fn service_enrollment_cannot_adopt_a_pilot_record_or_identity_fields() {
        let service = json!({"version":2,"contract":"companion-v1", "instanceId":Uuid::new_v4(),
            "host":"192.168.1.8","port":18450,"certificateSha256":"AB".repeat(32)});
        let bytes = serde_json::to_vec(&service).unwrap();
        assert!(Enrollment::parse_service(&bytes).is_ok());
        assert!(Enrollment::parse(&bytes).is_err());
        for (key, value) in [
            ("version", json!(1)),
            ("contract", json!("pilot-v2")),
            ("port", json!(0)),
            ("host", json!("127.0.0.1")),
            ("password", json!("rejected")),
            ("actor", json!("Administrator")),
            ("surface", json!("Companion")),
        ] {
            let mut invalid = service.clone();
            invalid[key] = value;
            assert!(
                Enrollment::parse_service(&serde_json::to_vec(&invalid).unwrap()).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn service_routes_have_distinct_read_and_command_bindings() {
        let query = Request {
            method: "POST".into(),
            path: "/inventory/query".into(),
            contract: "companion-v1".into(),
            body: "{}".into(),
            content_type: "application/json".into(),
            ..request()
        };
        assert!(query.validate_for(Surface::Companion).is_ok());
        assert!(query.validate().is_err());
        for path in [
            "/inventory/query",
            "/agent-tools/connections",
            "/agent-tools/read",
            "/inventory/assemblies",
            "/inventory/components",
            "/inventory/work-order-components",
            "/inventory/supply-preview",
            "/inventory/plan-review",
            "/sales-orders/search",
            "/sales/source",
            "/sales/orders",
            "/sales/customers",
            "/sales/parts",
            "/sales/list",
            "/sales/detail",
            "/sales/report",
            "/users/access",
            "/profile/status",
            "/users/systems",
            "/workspace/lookup",
            "/documents/list",
            "/documents/detail",
            "/documents/content",
            "/forms/list",
            "/forms/detail",
            "/lean/cards",
            "/lean/kanban-desk",
            "/lean/kanban-reorder",
            "/lean/procedures",
            "/lean/procedure",
            "/lean/procedure-log",
            "/lean/sop-media",
            "/lean/sop-reviewers",
            "/lean/sop-requests",
            "/lean/sop-word",
            "/lean/sop-insights",
            "/lean/sop-impact",
            "/lean/sop-lifecycle",
            "/lean/sop-approval-pdfs",
            "/lean/sop-protected-pdf",
            "/lean/sop-copy",
            "/lean/sop-copies",
            "/lean/sop-access",
            "/lean/sop-site-team",
            "/lean/sop-posts",
            "/lean/sop-feedback-policy",
            "/lean/sop-brand",
            "/lean/sop-capture",
            "/lean/sop-my-feedback",
            "/lean/skills",
            "/lean/skill-history",
            "/lean/task-board",
            "/lean/task-alerts",
            "/lean/task-detail",
            "/lean/task-options",
            "/lean/skills-roster",
            "/lean/skills-sessions",
            "/lean/skills-matrices",
            "/lean/skills-courses",
            "/lean/skills-plan",
            "/lean/skills-queue",
            "/lean/skills-mine",
            "/lean/skills-assignment",
            "/lean/skills-passes",
            "/lean/skills-boards",
            "/lean/skills-witness",
            "/lean/skills-witness-desk",
            "/lean/skills-class",
            "/lean/skills-page",
            "/lean/skills-illustration",
            "/lean/skills-file",
            "/lean/skills-report",
            "/lean/skills-library",
            "/lean/skills-register",
            "/lean/skills-slips",
            "/schedule/sources",
            "/schedule/preview",
            "/schedule/list",
            "/schedule/open",
            "/users/list",
            "/users/requests",
            "/users/search-accounts",
            "/suggestions/list",
            "/suggestions/mine",
            "/operations/recovery",
            "/operations/readiness",
            "/operations/trace",
            "/operations/binder-history",
            "/dispatch/sources",
            "/dispatch/preview",
            "/dispatch/queue",
            "/dispatch/job",
            "/dispatch/receipt",
            "/engineering/bom/open",
            "/engineering/bom/workspace",
            "/engineering/bom/analysis",
            "/quotes/list",
            "/quotes/detail",
            "/purchase-orders/list",
            "/purchase-orders/detail",
            "/purchase-orders/report",
            "/purchase-orders/promise-score",
            "/picking/jobs",
            "/picking/sheet",
            "/lead-times/query",
            "/lead-times/history",
            "/inventory/detail",
            "/inventory/filters",
            "/inventory/where-used",
            "/inventory/count-reviews",
            "/inventory/lot-trace",
            "/inventory/policy-preview",
            "/library/status",
            "/library/query",
            "/library/content",
            "/reports/status",
            "/reports/job-status",
            "/reports/pdf-content",
            "/work-orders/job-status",
            "/work-orders/pdf-content",
            "/books/job-status",
            "/books/pdf-content",
        ] {
            let read = Request {
                path: path.into(),
                ..query.clone()
            };
            assert!(read.validate_for(Surface::Companion).is_ok());
            assert_eq!(read.is_report_content(), path == "/reports/pdf-content");
            assert_eq!(read.is_original_content(), path.ends_with("/pdf-content"));
            assert!(Request {
                command_id: Uuid::new_v4().to_string(),
                ..read
            }
            .validate_for(Surface::Companion)
            .is_err());
        }
        for path in [
            "/policy/classifications",
            "/agent-tools/connect",
            "/agent-tools/revoke",
            "/users/save",
            "/users/decide-request",
            "/users/configure-systems",
            "/users/configure-catalog",
            "/documents/upload",
            "/documents/approve",
            "/documents/withdraw",
            "/documents/pin",
            "/forms/approve",
            "/forms/withdraw",
            "/forms/issue",
            "/forms/respond",
            "/lean/save-cards",
            "/lean/kanban-bulk",
            "/lean/kanban-review",
            "/lean/kanban-settings",
            "/lean/kanban-reorder-send",
            "/lean/confirm-labels",
            "/lean/refill",
            "/lean/save-procedure",
            "/lean/sop-organize",
            "/lean/review-procedure",
            "/lean/record-procedure",
            "/lean/resolve-record",
            "/lean/sop-upload",
            "/lean/sop-start",
            "/lean/sop-request",
            "/lean/sop-decide",
            "/lean/sop-assign",
            "/lean/sop-set-access",
            "/lean/sop-set-site-team",
            "/lean/sop-set-archived",
            "/lean/sop-post",
            "/lean/sop-set-feedback",
            "/lean/sop-set-brand",
            "/lean/sop-pair",
            "/lean/sop-issue",
            "/lean/sop-placement",
            "/lean/save-target",
            "/lean/assess",
            "/lean/task-assign",
            "/lean/task-set-alerts",
            "/lean/task-change",
            "/lean/task-start",
            "/lean/task-submit",
            "/lean/skills-people",
            "/lean/skills-course",
            "/lean/skills-assign",
            "/lean/skills-group",
            "/lean/skills-matrix",
            "/lean/skills-pass",
            "/lean/skills-board",
            "/lean/skills-item",
            "/lean/skills-definition",
            "/lean/skills-record",
            "/lean/skills-session",
            "/lean/skills-signoff",
            "/lean/skills-pair",
            "/lean/skills-answer",
            "/lean/skills-upload",
            "/lean/skills-observation",
            "/lean/skills-submit",
            "/lean/skills-check",
            "/lean/skills-goal",
            "/schedule/command",
            "/suggestions/submit",
            "/inventory/plan-action",
            "/inventory/recount",
            "/suggestions/review",
            "/users/navigation",
            "/profile/change",
            "/profile/require-mfa",
            "/users/language",
            "/operations/binder-check",
            "/dispatch/release",
            "/dispatch/action",
            "/engineering/bom/save",
            "/engineering/bom/command",
            "/quotes/create",
            "/quotes/create-batch",
            "/quotes/reply",
            "/quotes/reply-batch",
            "/purchase-orders/save",
            "/purchase-orders/command",
            "/sales/change",
            "/sales/save-customer",
            "/picking/command",
            "/lead-times/review",
            "/policy/part-lead",
            "/policy/type-default",
            "/policy/part-types/create",
            "/policy/part-types/update",
            "/policy/part-types/delete",
            "/reports/prepare",
            "/reports/table",
            "/reports/generate",
            "/work-orders/bom",
            "/work-orders/prepare",
            "/work-orders/generate",
            "/books/prepare",
            "/books/generate",
            "/books/print-claim",
        ] {
            let write = Request {
                path: path.into(),
                ..query.clone()
            };
            assert!(write.validate_for(Surface::Companion).is_err());
            assert!(Request {
                command_id: Uuid::new_v4().to_string(),
                ..write
            }
            .validate_for(Surface::Companion)
            .is_ok());
        }
        for path in [
            "/policy",
            "/reports",
            "/inventory/query?role=admin",
            "/inventory/%71uery",
            "https://elsewhere.invalid/inventory/query",
        ] {
            assert!(Request {
                path: path.into(),
                ..query.clone()
            }
            .validate_for(Surface::Companion)
            .is_err());
        }
        assert!(Request {
            body: "x".repeat(256 * 1024 + 1),
            ..query
        }
        .validate_for(Surface::Companion)
        .is_err());
        let events = Request {
            path: "/events".into(),
            contract: "companion-v1".into(),
            cursor: i64::MAX.to_string(),
            ..request()
        };
        assert!(events.validate_for(Surface::Companion).is_ok());
        for cursor in ["01", "-1", "9223372036854775808", "1\r\nforged"] {
            assert!(Request {
                cursor: cursor.into(),
                ..events.clone()
            }
            .validate_for(Surface::Companion)
            .is_err());
        }
    }
}
