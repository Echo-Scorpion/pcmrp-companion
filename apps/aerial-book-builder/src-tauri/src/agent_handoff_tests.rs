//! A first-instance, local Windows pipe with a synthetic peer. No service, sign-in or account.
use super::*;
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

#[path = "agent_handoff_process.rs"]
mod process;

const FRAMES: &str = include_str!("../../../../python/pilot_tests/agent_native_cases.json");

fn examples() -> Vec<Value> {
    let cases: Vec<Value> = serde_json::from_str(FRAMES).unwrap();
    assert_eq!(cases.len(), 8);
    cases
}

#[test]
fn answer_fields_and_tool_pairings_are_closed_for_every_approved_frame() {
    // Use the shared synthetic frames directly. No pipe, token, client or service is needed.
    let cases = examples();
    for (index, case) in cases.iter().enumerate() {
        let query: Query = serde_json::from_value(case["query"].clone()).unwrap();
        assert!(query.valid_shape());
        for (other, candidate) in cases.iter().enumerate() {
            assert_eq!(query.permits_answer(&candidate["answer"]), index == other);
        }
        let answer = &case["answer"];
        let mut paths = vec![String::new(), "/source".into(), "/records".into()];
        for (field, value) in answer["records"].as_object().unwrap() {
            if let Some(rows) = value.as_array() {
                for row in 0..rows.len() {
                    paths.push(format!("/records/{field}/{row}"));
                }
                for count in [10, 11] {
                    let mut edited = answer.clone();
                    edited["records"][field.as_str()] = Value::Array(vec![rows[0].clone(); count]);
                    // The native gate limits row count. The connector checks row contents separately.
                    assert_eq!(query.permits_answer(&edited), count == 10);
                }
            }
        }
        for path in paths {
            let fields = answer.pointer(&path).unwrap().as_object().unwrap();
            let mut extra = answer.clone();
            extra.pointer_mut(&path).unwrap()["unreviewed"] = json!("fixture");
            assert!(!query.permits_answer(&extra), "{index} {path}");
            for name in fields.keys() {
                let mut edited = answer.clone();
                let map = edited.pointer_mut(&path).unwrap().as_object_mut().unwrap();
                map.remove(name);
                assert!(!query.permits_answer(&edited), "{index} {path}/{name}");
                // A replacement of equal width cannot pass the field check either.
                edited.pointer_mut(&path).unwrap()["unreviewed"] = json!("fixture");
                assert!(!query.permits_answer(&edited), "{index} {path}/{name}");
            }
        }
    }
}

fn open_request(id: Uuid, locator: &str, tools: &Value) -> Value {
    json!({"action":"open","connection_id":id,"locator":locator,"scopes":tools})
}

fn next(id: Uuid) -> Value {
    json!({"action":"next","connection_id":id})
}

fn reply(id: Uuid, request: &Value, answer: &Value, error: Option<&str>) -> Value {
    json!({"action":"reply","connection_id":id,
           "reply":{"request_id":request,"answer":answer,"error":error}})
}

async fn read(pipe: &mut NamedPipeServer) -> Value {
    timeout(Duration::from_secs(3), async {
        let len = pipe.read_u32_le().await.unwrap() as usize;
        assert!((1..=MAX_REPLY).contains(&len));
        let mut data = vec![0; len];
        pipe.read_exact(&mut data).await.unwrap();
        serde_json::from_slice(&data).unwrap()
    })
    .await
    .expect("native frame")
}

async fn connect(handoff: &AgentHandoff, scopes: Value) -> (Uuid, NamedPipeServer) {
    let id = Uuid::new_v4();
    let locator = format!("{}-{}", std::process::id(), &id.simple().to_string()[..12]);
    let mut pipe = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(format!(r"\\.\pipe\UTEM.Companion.Agent.1.{locator}"))
        .unwrap();
    let open = handoff.call(open_request(id, &locator, &scopes));
    let (result, peer) = tokio::join!(open, timeout(Duration::from_secs(3), pipe.connect()));
    result.unwrap();
    peer.unwrap().unwrap();
    assert_eq!(read(&mut pipe).await, json!({"scopes":scopes}));
    (id, pipe)
}

async fn request(pipe: &mut NamedPipeServer, query: &Value) -> Value {
    let call = json!({"request_id":Uuid::new_v4(),"query":query});
    let bytes = serde_json::to_vec(&call).unwrap();
    assert!(bytes.len() <= MAX_CALL);
    pipe.write_u32_le(bytes.len() as u32).await.unwrap();
    pipe.write_all(&bytes).await.unwrap();
    call
}

#[tokio::test(flavor = "current_thread")]
async fn all_eight_strict_reads_round_trip_and_revoke_independently() {
    let handoff = AgentHandoff::default();
    assert_eq!(
        handoff.call(json!({"action":"available"})).await,
        Ok(json!(true))
    );
    for case in examples() {
        let query = &case["query"];
        let (id, mut pipe) = connect(&handoff, json!([query["tool"]])).await;
        let call = request(&mut pipe, query).await;
        assert_eq!(handoff.call(next(id)).await.unwrap(), call);
        let result = reply(id, &call["request_id"], &case["answer"], None);
        handoff.call(result.clone()).await.unwrap();
        assert_eq!(read(&mut pipe).await, result["reply"]);
        let pending = request(&mut pipe, query).await;
        assert_eq!(handoff.call(next(id)).await.unwrap(), pending);
        handoff
            .call(json!({"action":"close","connection_id":id}))
            .await
            .unwrap();
        assert!(handoff
            .call(reply(id, &pending["request_id"], &case["answer"], None))
            .await
            .is_err());
        assert!(handoff.call(next(id)).await.is_err());
    }
}

