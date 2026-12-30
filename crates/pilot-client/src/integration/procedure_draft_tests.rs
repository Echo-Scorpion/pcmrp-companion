use super::*;

fn draft_fields() -> Value {
    json!({
        "procedure_id":"DEMO-GAUGE", "expected_revision":"0", "title":"Gauge check",
        "language":"en", "station":"Practice bench", "revision_note":"Prepare both steps",
        "paper":{"orientation":"landscape","cards":{"pending_label":"Check"}},
        "steps":[
            {"title":"Check","instruction":"Read the gauge.","expected":"Marks align.",
             "planned_seconds":15,"check":{"kind":"pass"},"critical":true,
             "media":[{"alt":"Aligned marks","mime":"image/png","role":"good",
                       "data":STANDARD.encode(b"\x89PNG\r\n\x1a\n")} ]},
            {"title":"Record","instruction":"Record the result.","expected":"Log updated."}
        ]
    })
}

fn draft_revision(fields: Value) -> Result<Revision, serde_json::Error> {
    serde_json::from_value(json!({"action":"draft_procedure","fields":fields}))
}

#[test]
fn stages_reviewed_bytes_once_and_only_confirms_the_expected_draft() {
    let hash = format!("{:x}", Sha256::digest(b"\x89PNG\r\n\x1a\n"));
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(supervisor("procedures")),
        Ok(receipt("saved", "1", &hash)),
        Ok(receipt("draft", "1", "DEMO-GAUGE")),
    ]);
    let mut fields = draft_fields();
    fields["thumbnail"] = json!({"step":1,"attachment":1});
    let plan = api
        .prepare_revision(draft_revision(fields).unwrap())
        .unwrap();
    assert_eq!(calls.lock().unwrap().len(), 1);
    assert_eq!(plan.before()["revision"], "0");
    assert_eq!(api.submit_reviewed_revision(&plan).unwrap().revision, "1");
    let calls = calls.lock().unwrap();
    assert_eq!(calls[2].path, "/lean/sop-upload");
    let chunk: Value = serde_json::from_str(&calls[2].body).unwrap();
    assert_eq!(chunk["purpose"], "instruction");
    assert_eq!(chunk["sha256"], hash);
    assert_eq!(calls[3].path, "/lean/save-procedure");
    let save: Value = serde_json::from_str(&calls[3].body).unwrap();
    assert_eq!(save["expected_status"], Value::Null);
    assert_eq!(save["expect_no_holds"], true);
    let content = &save["content"];
    assert_eq!(content["requires_reverification"], true);
    assert_eq!(content["steps"][0]["media"][0]["sha256"], hash);
    assert_eq!(content["thumbnail_sha256"], hash);
    assert!(content["steps"][0]["media"][0].get("data").is_none());
    assert_eq!(content["steps"][1]["title"], "Record");
    assert_eq!(content["paper"]["cards"]["pending_label"], "Check");
}

#[test]
fn uploads_cannot_select_private_objects_bad_examples_or_branch_commands() {
    for key in [
        "sha256",
        "path",
        "url",
        "purpose",
        "record_id",
        "command_id",
    ] {
        let mut fields = draft_fields();
        fields["steps"][0]["media"][0][key] = json!("denied");
        assert!(draft_revision(fields).is_err());
    }
    for key in [
        "expected_context",
        "reviewed_languages",
        "reviewed_tracking",
        "signoffs",
        "actor_sid",
    ] {
        let mut fields = draft_fields();
        fields[key] = json!(true);
        assert!(draft_revision(fields).is_err());
    }
    let mut fields = draft_fields();
    fields["steps"][0]["media"][0]["role"] = json!("bad");
    fields["thumbnail"] = json!({"step":1,"attachment":1});
    let (api, calls) = fixture(vec![Ok(supervisor("procedures"))]);
    assert!(api
        .prepare_revision(draft_revision(fields).unwrap())
        .is_err());
    assert!(calls
        .lock()
        .unwrap()
        .iter()
        .all(|r| r.command_id.is_empty()));
}

#[test]
fn a_lost_chunk_receipt_reuses_both_chunk_ids_and_preserves_the_reviewed_bytes() {
    let mut bytes = vec![0u8; 180_001];
    bytes[4..8].copy_from_slice(b"ftyp");
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let mut fields = draft_fields();
    fields["steps"][0]["media"] = json!([{"mime":"video/mp4","role":"show","alt":"Moving marks",
        "duration_ms":5000,"data":STANDARD.encode(&bytes)}]);
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(supervisor("procedures")),
        Ok(receipt("saved", "1", &hash)),
        Err(Error::Unavailable),
        Ok(supervisor("procedures")),
        Ok(receipt("saved", "1", &hash)),
        Ok(receipt("saved", "2", &hash)),
        Ok(receipt("draft", "1", "DEMO-GAUGE")),
    ]);
    let plan = api
        .prepare_revision(draft_revision(fields).unwrap())
        .unwrap();
    assert_eq!(
        api.submit_reviewed_revision(&plan).unwrap_err(),
        Error::Unconfirmed
    );
    assert_eq!(calls.lock().unwrap().len(), 4);
    assert_eq!(api.submit_reviewed_revision(&plan).unwrap().revision, "1");
    let calls = calls.lock().unwrap();
    assert_ne!(calls[2].command_id, calls[3].command_id);
    for (a, b) in [(2, 5), (3, 6)] {
        assert_eq!(calls[a].command_id, calls[b].command_id);
        assert_eq!(calls[a].body, calls[b].body);
    }
    assert_eq!(calls[7].command_id, plan.command_id().to_string());
}

