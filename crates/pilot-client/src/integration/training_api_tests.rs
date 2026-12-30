use super::skills_registry_tests::example;
use super::*;

#[test]
fn training_jobs_cannot_supply_paths_urls_existing_upload_ids_or_signatures() {
    let (api, calls) = fixture(vec![]);
    for unsafe_field in [
        json!({"certificate":{"path":"private.pdf"}}),
        json!({"original":{"url":"https://example.invalid/photo"}}),
        json!({"upload_id":Uuid::new_v4()}),
        json!({"signatures":{}}),
    ] {
        let mut input = example("observe");
        input["fields"]["observation"]
            .as_object_mut()
            .unwrap()
            .extend(unsafe_field.as_object().unwrap().clone());
        assert!(serde_json::from_value::<Revision>(input).is_err());
    }
    let mut input = example("person");
    input["fields"]["photo"] = json!({"mime":"image/png","data":"YWJj","alt":"Badge"});
    let request: Revision = serde_json::from_value(input).unwrap();
    assert!(matches!(
        api.prepare_revision(request),
        Err(Error::InvalidInput)
    ));
    assert!(super::revision_tests::sent(&calls).is_empty());
}

#[test]
fn one_matrix_review_requires_the_service_to_acknowledge_the_same_scope() {
    let mut change = example("schedule");
    change["fields"]["matrix_id"] = json!("BAY-4");
    let row = |matrix, date: &str| {
        json!({
            "matrix_id":matrix,"matrix":"Practice","matrix_version":"1",
            "employee_id":"DEMO-E7","employee":"Operator","version":"1","site":"ALL",
            "skill_id":"DEMO-SIZE","skill":"Compare widths","target_level":3,
            "courses":[],"planned_on":date,"overdue":false,"require_signatures":false
        })
    };
    for scope in [Value::Null, json!("BAY-5"), json!("BAY-4")] {
        let page = json!({
            "today":"2030-03-01","total":2,"next_offset":null,
            "items":[row("BAY-4","2030-03-02"),row("BAY-5","2030-03-03")],
            "preview":{"digest":"a".repeat(64),"matrix_id":scope,"planned_on":"2030-03-09"}
        });
        let (api, calls) = fixture(vec![Ok(supervisor("skills")), Ok(envelope(page))]);
        let prepared = api.prepare_revision(serde_json::from_value(change.clone()).unwrap());
        assert_eq!(prepared.is_ok(), scope == "BAY-4");
        assert!(super::revision_tests::sent(&calls)
            .iter()
            .all(|r| r.1.is_empty()));
    }
}

#[test]
fn course_policy_applies_before_submission_and_cannot_mix_two_sources_of_the_same_setting() {
    let data: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/courseExamples.json"
    ))
    .unwrap();
    let mut change = data["create"].clone();
    change["fields"]["policy"] = json!({
        "level_write_mode":"manager_sign_off","reopen_before_retry":true,
        "lock_on_failure":true,"unlimited_retries":true,"reveal_answers_on_failure":false
    });
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(json!({"catalog":[]}))),
        Ok(supervisor("skills")),
        Ok(receipt("saved", "1", "DEMO-INSPECT")),
    ]);
    let reviewed = api
        .prepare_revision(serde_json::from_value(change.clone()).unwrap())
        .unwrap();
    assert!(super::revision_tests::sent(&calls)
        .iter()
        .all(|r| r.1.is_empty()));
    api.submit_reviewed_revision(&reviewed).unwrap();
    let requests = super::revision_tests::sent(&calls);
    let course = &requests[3].2["course"];
    assert_eq!(course["level_write_mode"], "manager_sign_off");
    assert_eq!(course["unlimited_retries"], true);
    assert_eq!(course["reveal_answers_on_failure"], false);
    assert!(course.get("policy").is_none());
    for field in [
        json!({"trainee_photo":true}),
        json!({"retries":0}),
        json!({"clear_manager":true}),
    ] {
        change["fields"]["policy"] = field;
        assert!(matches!(
            api.prepare_revision(serde_json::from_value(change.clone()).unwrap()),
            Err(Error::InvalidInput)
        ));
    }
    assert_eq!(super::revision_tests::sent(&calls).len(), 4);
}
