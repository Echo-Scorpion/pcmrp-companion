use super::revision_tests::{approved, sent};
use super::*;

fn release() -> ProcedureRef {
    ProcedureRef {
        procedure_id: "DEMO-CHECK".into(),
        revision: "4".into(),
    }
}

fn row() -> Value {
    let mut row = approved()["selected"].clone();
    row["raised_on"] = json!("2026-01-02");
    row["changed_at"] = json!("2026-04-20T00:00:01+00:00");
    row["review_on"] = json!("2027-03-31");
    row["languages"] = json!(["en", "es"]);
    row["tags"] = json!(["Inspection"]);
    row
}

fn catalog(items: Vec<Value>) -> Reply {
    envelope(json!({"items":items,"next_offset":null}))
}

#[test]
fn title_lookup_requires_one_authorized_case_insensitive_approved_match_and_no_other_page() {
    let mut duplicate = row();
    duplicate["procedure_id"] = json!("DEMO-OTHER");
    let mut active = approved();
    active["content"]["steps"][0]["check"] = json!({"kind":"pass"});
    active["latest"]["revision"] = json!("5");
    active["latest"]["status"] = json!("draft");
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(catalog(vec![row(), duplicate])),
        Ok(supervisor("procedures")),
        Ok(envelope(json!({"items":[row()],"next_offset":1}))),
        Ok(supervisor("procedures")),
        Ok(catalog(vec![row()])),
        Ok(supervisor("procedures")),
        Ok(envelope(active)),
    ]);
    for _ in 0..2 {
        assert!(matches!(
            api.procedure_by_title("Check fixture"),
            Err(Error::Conflict)
        ));
    }
    assert_eq!(sent(&calls).len(), 4);
    let selected = api.procedure_by_title("  cHECK FIXTURE  ").unwrap();
    assert_eq!(selected.revision, "4");
    assert_eq!(selected.content.procedure_id, "DEMO-CHECK");
    let all = sent(&calls);
    assert_eq!(all[5].2["exact_title"], "cHECK FIXTURE");
    assert_eq!(all[5].2["show"], "approved");
    assert_eq!(all[7].2["check_library_holds"], true);
    assert!(all.iter().all(|r| r.1.is_empty()));
}

#[test]
fn catalog_binds_dates_original_creator_and_tags_and_refuses_mixed_results() {
    let input = json!({"search":"mark","show":"approved","station":"Bench",
        "exact_id":"DEMO-CHECK","tag":"Inspection","created_by":"River",
        "created_from":"2026-01-01","created_to":"2026-02-01","date_field":"review",
        "date_from":"2027-03-01","date_to":"2027-03-31","sort":"due"});
    let query: ProcedureSearch = serde_json::from_value(input.clone()).unwrap();
    let mut wrong = row();
    wrong["status"] = json!("draft");
    let (api, calls) = fixture(vec![
        Ok(grants(&["procedures"], &[])),
        Ok(supervisor("procedures")),
        Ok(catalog(vec![row()])),
        Ok(supervisor("procedures")),
        Ok(catalog(vec![wrong])),
    ]);
    for (name, value) in [
        ("created_from", "2026-02-02"),
        ("date_to", "2026-02-29"),
        ("sort", "unsupported"),
        ("exact_id", "*"),
    ] {
        let mut invalid = input.clone();
        invalid[name] = json!(value);
        if let Ok(filter) = serde_json::from_value::<ProcedureSearch>(invalid) {
            assert!(matches!(
                api.find_procedures(&filter, 0),
                Err(Error::InvalidInput)
            ));
        }
    }
    assert!(sent(&calls).is_empty());
    assert!(matches!(api.find_procedures(&query, 0), Err(Error::Denied)));
    let page = api.find_procedures(&query, 0).unwrap();
    assert_eq!(page.items[0].tags, ["Inspection"]);
    assert_eq!(page.items[0].raised_on, "2026-01-02");
    let sent = sent(&calls);
    for (k, v) in input.as_object().unwrap() {
        assert_eq!(&sent[2].2[k], v);
    }
    assert_eq!(sent[2].2["finder"], true);
    assert_eq!(sent[2].2["include_created"], true);
    assert!(matches!(
        api.find_procedures(&query, 0),
        Err(Error::InvalidReply)
    ));
}