fn pending() -> Reply {
    let selection = json!({"procedure_id":"DEMO-GAUGE","revision":"3","status":"draft",
        "station":"Bench","title":"Gauge check"});
    envelope(json!({"selected":selection,"latest":selection,"current":{
        "procedure_id":"DEMO-GAUGE","revision":"2","status":"approved"},
        "held":false, "approvers":[{"sid":OPERATOR,"name":"Practice reviewer"}],
        "handoff":{"ordered":false,"contributors":[{"sid":OPERATOR,"name":"Practice reviewer"}],
                   "note":"Read all languages.","unavailable":[]},
        "content":{"procedure_id":"DEMO-GAUGE","title":"Gauge check","station":"Bench",
           "language":"en","signoffs":1,"requires_reverification":false,
           "paper":{"brand":{"logo":{"data":"do-not-echo"}},"cover":true},
           "steps":[{"title":"Read","instruction":"Check mark.","expected":"Even.",
                     "warning":"Wear gloves.","critical":true,"require_photo":true,
                     "check":{"kind":"pass"},"media":[{"size":20,"mime":"image/jpeg",
                     "role":"good","sha256":"a".repeat(64),"alt":"Mark"}]}],
           "translations":[{"language":"es","title":"Control","steps":[{"title":"Lea",
                     "instruction":"Verifique la marca.","expected":"Alineada.",
                     "warning":"Use guantes.","captions":["Marca"]}]}]}}))
}

fn update() -> Value {
    json!({"procedure_id":"DEMO-GAUGE","expected_revision":"3","expected_status":"draft",
        "revision_note":"Add time and a follow-up","steps":[
            {"position":1,"planned_seconds":12},
            {"title":"Log","instruction":"File the result.","expected":"Saved."}],
        "translations":[{"language":"es","title":"Control","steps":[{"title":"Lea",
            "instruction":"Verifique la marca.","expected":"Alineada.",
            "warning":"Use guantes.","captions":["Marca"]},{"title":"Registro",
            "instruction":"Archive el resultado.","expected":"Guardado."}]}]})
}

#[test]
fn supervisor_can_review_a_team_and_the_exact_worker_schedule_without_assigning_work() {
    let mut fields = draft_fields();
    fields["approvers"] = json!([OPERATOR]);
    fields["handoff"] = json!({"contributors":[OPERATOR],"note":"Review both steps."});
    fields["tracking"] = json!({"worker_sids":[OPERATOR],
        "schedule":{"first_on":"2030-01-07","due_time":"08:30","zone":"UTC","remind_minutes":0}});
    let roster = json!([{"sid":OPERATOR,"name":"Practice operator"}]);
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(json!({"people":roster}))),
        Ok(envelope(json!({"employees":roster}))),
    ]);
    let plan = api
        .prepare_revision(draft_revision(fields).unwrap())
        .unwrap();
    assert_eq!(
        plan.before()["proposed_workers"],
        json!(["Practice operator"])
    );
    assert_eq!(
        plan.before()["proposed_contributors"],
        json!(["Practice operator"])
    );
    assert!(calls
        .lock()
        .unwrap()
        .iter()
        .all(|r| r.command_id.is_empty()));
}

#[test]
fn pending_edit_keeps_the_previous_approval_collaboration_and_protected_fields() {
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(pending()),
        Ok(supervisor("procedures")),
        Ok(receipt("draft", "4", "DEMO-GAUGE")),
    ]);
    let plan = api
        .prepare_revision(draft_revision(update()).unwrap())
        .unwrap();
    assert!(!plan.before().to_string().contains("do-not-echo"));
    assert!(!plan.before().to_string().contains(&"a".repeat(64)));
    api.submit_reviewed_revision(&plan).unwrap();
    let calls = calls.lock().unwrap();
    let save: Value = serde_json::from_str(&calls.last().unwrap().body).unwrap();
    assert_eq!(save["expected_status"], "draft");
    assert_eq!(save["expected_revision"], "3");
    assert_eq!(save["approvers"], json!([OPERATOR]));
    assert_eq!(save["handoff"]["contributors"], json!([OPERATOR]));
    assert_eq!(save["handoff"]["note"], "Read all languages.");
    let content = &save["content"];
    assert_eq!(content["paper"]["brand"]["logo"]["data"], "do-not-echo");
    assert_eq!(content["steps"][0]["media"][0]["sha256"], "a".repeat(64));
    assert_eq!(content["steps"][0]["critical"], true);
    assert_eq!(content["steps"][0]["planned_seconds"], 12);
    assert_eq!(content["steps"][0]["warning"], "Wear gloves.");
    assert_eq!(content["steps"][0]["require_photo"], true);
    assert_eq!(content["translations"][0]["steps"][1]["title"], "Registro");
}

#[test]
fn changing_protected_controls_or_leaving_a_translation_behind_requires_a_new_review() {
    for patch in [
        json!({"steps":[{"position":1,"critical":false}]}),
        json!({"steps":[{"position":1,"require_photo":false}]}),
        json!({"steps":[{"position":1,"check":{"kind":"text"}}]}),
        json!({"steps":[{"position":1,"instruction":"Changed."}],"translations":null}),
        json!({"translations":[]}),
        json!({"expected_status":"approved"}),
    ] {
        let mut fields = update();
        fields
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(pending())]);
        assert!(api
            .prepare_revision(draft_revision(fields).unwrap())
            .is_err());
        assert!(calls
            .lock()
            .unwrap()
            .iter()
            .all(|c| c.command_id.is_empty()));
    }
}