#[tokio::test(flavor = "current_thread")]
async fn denied_and_unavailable_close_while_narrow_business_errors_allow_another_read() {
    let handoff = AgentHandoff::default();
    let case = &examples()[7];
    for reason in ["not_found", "limited", "changed", "denied", "unavailable"] {
        let (id, mut pipe) = connect(&handoff, json!(["kanban_card"])).await;
        let call = request(&mut pipe, &case["query"]).await;
        assert_eq!(handoff.call(next(id)).await.unwrap(), call);
        let message = reply(id, &call["request_id"], &Value::Null, Some(reason));
        handoff.call(message.clone()).await.unwrap();
        assert_eq!(read(&mut pipe).await, message["reply"]);
        if matches!(reason, "denied" | "unavailable") {
            assert!(handoff.current(id).is_err());
        } else {
            let call = request(&mut pipe, &case["query"]).await;
            assert_eq!(handoff.call(next(id)).await.unwrap(), call);
        }
    }
}

#[tokio::test(flavor = "current_thread")]
async fn different_records_pages_or_private_fields_never_reach_the_pipe() {
    let handoff = AgentHandoff::default();
    let cases = examples();
    for (index, pointer, value) in [
        (1, "/records/part_number", json!("OTHER")),
        (1, "/source/generation_id", json!("b".repeat(64))),
        (2, "/records/part_number", json!("DIFFERENT")),
        (3, "/records/part_number", json!("OTHER")),
        (5, "/records/procedure_id", json!("INS-11")),
        (5, "/records/revision", json!("2")),
        (5, "/records/steps/0/number", json!(1)),
        (6, "/records/skill_id", json!("OTHER")),
        (7, "/records/card_id", json!("OTHER")),
    ] {
        let query = &cases[index]["query"];
        let (id, mut pipe) = connect(&handoff, json!([query["tool"]])).await;
        let call = request(&mut pipe, query).await;
        assert_eq!(handoff.call(next(id)).await.unwrap(), call);
        let mut answer = cases[index]["answer"].clone();
        *answer.pointer_mut(pointer).unwrap() = value;
        assert!(handoff
            .call(reply(id, &call["request_id"], &answer, None))
            .await
            .is_err());
        assert!(handoff.current(id).is_err());
    }
    for case in &cases {
        let query = &case["query"];
        let (id, mut pipe) = connect(&handoff, json!([query["tool"]])).await;
        let call = request(&mut pipe, query).await;
        assert_eq!(handoff.call(next(id)).await.unwrap(), call);
        let mut answer = case["answer"].clone();
        answer["records"]["actor_sid"] = json!("unavailable");
        assert!(handoff
            .call(reply(id, &call["request_id"], &answer, None))
            .await
            .is_err());
        assert!(handoff.current(id).is_err());
    }
}

#[tokio::test(flavor = "current_thread")]
async fn wrong_scope_writes_and_unrelated_tools_fail_before_dispatch() {
    let handoff = AgentHandoff::default();
    let cases = examples();
    for (i, case) in cases.iter().enumerate() {
        let query = &case["query"];
        let (id, mut pipe) = connect(
            &handoff,
            json!([cases[(i + 1) % cases.len()]["query"]["tool"]]),
        )
        .await;
        request(&mut pipe, query).await;
        assert!(handoff.call(next(id)).await.is_err());
        assert!(handoff.current(id).is_err());
        let (id, mut pipe) = connect(&handoff, json!([query["tool"]])).await;
        let mut write = query.clone();
        write["save"] = json!(true);
        request(&mut pipe, &write).await;
        assert!(handoff.call(next(id)).await.is_err());
        assert!(handoff.current(id).is_err());
    }
}

#[tokio::test(flavor = "current_thread")]
async fn replacement_and_sign_out_discard_the_pending_record_without_disconnect_of_a_new_link() {
    let handoff = AgentHandoff::default();
    let cases = examples();
    let (old, mut first) = connect(&handoff, json!(["find_procedures"])).await;
    let pending = request(&mut first, &cases[4]["query"]).await;
    assert_eq!(handoff.call(next(old)).await.unwrap(), pending);
    let (current, mut second) = connect(&handoff, json!(["skills_coverage"])).await;
    handoff.close(Some(old));
    assert!(handoff
        .call(reply(
            old,
            &pending["request_id"],
            &cases[4]["answer"],
            None
        ))
        .await
        .is_err());
    let live = request(&mut second, &cases[6]["query"]).await;
    assert_eq!(handoff.call(next(current)).await.unwrap(), live);
    handoff.close(None);
    assert!(handoff
        .call(reply(
            current,
            &live["request_id"],
            &cases[6]["answer"],
            None
        ))
        .await
        .is_err());
    assert!(handoff.current(current).is_err());
}
