use super::*;
use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

#[path = "activity_tests.rs"]
mod activity_tests;
#[path = "detached.rs"]
mod detached;
#[path = "kanban_tests.rs"]
mod kanban_tests;
#[path = "lifecycle_tests.rs"]
mod lifecycle_tests;
#[path = "lookup_tests.rs"]
mod lookup_tests;
#[path = "procedure_edit_tests.rs"]
mod procedure_edit_tests;
#[path = "procedure_draft_tests.rs"]
mod procedure_draft_tests;
#[path = "procedure_read_tests.rs"]
mod procedure_read_tests;
#[path = "revision_tests.rs"]
mod revision_tests;
#[path = "skills_registry_tests.rs"]
mod skills_registry_tests;
#[path = "step_tests.rs"]
mod step_tests;
#[path = "training_tests.rs"]
mod training_tests;
#[path = "training_api_tests.rs"]
mod training_api_tests;

const INSTANCE: &str = "11111111-1111-4111-8111-111111111111";
const OPERATOR: &str = "S-1-5-21-1-2-3-1001";

fn context() -> ServiceContext {
    ServiceContext {
        instance_id: INSTANCE.into(),
        actor_sid: OPERATOR.into(),
    }
}

fn envelope(mut data: Value) -> Reply {
    data["contract"] = json!("companion-v1");
    data["context"] = json!(context());
    Reply {
        status: 200,
        headers: BTreeMap::new(),
        body_base64: STANDARD.encode(data.to_string()),
    }
}

fn grants(enabled: &[&str], supervised: &[&str]) -> Reply {
    envelope(json!({"systems":{"enabled":enabled,"supervised":supervised}}))
}

fn supervisor(system: &str) -> Reply {
    grants(&[system], &[system])
}

fn receipt(outcome: &str, revision: &str, reference: &str) -> Reply {
    envelope(json!({"outcome":outcome,"revision":revision,"reference":reference}))
}

type Calls = Arc<Mutex<Vec<Request>>>;

struct Fixture {
    calls: Calls,
    replies: Mutex<VecDeque<Result<Reply, Error>>>,
}

impl Transport for Fixture {
    fn send(&self, request: Request) -> Result<Reply, Error> {
        request.validate_for(crate::Surface::Companion).unwrap();
        self.calls.lock().unwrap().push(request);
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected request")
    }
}

fn fixture(replies: Vec<Result<Reply, Error>>) -> (Integration, Calls) {
    let calls = Calls::default();
    let transport = Fixture {
        calls: calls.clone(),
        replies: Mutex::new(replies.into()),
    };
    (
        Integration {
            transport: Box::new(transport),
            context: context(),
            installation: [7; 32],
        },
        calls,
    )
}

fn profile() -> Change {
    Change::Profile(Profile {
        employee_id: "E-7".into(),
        employee: "Practice operator".into(),
        station: "Bay 3".into(),
        shift: "Day".into(),
    })
}

#[test]
fn only_the_approved_service_record_and_expected_windows_actor_can_bind() {
    let record = json!({"version":2,"instanceId":INSTANCE,"contract":"companion-v1",
        "host":"192.168.1.8","port":18449,"certificateSha256":"AB".repeat(32)})
    .to_string();
    let pin: [u8; 32] = Sha256::digest(record.as_bytes()).into();
    assert!(verify_installation(record.as_bytes(), pin, &context()).is_ok());
    for change in [
        record.replace("18449", "18450"),
        record.replace("192.168.1.8", "192.168.1.9"),
    ] {
        assert!(verify_installation(change.as_bytes(), pin, &context()).is_err());
    }
    for wrong in [
        ServiceContext {
            actor_sid: "S-1-5-21-0-0-1-1".into(),
            ..context()
        },
        ServiceContext {
            instance_id: Uuid::new_v4().to_string(),
            ..context()
        },
        ServiceContext {
            actor_sid: "".into(),
            ..context()
        },
    ] {
        assert!(verify_installation(record.as_bytes(), pin, &wrong).is_err());
    }
}