#[test]
fn procedure_details_keep_translated_fields_warnings_checks_and_attachment_descriptions() {
    let mut doc = approved();
    doc["content"]["paper"] = json!({"steps_per_page":2,"orientation":"landscape","cover":true,"colour":"navy",
        "full_images":true,"brand":{"name":"Practice","logo":{"data":"private bytes"}}});
    doc["content"]["steps"][0]["check"] = json!({"kind":"pass"});
    doc["content"]["steps"][0]["fields"] = json!([{"label":"Why","text":"Avoid mix-ups."}]);
    doc["content"]["steps"][0]["planned_seconds"] = json!(20);
    doc["content"]["steps"][0]["media"] =
        json!([{"mime":"image/png","size":42,"role":"show","alt":"Marks","sha256":"a".repeat(64)}]);
    doc["content"]["translations"] = json!([{"language":"es","title":"Verificar","steps":[
        {"title":"Marcas","instruction":"Compare.","expected":"Alineadas.","captions":["Marcas"],"warning":"Solo práctica.","fields":[{"label":"Motivo","text":"Evitar errores."}]},
        {"title":"Guardar","instruction":"Guarde.","expected":"Guardado."}]}]);
    let (api, _) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(doc.clone())),
    ]);
    let info = api.procedure_configuration(&release()).unwrap();
    assert_eq!(info.content.translations[0].steps[0].captions, ["Marcas"]);
    assert_eq!(info.content.steps[0].text.fields[0].label, "Why");
    assert_eq!(info.content.steps[0].planned_seconds, Some(20));
    assert_eq!(info.content.steps[0].media[0].alt, "Marks");
    assert_eq!(info.content.paper.unwrap().steps_per_page, 2);
    for (name, flag) in [
        ("held", json!(true)),
        ("link_review_required", json!(true)),
        ("reader_print", json!(false)),
        ("manual", json!({"page":1})),
        ("source_review_required", json!(true)),
        ("links_changed", json!([{}])),
    ] {
        let mut refused = doc.clone();
        refused[name] = flag;
        let (api, _) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(refused))]);
        assert!(api.procedure_configuration(&release()).is_err(), "{name}");
    }
}

#[test]
fn attachment_rechecks_access_and_never_accepts_another_item_or_evidence() {
    let raw = b"\x89PNG\r\n\x1a\nsynthetic";
    let hash = format!("{:x}", Sha256::digest(raw));
    let mut doc = approved();
    doc["content"]["steps"][0]["media"] =
        json!([{"mime":"image/png","size":raw.len(),"role":"good","alt":"Marks","sha256":hash}]);
    let data = json!({"mime":"image/png","sha256":hash,"data":STANDARD.encode(raw)});
    let mut changed = data.clone();
    changed["data"] = json!(STANDARD.encode(b"different"));
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(doc.clone())),
        Ok(grants(&["procedures"], &[])),
        Ok(supervisor("procedures")),
        Ok(envelope(doc.clone())),
        Ok(supervisor("procedures")),
        Ok(envelope(changed)),
        Ok(supervisor("procedures")),
        Ok(envelope(doc)),
        Ok(supervisor("procedures")),
        Ok(envelope(data)),
    ]);
    assert!(matches!(
        api.procedure_attachment(&release(), 0, 1),
        Err(Error::InvalidInput)
    ));
    assert!(matches!(
        api.procedure_attachment(&release(), 1, 1),
        Err(Error::Denied)
    ));
    assert!(matches!(
        api.procedure_attachment(&release(), 1, 1),
        Err(Error::InvalidReply)
    ));
    let file = api.procedure_attachment(&release(), 1, 1).unwrap();
    assert_eq!(file.bytes, raw);
    let queries = sent(&calls);
    let (path, _, body) = queries.last().unwrap();
    assert_eq!(path, "/lean/sop-media");
    assert_eq!(body["approved_only"], true);
    assert_eq!(body["sha256"], hash);
    assert_eq!(body["revision"], "4");
    assert!(body.get("record_id").is_none());
    assert!(queries.iter().all(|r| r.1.is_empty()));
}

#[test]
fn task_assignees_include_future_work_with_live_names_and_never_a_login() {
    let mut item = json!({"task_id":"T0123456789ABCDEF","procedure_id":"DEMO-CHECK","revision":"3","current":"4",
        "worker":{"sid":OPERATOR,"name":"Jules"},"station":"Bench","title":"Marks",
        "due_on":"2030-05-01","due_at":"2030-05-01T08:00:00+00:00","status":"planned",
        "worker_enabled":true,"missed":false,"operation_held":false,"schedule":{"zone":"UTC"},
        "history":[{"note":"Private comment"}]});
    let first = catalog(vec![item.clone()]);
    item["worker"]["name"] = json!(OPERATOR);
    let hidden = catalog(vec![item.clone()]);
    item["procedure_id"] = json!("DEMO-CHECK-2");
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(first),
        Ok(supervisor("procedures")),
        Ok(hidden),
        Ok(supervisor("procedures")),
        Ok(catalog(vec![item])),
    ]);
    let work = api.procedure_assignments(Some("DEMO-CHECK"), 0).unwrap();
    let entry = &work.items[0];
    assert_eq!(entry.worker.name.as_deref(), Some("Jules"));
    assert!(entry.is_open());
    assert_ne!(entry.revision, entry.current);
    let shown = serde_json::to_string(&entry).unwrap();
    assert!(!shown.contains("Private") && !shown.contains(OPERATOR));
    assert!(api.procedure_assignments(None, 0).unwrap().items[0]
        .worker
        .name
        .is_none());
    assert!(matches!(
        api.procedure_assignments(Some("DEMO-CHECK"), 0),
        Err(Error::InvalidReply)
    ));
    let sent = sent(&calls);
    assert_eq!(sent[1].0, "/lean/task-board");
    assert_eq!(sent[1].2["procedure_id"], "DEMO-CHECK");
    assert_eq!(sent[1].2["view"], "all");
    assert!(sent[3].2.get("procedure_id").is_none());
}
