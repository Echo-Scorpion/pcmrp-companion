use super::*;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::PathBuf;

struct Output(PathBuf);
impl Output {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("pcmrp-observed-load-test-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Output {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn manifest() -> Manifest {
    Manifest {
        schema: "pilot-observed-load-1".into(),
        synthetic: true,
        enrollment: json!({"version":1,"instanceId":"11111111-1111-4111-8111-111111111111","host":"192.168.1.8","port":18448,"certificateSha256":"AB".repeat(32)}),
        expected_actor_sid: "S-1-5-21-1-2-3-1001".into(),
        expected_revision: "5".into(),
        expected_days: 20,
        next_days: 21,
        run_id: Uuid::new_v4(),
    }
}

fn reply(status: u16, value: Value) -> Reply {
    Reply {
        status,
        headers: BTreeMap::new(),
        body_base64: STANDARD.encode(value.to_string()),
    }
}

struct Fixture {
    requests: RefCell<Vec<Request>>,
    writes: RefCell<Vec<Request>>,
    reads: RefCell<usize>,
    initial_wrong: bool,
    context_wrong: bool,
    too_fast: bool,
    lost_response: bool,
    replay_wrong: bool,
}
impl Fixture {
    fn new() -> Self {
        Self {
            requests: RefCell::new(vec![]),
            writes: RefCell::new(vec![]),
            reads: RefCell::new(0),
            initial_wrong: false,
            context_wrong: false,
            too_fast: false,
            lost_response: false,
            replay_wrong: false,
        }
    }
}
impl Transport for Fixture {
    fn call(&self, request: Request) -> Result<Reply> {
        self.requests.borrow_mut().push(request.clone());
        let config = manifest();
        let context = if self.context_wrong {
            json!({"instance_id":Uuid::new_v4(),"actor_sid":"S-1-5-21-1-2-3-1001"})
        } else {
            config.context()
        };
        if request.path == "/policy" {
            if request.method == "POST" {
                self.writes.borrow_mut().push(request.clone());
                if self.lost_response {
                    return Err("Unknown transport outcome".into());
                }
            }
            let changed = !self.writes.borrow().is_empty();
            return Ok(reply(
                200,
                json!({"contract":"pilot-v2","context":context,"instance_label":"Isolated policy trial",
                "policy":{"classification":"PILOT_FAB","days":if changed {21} else if self.initial_wrong {19} else {20},
                "revision":if changed {"6"}else{"5"},"cursor":if changed {"4"}else{"3"}},
                "status":if request.method=="POST" {if self.replay_wrong && self.writes.borrow().len()==2 {"stale_revision"}else{"applied"}}else{"read"}}),
            ));
        }
        let id = "22222222-2222-4222-8222-222222222222";
        if request.path.ends_with("/artifact") {
            return Ok(Reply {
                status: 200,
                headers: BTreeMap::new(),
                body_base64: STANDARD.encode(b"%PDF-test"),
            });
        }
        let state = if request.method == "POST" {
            "queued"
        } else {
            let mut reads = self.reads.borrow_mut();
            *reads += 1;
            if self.too_fast || *reads >= 3 {
                "completed"
            } else {
                "running"
            }
        };
        Ok(reply(
            if request.method == "POST" { 202 } else { 200 },
            json!({"contract":"pilot-v2","context":context,
            "report":{"report_id":id,"policy_revision":"5","state":state,"state_revision":"1"}}),
        ))
    }
}

#[test]
fn admission_rejects_changed_scope_and_noncanonical_identity() {
    let valid = manifest();
    assert!(valid.validate().is_ok());
    for sid in [
        "S-1-5-21-",
        "S-1-5-21-1-2-3-01",
        "S-1-5-21-1-2-3-4294967296",
        "S-1-5-18",
    ] {
        assert!(Manifest {
            expected_actor_sid: sid.into(),
            ..manifest()
        }
        .validate()
        .is_err());
    }
    assert!(Manifest {
        synthetic: false,
        ..manifest()
    }
    .validate()
    .is_err());
    assert!(Manifest {
        expected_revision: "05".into(),
        ..manifest()
    }
    .validate()
    .is_err());
    assert!(Manifest {
        next_days: 20,
        ..manifest()
    }
    .validate()
    .is_err());
    assert!(Manifest {
        next_days: 3651,
        ..manifest()
    }
    .validate()
    .is_err());
}

#[test]
fn canonical_or_person_mismatch_stops_before_any_write() {
    for client in [
        Fixture {
            initial_wrong: true,
            ..Fixture::new()
        },
        Fixture {
            context_wrong: true,
            ..Fixture::new()
        },
    ] {
        let output = Output::new();
        assert!(run(&client, &manifest(), &output.0).is_err());
        assert!(client
            .requests
            .borrow()
            .iter()
            .all(|request| request.method == "GET"));
    }
}

#[test]
fn completed_report_is_inconclusive_and_does_not_mutate_policy() {
    let client = Fixture {
        too_fast: true,
        ..Fixture::new()
    };
    let output = Output::new();
    assert!(run(&client, &manifest(), &output.0)
        .unwrap_err()
        .contains("No active Report overlap"));
    assert!(client.writes.borrow().is_empty());
    assert!(output.0.join("prepared.json").is_file());
}

#[test]
fn unknown_write_outcome_preserves_original_intent_without_retry() {
    let client = Fixture {
        lost_response: true,
        ..Fixture::new()
    };
    let output = Output::new();
    assert!(run(&client, &manifest(), &output.0)
        .unwrap_err()
        .contains("Unknown transport"));
    assert_eq!(client.writes.borrow().len(), 1);
    let intent = read_json(&output.0.join("policy-intent.json")).unwrap();
    assert_eq!(intent["commandId"], client.writes.borrow()[0].command_id);
    assert_eq!(intent["body"]["expected_revision"], "5");
    assert_eq!(intent["body"]["expected_context"], manifest().context());
}

#[test]
fn success_keeps_capture_and_replays_only_identical_command() {
    let client = Fixture::new();
    let output = Output::new();
    let value = run(&client, &manifest(), &output.0).unwrap();
    let writes = client.writes.borrow();
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0].command_id, writes[1].command_id);
    assert_eq!(writes[0].body, writes[1].body);
    assert_eq!(value["reportStillRunningDuringReads"], true);
    assert_eq!(value["exactReplyReplay"], true);
    assert_eq!(value["capturedPolicyRevision"], "5");
    assert_eq!(value["newPolicyRevision"], "6");
    assert_eq!(fs::read(output.0.join("report.pdf")).unwrap(), b"%PDF-test");
    assert!(write_new(&output.0.join("report.pdf"), b"different").is_err());
}

#[test]
fn changed_replay_is_a_failure_without_a_replacement_command() {
    let client = Fixture {
        replay_wrong: true,
        ..Fixture::new()
    };
    let output = Output::new();
    assert!(run(&client, &manifest(), &output.0)
        .unwrap_err()
        .contains("replay differed"));
    assert_eq!(client.writes.borrow().len(), 2);
    assert!(!output.0.join("report.pdf").exists());
}
#[test]
fn latency_limit_rejects_fractional_millisecond_overrun() {
    let limit = std::time::Duration::from_secs(2);
    let over = limit + std::time::Duration::from_micros(1);
    assert!(super::reads_within_limit(limit, limit));
    assert!(!super::reads_within_limit(over, limit));
    assert!(!super::reads_within_limit(limit, over));
}