#[test]
fn profile_creation_never_links_an_account_and_never_retries_automatically() {
    let ok = || receipt("saved", "1", "1 training record(s)");
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Err(Error::Unavailable),
        Ok(supervisor("skills")),
        Ok(ok()),
        Ok(grants(&["skills"], &[])),
    ]);
    let reviewed = api.prepare(profile()).unwrap();
    assert!(calls.lock().unwrap().is_empty());
    assert_eq!(
        api.submit_reviewed(&reviewed).unwrap_err(),
        Error::Unconfirmed
    );
    assert_eq!(calls.lock().unwrap().len(), 2);
    assert_eq!(api.submit_reviewed(&reviewed).unwrap().revision, "1");
    assert_eq!(api.submit_reviewed(&reviewed).unwrap_err(), Error::Denied);
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 5);
    assert_eq!(calls[1].path, "/lean/skills-people");
    assert_eq!(calls[1].command_id, reviewed.command_id().to_string());
    assert_eq!(calls[1].command_id, calls[3].command_id);
    assert_eq!(calls[1].body, calls[3].body);
    let body: Value = serde_json::from_str(&calls[1].body).unwrap();
    assert_eq!(
        body,
        json!({"expected_context":context(),"people":[{
            "employee_id":"E-7","employee":"Practice operator","station":"Bay 3","shift":"Day","expected_version":"0"
        }]})
    );
}

#[test]
fn caller_changes_and_incomplete_grants_cannot_trigger_a_write() {
    let mut changed = envelope(json!({"systems":{"enabled":["skills"],"supervised":["skills"]}}));
    let mut message: Value =
        serde_json::from_slice(&STANDARD.decode(&changed.body_base64).unwrap()).unwrap();
    message["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-1002");
    changed.body_base64 = STANDARD.encode(message.to_string());
    for reply in [
        changed,
        grants(&[], &["skills"]),
        grants(&["skills"], &[]),
        envelope(json!({})),
    ] {
        let (api, calls) = fixture(vec![Ok(reply)]);
        let reviewed = api.prepare(profile()).unwrap();
        assert!(api.submit_reviewed(&reviewed).is_err());
        assert_eq!(calls.lock().unwrap().len(), 1);
    }
    let (api, _) = fixture(vec![]);
    let reviewed = api.prepare(profile()).unwrap();
    let (mut other, calls) = fixture(vec![]);
    other.installation = [1; 32];
    assert!(other.submit_reviewed(&reviewed).is_err());
    other.installation = [7; 32];
    other.context.actor_sid = "S-1-5-21-1-2-3-1002".into();
    assert!(other.submit_reviewed(&reviewed).is_err());
    assert!(calls.lock().unwrap().is_empty());
}

#[test]
fn strict_input_cannot_supply_commands_routes_approvals_or_account_links() {
    let mut value = serde_json::to_value(profile()).unwrap();
    for key in [
        "account_sid",
        "archived",
        "expected_version",
        "expected_context",
        "role",
        "permissions",
        "command_id",
        "path",
    ] {
        let mut injected = value.clone();
        injected["fields"][key] = json!("x");
        assert!(serde_json::from_value::<Change>(injected).is_err());
    }
    value["action"] = json!("approve");
    assert!(serde_json::from_value::<Change>(value).is_err());
}

#[test]
fn settings_examples_prepare_without_a_single_service_request() {
    let samples: BTreeMap<String, Change> = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/examples.json"
    ))
    .unwrap();
    let (api, calls) = fixture(vec![]);
    assert_eq!(samples.len(), 4);
    for (name, sample) in samples {
        let reviewed = api.prepare(sample).unwrap();
        assert_eq!(
            serde_json::to_value(reviewed.change()).unwrap()["action"],
            name
        );
    }
    assert!(calls.lock().unwrap().is_empty());
}

#[test]
fn denied_or_stale_commands_are_not_automatically_retried() {
    for (status, expected) in [
        (403, Error::Denied),
        (409, Error::Conflict),
        (503, Error::Unconfirmed),
    ] {
        let mut failed = envelope(json!({"error":"ignored"}));
        failed.status = status;
        let (api, calls) = fixture(vec![Ok(supervisor("skills")), Ok(failed)]);
        let command = api.prepare(profile()).unwrap();
        assert_eq!(api.submit_reviewed(&command).unwrap_err(), expected);
        assert_eq!(calls.lock().unwrap().len(), 2);
    }
}

fn proposal(action: &str, fields: Value) -> Change {
    serde_json::from_value(json!({"action":action,"fields":fields})).unwrap()
}

fn draft() -> Change {
    proposal(
        "procedure",
        json!({"procedure_id":"P-7","title":"Fixture","station":"Bench",
        "language":"en","revision_note":"First trial","steps":[{"title":"Check",
        "instruction":"Read the gauge.","expected":"The marks line up."}],"tags":["Quality"]}),
    )
}

