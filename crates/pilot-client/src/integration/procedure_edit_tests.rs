use super::revision_tests::{approved, sent};
use super::*;

fn source(name: &str) -> Value {
    let data: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/procedureExamples.json"
    ))
    .unwrap();
    data[name].clone()
}

fn proposal(name: &str) -> Revision {
    serde_json::from_value(source(name)).unwrap()
}

fn label_doc() -> Value {
    let mut doc = approved();
    for location in ["current", "latest", "selected", "content"] {
        doc[location]["procedure_id"] = json!("DEMO-LABEL");
    }
    for location in ["current", "latest", "selected"] {
        doc[location]["revision"] = json!("1");
    }
    doc["content"]["steps"][0]["check"] = json!({"kind":"pass"});
    doc
}

#[test]
fn metadata_is_a_selective_draft_patch_and_a_lost_receipt_reuses_the_same_review() {
    let mut doc = approved();
    let paper = json!({"colour":"teal","watermark":"Training","brand":{"name":"Practice shop"},
        "cards":{"pending_label":"Verify","passed_first":true},"footer_text":"black"});
    doc["content"]["paper"] = paper.clone();
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(doc.clone())),
        Ok(supervisor("procedures")),
        Err(Error::Unavailable),
        Ok(supervisor("procedures")),
        Ok(receipt("draft", "5", "DEMO-CHECK")),
    ]);
    let prepared = api.prepare_revision(proposal("metadata")).unwrap();
    let before = prepared.before();
    assert_eq!(before["title"], "Check fixture");
    assert_eq!(before["station"], "Bench");
    assert_eq!(before["folder"], "Bench");
    assert_eq!(before["tags"], json!(["Operations"]));
    assert!(!before.to_string().contains("review-a"));
    assert!(before.get("steps").is_none());
    assert_eq!(sent(&calls).len(), 2);
    assert_eq!(
        api.submit_reviewed_revision(&prepared).unwrap_err(),
        Error::Unconfirmed
    );
    api.submit_reviewed_revision(&prepared).unwrap();
    let sent = sent(&calls);
    assert_eq!(sent[3], sent[5]);
    let (path, id, body) = &sent[3];
    assert_eq!(path, "/lean/save-procedure");
    assert_eq!(id, &prepared.command_id().to_string());
    assert_eq!(body["approvers"], json!(["review-a", "review-b"]));
    assert_eq!(body["expected_revision"], "4");
    assert_eq!(body["expected_status"], "approved");
    assert_eq!(body["expect_no_holds"], true);
    let target = &body["content"];
    assert_eq!(target["requires_reverification"], true);
    assert_eq!(target["steps"], doc["content"]["steps"]);
    assert_eq!(target["signoffs"], 2);
    for field in [
        "title",
        "folder",
        "station",
        "tags",
        "review_on",
        "revision_note",
    ] {
        assert_eq!(target[field], source("metadata")["fields"][field]);
    }
    for (name, v) in paper.as_object().unwrap() {
        assert_eq!(&target["paper"][name], v);
    }
    for (name, v) in source("metadata")["fields"]["paper"].as_object().unwrap() {
        assert_eq!(&target["paper"][name], v);
    }
}

#[test]
fn edited_step_keeps_protected_checks_and_merges_detail_fields_by_name() {
    let mut doc = label_doc();
    let step = &mut doc["content"]["steps"][0];
    step["fields"] = json!([{"label":"Reference","text":"Keep","marks":[{"start":0,"text":"Keep","style":"bold"}]}]);
    step["require_photo"] = json!(true);
    step["media"] = json!([{"alt":"Photo on file","sha256":"hidden"}]);
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(doc.clone())),
        Ok(supervisor("procedures")),
        Ok(receipt("draft", "2", "DEMO-LABEL")),
    ]);
    let prep = api.prepare_revision(proposal("details")).unwrap();
    assert_eq!(prep.before()["step"], 1);
    assert_eq!(prep.before()["step_title"], "Marks");
    assert!(!prep.before().to_string().contains("hidden"));
    api.submit_reviewed_revision(&prep).unwrap();
    let requests = sent(&calls);
    let first = &requests[3].2["content"]["steps"][0];
    let original = &doc["content"]["steps"][0];
    for field in [
        "instruction",
        "expected",
        "check",
        "warning",
        "critical",
        "require_photo",
        "media",
    ] {
        assert_eq!(first[field], original[field]);
    }
    assert_eq!(first["fields"][0], original["fields"][0]);
    assert_eq!(first["fields"][1], source("details")["fields"]["fields"][0]);
    assert_eq!(first["title"], "Verify both marks");
    assert_eq!(first["planned_seconds"], 30);
    assert_eq!(first["seconds_per_part"], 5);
}

