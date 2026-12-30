use super::revision_tests::{approved, sent};
use super::*;

fn input(which: &str) -> Revision {
    let examples: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/stepExamples.json"
    ))
    .unwrap();
    serde_json::from_value(examples[which].clone()).unwrap()
}

fn plain(id: &str, revision: &str) -> Value {
    let mut current = approved();
    for head in ["selected", "latest", "current"] {
        current[head]["procedure_id"] = json!(id);
        current[head]["revision"] = json!(revision);
    }
    current["content"]["procedure_id"] = json!(id);
    current["content"]["steps"][0]["critical"] = json!(false);
    current["content"]["steps"][0]["warning"] = Value::Null;
    current
}

#[test]
fn structural_edits_keep_the_existing_route_and_create_only_a_new_draft() {
    for (action, id, revision, next, titles) in [
        (
            "insert",
            "DEMO-CHECK",
            "4",
            "5",
            vec!["Marks", "Compare marks", "Leave"],
        ),
        ("move", "DEMO-LABEL", "1", "2", vec!["Leave", "Marks"]),
        ("remove", "DEMO-TRAY", "3", "4", vec!["Marks"]),
    ] {
        let current = plain(id, revision);
        let (api, calls) = fixture(vec![
            Ok(supervisor("procedures")),
            Ok(envelope(current)),
            Ok(supervisor("procedures")),
            Ok(receipt("draft", next, id)),
        ]);
        let proposal = api.prepare_revision(input(action)).unwrap();
        assert_eq!(proposal.before()["steps"][1]["title"], "Leave");
        assert_eq!(sent(&calls).len(), 2);
        assert_eq!(
            api.submit_reviewed_revision(&proposal).unwrap().outcome,
            "draft"
        );
        let requests = sent(&calls);
        let body = &requests[3].2;
        assert_eq!(requests[3].0, "/lean/save-procedure");
        assert_eq!(body["expect_no_holds"], true);
        assert_eq!(body["approvers"], json!(["review-a", "review-b"]));
        assert_eq!(body["expected_revision"], revision);
        assert_eq!(body["content"]["requires_reverification"], true);
        let steps = body["content"]["steps"].as_array().unwrap();
        assert_eq!(
            steps
                .iter()
                .map(|s| s["title"].as_str().unwrap())
                .collect::<Vec<_>>(),
            titles
        );
    }
}

#[test]
fn step_removal_never_discards_safety_checks_evidence_or_the_only_step() {
    for (name, value) in [
        ("warning", json!("Verify with supervisor.")),
        ("check", json!({"type":"range"})),
        ("critical", json!(true)),
        ("require_photo", json!(true)),
        ("photo", json!({"data":"protected"})),
        ("media", json!([{}])),
        ("link", json!({"procedure_id":"OTHER"})),
        ("fields", json!([{}])),
        ("planned_seconds", json!(10)),
        ("future_control", json!("unknown")),
    ] {
        let mut source = plain("DEMO-TRAY", "3");
        source["content"]["steps"][1][name] = value;
        let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(source))]);
        assert!(
            matches!(
                api.prepare_revision(input("remove")),
                Err(Error::ReviewRequired)
            ),
            "{name}"
        );
        assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    }
    let mut source = plain("DEMO-TRAY", "3");
    source["content"]["steps"].as_array_mut().unwrap().pop();
    let (api, _) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(source))]);
    let mut one = input("remove");
    if let Revision::EditSteps(v) = &mut one {
        v.edit = StepEdit::Remove { position: 1 };
    }
    assert!(matches!(
        api.prepare_revision(one),
        Err(Error::InvalidInput)
    ));
}

#[test]
fn batch_review_is_lazy_per_item_and_skips_conflicts_without_any_automatic_writes() {
    let mut held = plain("DEMO-CHECK", "4");
    held["held"] = json!(true);
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(held)),
        Ok(supervisor("procedures")),
        Ok(envelope(plain("DEMO-LABEL", "1"))),
        Ok(supervisor("procedures")),
        Ok(receipt("draft", "2", "DEMO-LABEL")),
        Ok(grants(&["procedures"], &[])),
    ]);
    assert!(matches!(
        api.prepare_procedure_batch(vec![input("remove"), input("remove")]),
        Err(Error::InvalidInput)
    ));
    assert!(matches!(
        api.prepare_procedure_batch((0..51).map(|_| input("insert")).collect()),
        Err(Error::InvalidInput)
    ));
    let mut rows = api
        .prepare_procedure_batch(vec![input("insert"), input("move"), input("remove")])
        .unwrap();
    assert!(sent(&calls).is_empty());
    let blocked = rows.next().unwrap();
    assert_eq!(blocked.procedure_id, "DEMO-CHECK");
    assert!(matches!(blocked.result, Err(Error::Conflict)));
    let approved = rows.next().unwrap().result.unwrap();
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    api.submit_reviewed_revision(&approved).unwrap();
    assert!(matches!(rows.next().unwrap().result, Err(Error::Denied)));
    assert!(rows.next().is_none());
    assert_eq!(sent(&calls).iter().filter(|r| !r.1.is_empty()).count(), 1);
}