fn observation() -> Change {
    proposal(
        "observation",
        json!({"employee_id":"E-7","skill_id":"CAL","expected_version":"9",
        "level":2,"assessed_on":"2026-01-20","trainer":"Practice trainer",
        "evidence":"Observed two independent checks.","procedure":{"procedure_id":"P-7","revision":"4"}}),
    )
}

fn card() -> Change {
    proposal(
        "kanban",
        json!({"card_id":"BIN-7","part_number":"P-1","source_kind":"move",
        "source":"Stores","area":"Assembly","bin":"Shelf A","stock_unit":"EA","trigger":"2",
        "refill":"8","note":"Try the new shelf","expected_policy":"3"}),
    )
}

fn policy(revision: &str, required: bool) -> Reply {
    envelope(
        json!({"access":{"revision":revision,"policy":{"approval_required":required}},
        "items":[],"next_offset":null}),
    )
}

#[test]
fn a_proposal_can_create_only_a_first_draft_and_checks_the_returned_receipt() {
    for (reply, ok) in [
        (receipt("draft", "1", "P-7"), true),
        (receipt("approved", "1", "P-7"), false),
        (receipt("draft", "2", "P-7"), false),
        (receipt("draft", "1", "P-8"), false),
    ] {
        let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(reply)]);
        let prepared = api.prepare(draft()).unwrap();
        let result = api.submit_reviewed(&prepared);
        if ok {
            assert_eq!(result.unwrap().outcome, "draft");
        } else {
            assert_eq!(result.unwrap_err(), Error::Unconfirmed);
        }
        let calls = calls.lock().unwrap();
        assert_eq!(calls[1].path, "/lean/save-procedure");
        let body: Value = serde_json::from_str(&calls[1].body).unwrap();
        assert_eq!(body["expected_revision"], "0");
        assert_eq!(body["expected_status"], Value::Null);
        assert_eq!(body["content"]["requires_reverification"], true);
        assert_eq!(body["content"]["tags"], json!(["Quality"]));
    }
}

#[test]
fn assessment_needs_live_skill_supervision_and_linked_procedure_access() {
    for missing in [
        supervisor("skills"),
        grants(&["procedures", "skills"], &["procedures"]),
    ] {
        let (api, calls) = fixture(vec![Ok(missing)]);
        let command = api.prepare(observation()).unwrap();
        assert_eq!(api.submit_reviewed(&command).unwrap_err(), Error::Denied);
        assert_eq!(calls.lock().unwrap().len(), 1);
    }
    let (api, calls) = fixture(vec![
        Ok(grants(&["skills", "procedures"], &["skills"])),
        Ok(receipt("assessed", "10", "E-7/CAL")),
    ]);
    let command = api.prepare(observation()).unwrap();
    assert!(api.submit_reviewed(&command).is_ok());
    let calls = calls.lock().unwrap();
    assert_eq!(calls[1].path, "/lean/assess");
    let body: Value = serde_json::from_str(&calls[1].body).unwrap();
    assert_eq!(body["expected_version"], "9");
    assert_eq!(body["assessment"]["kind"], "observed");
    assert_eq!(body["assessment"]["procedure_revision"], "4");
    assert!(body["assessment"].get("signatures").is_none());
}

#[test]
fn no_card_write_without_a_matching_mandatory_review_policy() {
    for rights in [
        policy("3", false),
        policy("4", true),
        envelope(json!({"items":[],"access":null})),
    ] {
        let (api, calls) = fixture(vec![Ok(supervisor("kanban")), Ok(rights)]);
        let command = api.prepare(card()).unwrap();
        assert!(api.submit_reviewed(&command).is_err());
        assert_eq!(calls.lock().unwrap().len(), 2);
    }
    let (api, calls) = fixture(vec![
        Ok(supervisor("kanban")),
        Ok(policy("3", true)),
        Ok(receipt("kanban_submitted", "8", "BIN-7")),
    ]);
    let prepared = api.prepare(card()).unwrap();
    assert_eq!(api.submit_reviewed(&prepared).unwrap().revision, "8");
    let calls = calls.lock().unwrap();
    assert_eq!(calls[1].path, "/lean/cards");
    assert_eq!(calls[2].path, "/lean/save-cards");
    let body: Value = serde_json::from_str(&calls[2].body).unwrap();
    assert_eq!(body["expected_policy"], "3");
    assert_eq!(body["rows"][0]["expected_version"], "0");
    assert_eq!(body["rows"][0]["card"]["source_kind"], "move");
}