#[test]
fn invalid_metadata_never_triggers_a_service_read_or_an_unreviewed_override() {
    let (api, calls) = fixture(vec![]);
    for (name, patch) in [
        ("metadata", json!({"tags":["Line","line"]})),
        ("metadata", json!({"review_on":"2030-02-29"})),
        ("metadata", json!({"paper":{"steps_per_page":3}})),
        ("metadata", json!({"paper":{"header_colour":"red"}})),
        ("metadata", json!({"paper":{"orientation":"automatic"}})),
        ("metadata", json!({"paper":{"header_text":"green"}})),
        (
            "metadata",
            json!({"paper":{"cards":{"pending_label":"This cannot fit a card"}}}),
        ),
        ("details", json!({"planned_seconds":0})),
        ("details", json!({"seconds_per_part":86401})),
        ("details", json!({"step":0})),
        (
            "details",
            json!({"fields":[{"label":"One","text":"Use"},{"label":"one","text":"Avoid"}]}),
        ),
    ] {
        let mut data = source(name);
        data["fields"]
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        if let Ok(action) = serde_json::from_value::<Revision>(data) {
            assert!(matches!(
                api.prepare_revision(action),
                Err(Error::InvalidInput)
            ));
        }
    }
    for (name, field) in [
        ("metadata", "approvers"),
        ("metadata", "signoffs"),
        ("metadata", "requires_reverification"),
        ("metadata", "expected_status"),
        ("metadata", "steps"),
        ("metadata", "author"),
        ("details", "media"),
        ("details", "check"),
        ("details", "require_photo"),
    ] {
        let mut data = source(name);
        data["fields"][field] = Value::Null;
        assert!(serde_json::from_value::<Revision>(data).is_err(), "{field}");
    }
    assert!(sent(&calls).is_empty());
}

#[test]
fn batch_metadata_review_is_bounded_independent_and_authorized_per_item() {
    let mut conflict = approved();
    conflict["latest"]["revision"] = json!("5");
    let mut good = approved();
    for field in ["selected", "latest", "current", "content"] {
        good[field]["procedure_id"] = json!("DEMO-2");
    }
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(conflict)),
        Ok(supervisor("procedures")),
        Ok(envelope(good)),
        Ok(supervisor("procedures")),
        Ok(receipt("draft", "5", "DEMO-2")),
        Ok(grants(&["procedures"], &[])),
    ]);
    let entry = |i| {
        let mut proposal = source("metadata");
        proposal["fields"]["procedure_id"] = json!(format!("DEMO-{i}"));
        serde_json::from_value(proposal).unwrap()
    };
    assert!(matches!(
        api.prepare_procedure_batch(vec![entry(1), entry(1)]),
        Err(Error::InvalidInput)
    ));
    assert!(matches!(
        api.prepare_procedure_batch((1..=51).map(entry).collect()),
        Err(Error::InvalidInput)
    ));
    assert!(api
        .prepare_procedure_batch((1..=50).map(entry).collect())
        .is_ok());
    assert!(sent(&calls).is_empty());
    let mut rows = api
        .prepare_procedure_batch(vec![proposal("metadata"), entry(2), entry(3)])
        .unwrap();
    assert!(matches!(rows.next().unwrap().result, Err(Error::Conflict)));
    let item = rows.next().unwrap();
    assert_eq!(item.procedure_id, "DEMO-2");
    let review = item.result.unwrap();
    assert_eq!(review.before()["procedure_id"], "DEMO-2");
    api.submit_reviewed_revision(&review).unwrap();
    assert!(matches!(rows.next().unwrap().result, Err(Error::Denied)));
    assert!(rows.next().is_none());
    assert_eq!(sent(&calls).iter().filter(|r| !r.1.is_empty()).count(), 1);
}

#[test]
fn metadata_rechecks_holds_active_revision_visibility_and_unchanged_controls() {
    for (name, key, value) in [
        ("metadata", "reader_print", json!(false)),
        ("metadata", "held", json!(true)),
        ("metadata", "review_pool", json!(true)),
        ("metadata", "handoff", json!({"ordered":true})),
        ("metadata", "links_changed", json!([{}])),
        ("metadata", "source_review_required", json!(true)),
        ("metadata", "link_review_required", json!(true)),
        ("metadata", "manual", json!({"manual":true})),
    ] {
        let mut doc = approved();
        doc[key] = value;
        let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(doc))]);
        assert!(api.prepare_revision(proposal(name)).is_err());
        assert_eq!(sent(&calls).len(), 2);
    }
    let mut doc = label_doc();
    doc["content"]["steps"][0]["fields"] =
        json!([{"label":"Why","text":"Keep","marks":[{"start":0,"text":"Keep","style":"bold"}]}]);
    let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(doc))]);
    assert!(matches!(
        api.prepare_revision(proposal("details")),
        Err(Error::ReviewRequired)
    ));
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(approved())),
        Ok(grants(&["procedures"], &[])),
        Ok(supervisor("procedures")),
        Ok(receipt("approved", "5", "DEMO-CHECK")),
    ]);
    let review = api.prepare_revision(proposal("metadata")).unwrap();
    assert_eq!(
        api.submit_reviewed_revision(&review).unwrap_err(),
        Error::Denied
    );
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    assert_eq!(
        api.submit_reviewed_revision(&review).unwrap_err(),
        Error::Unconfirmed
    );
}