#[test]
fn invalid_fields_stop_before_any_access_request() {
    let (api, calls) = fixture(vec![]);
    for (change, field, value) in [
        (draft(), "steps", json!([])),
        (observation(), "expected_version", json!("01")),
        (observation(), "level", json!(5)),
        (observation(), "assessed_on", json!("2026-02-30")),
        (profile(), "employee_id", json!("E/1")),
        (card(), "refill", json!("0.0")),
        (card(), "trigger", json!("1e3")),
    ] {
        let mut raw = serde_json::to_value(change).unwrap();
        raw["fields"][field] = value;
        assert!(api.prepare(serde_json::from_value(raw).unwrap()).is_err());
    }
    assert!(calls.lock().unwrap().is_empty());
}

#[test]
fn read_only_calls_cannot_expand_access_or_export_obsolete_instructions() {
    let read = || grants(&["procedures"], &[]);
    let source = ProcedureRef {
        procedure_id: "P-7".into(),
        revision: "4".into(),
    };
    let selected = json!({"procedure_id":"P-7","title":"Check","revision":"4","station":"Bench","status":"approved"});
    let detail = json!({"selected":selected,"current":selected,"content":{
        "procedure_id":"P-7","title":"Check","station":"Bench","language":"en",
        "steps":[{"title":"Measure","instruction":"Read gauge","expected":"Aligned","photo":{"alt":"Hidden"},
                  "warning":"Keep clear","critical":true}]},
        "held":false});
    let (reader, requests) = fixture(vec![Ok(read())]);
    assert!(matches!(reader.procedure_text(&source), Err(Error::Denied)));
    assert_eq!(requests.lock().unwrap().len(), 1);
    let (api, calls) = fixture(vec![
        Ok(read()),
        Ok(envelope(json!({"items":[selected],"next_offset":1}))),
        Ok(supervisor("procedures")),
        Ok(envelope(detail.clone())),
        Ok(read()),
    ]);
    assert_eq!(api.procedures("Check", 0).unwrap().next_offset, Some(1));
    let text = api.procedure_text(&source).unwrap();
    assert_eq!(text.steps[0].title, "Measure");
    assert_eq!(text.steps[0].warning.as_deref(), Some("Keep clear"));
    assert!(text.steps[0].critical);
    assert!(api.skills("", 0).is_err());
    let calls = calls.lock().unwrap();
    assert!(calls.iter().all(|c| c.command_id.is_empty()));
    assert_eq!(calls[1].path, "/lean/procedures");
    assert_eq!(calls[3].path, "/lean/procedure");
    assert_eq!(
        serde_json::from_str::<Value>(&calls[3].body).unwrap()["check_library_holds"],
        true
    );
    for (field, invalid) in [
        ("reader_print", json!(false)),
        ("current", Value::Null),
        ("held", json!(true)),
        ("links_changed", json!([{}])),
        ("source_review_required", json!(true)),
        ("manual", json!({"manual":true})),
        ("source_status", json!([{"step":1,"state":"withdrawn"}])),
    ] {
        let mut modified = detail.clone();
        modified[field] = invalid;
        let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(modified))]);
        assert!(api.procedure_text(&source).is_err());
        assert_eq!(calls.lock().unwrap().len(), 2);
    }
    let mut controlled = detail;
    controlled["content"]["steps"][0]["document_source"] = json!({"page":1});
    let (api, _) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(controlled))]);
    assert!(matches!(api.procedure_text(&source), Err(Error::Conflict)));
}

#[test]
fn cards_roster_and_coverage_return_only_named_summaries_and_stop_on_invalid_cursors() {
    let (api, calls) = fixture(vec![
        Ok(grants(&["kanban"], &[])),
        Ok(envelope(json!({"items":[],"next_offset":null}))),
        Ok(supervisor("skills")),
        Ok(envelope(json!({"people":[{"employee_id":"E-7",
            "employee":"Practice","station":"Bay","shift":"Day","version":"1","archived":false}],
            "accounts":[]}))),
        Ok(supervisor("skills")),
        Ok(envelope(json!({"items":[],"next_offset":10}))),
        Ok(supervisor("skills")),
        Ok(envelope(json!({"items":[],"next_offset":10}))),
    ]);
    assert!(api.cards("", 0).unwrap().page.items.is_empty());
    assert_eq!(api.profiles().unwrap()[0].employee_id, "E-7");
    assert_eq!(api.skills("Bench", 0).unwrap().next_offset, Some(10));
    assert!(api.skills("Bench", 10).is_err());
    let calls = calls.lock().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&calls[1].body).unwrap()["summary_only"],
        true
    );
    assert!(calls.iter().all(|c| c.command_id.is_empty()));
}
