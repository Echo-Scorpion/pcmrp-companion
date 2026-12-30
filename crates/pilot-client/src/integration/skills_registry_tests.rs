use super::revision_tests::sent;
use super::*;

pub(super) fn example(name: &str) -> Value {
    let data: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/skillExamples.json"
    ))
    .unwrap();
    data[name].clone()
}

fn input(name: &str) -> Revision {
    serde_json::from_value(example(name)).unwrap()
}

fn employee(id: &str) -> Value {
    json!({"employee_id":id,"employee":"Practice operator","version":"1",
    "created_at":"2030-02-03T23:59:59+00:00","updated_at":"2030-03-01T00:00:00+00:00",
    "station":"Training bench","shift":"Day","archived":false,"account_sid":null,
    "active_access":false,"details":{"clock_number":"OLD","department":"Paint","tags":["Area one"]},
    "has_photo":true})
}

#[test]
fn active_person_search_and_reviewed_details_keep_identity_and_photo_private() {
    let person = employee("DEMO-E7");
    let mut second = employee("DEMO-E8");
    second["archived"] = json!(true);
    let roster = json!({"people":[person, second],"accounts":[{"name":"Never expose"}]});
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(roster.clone())),
        Ok(supervisor("skills")),
        Ok(envelope(roster)),
        Ok(supervisor("skills")),
        Ok(receipt("saved", "2", "1 training record(s)")),
    ]);
    let query: PersonnelFilter = serde_json::from_value(
        json!({"name":"practcie op","department":"paint","clock_number":"OLD",
        "created_to":"2030-02-03","updated_from":"2030-03-01","sort":"created"}),
    )
    .unwrap();
    let active = api.people(&query).unwrap();
    assert_eq!(active.total, 1);
    assert!(active.items[0].has_photo);
    let before = api.prepare_revision(input("person")).unwrap();
    assert_eq!(before.before()["details"]["clock_number"], "OLD");
    let text = before.before().to_string();
    for hidden in ["account_sid", "active_access", "Never expose", "DEMO-E8"] {
        assert!(!text.contains(hidden));
    }
    api.submit_reviewed_revision(&before).unwrap();
    let requests = sent(&calls);
    let updated = &requests[5].2["people"][0];
    assert_eq!(requests[1].2["include_dates"], true);
    assert_eq!(updated["employee"], "Practice operator");
    assert_eq!(updated["details"]["clock_number"], "DEMO-007");
    assert_eq!(updated["details"]["tags"], json!(["Fixture"]));
    assert!(updated.get("photo").is_none() && updated.get("account_sid").is_none());
}

#[test]
fn person_rollup_sorts_exact_ids_and_ignores_out_of_range_and_archived_rows() {
    let mut old = employee("DEMO-E8");
    old["updated_at"] = json!("2030-02-04T00:00:00+00:00");
    let people = json!({"people":[employee("DEMO-E7"),old,employee("DEMO-E9")]});
    let (api, calls) = fixture(vec![Ok(supervisor("skills")), Ok(envelope(people))]);
    let mut query: PersonnelFilter = serde_json::from_value(json!({
      "updated_from":"2030-02-05","sort":"id","descending":true,"limit":1
    }))
    .unwrap();
    let result = api.people(&query).unwrap();
    assert_eq!(result.total, 2);
    assert_eq!(result.next_offset, Some(1));
    assert_eq!(result.items[0].employee_id, "DEMO-E9");
    query.updated_to = Some("2030-02-01".to_owned());
    assert!(matches!(api.people(&query), Err(Error::InvalidInput)));
    assert_eq!(sent(&calls).len(), 2);
}

fn record(version: &str, matrix: &str) -> Value {
    json!({"employee_id":"DEMO-E7","skill_id":"DEMO-SIZE","employee":"Practice operator",
        "skill":"Compare fixture widths","version":version,"site":"ALL","courses":["DEMO-INSPECT"],
        "matrix_id":matrix,"matrix":"Bay one","matrix_version":"1","target_level":3,
        "level":1,"overdue":false,"require_signatures":false,"planned_on":"2030-03-09",
        "private_evidence":"Excluded from reports"})
}
fn preview() -> Value {
    json!({"today":"2030-03-09","total":2,"next_offset":null,"items":[record("2","ONE"),record("2","TWO")],
        "preview":{"digest":"c".repeat(64),"level":3,"planned_on":"2031-03-02","expires_on":"2031-03-09"}})
}

#[test]
fn one_training_observation_is_checked_without_saving_and_retries_the_same_signed_change() {
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(preview())),
        Ok(supervisor("skills")),
        Err(Error::Unavailable),
        Ok(supervisor("skills")),
        Ok(receipt("assessed", "3", "DEMO-E7/DEMO-SIZE")),
    ]);
    let ready = api.prepare_revision(input("observe")).unwrap();
    let before = ready.before();
    assert_eq!(before["items"][0]["level"], 1);
    assert_eq!(before["preview"]["level"], 3);
    assert_eq!(before["items"].as_array().unwrap().len(), 2);
    assert!(!before.to_string().contains("private_evidence"));
    let requests = sent(&calls);
    assert_eq!(requests[1].0, "/lean/skills-register");
    assert_eq!(requests[1].2["validate_only"]["observation"]["level"], 3);
    assert!(requests.iter().all(|r| r.1.is_empty()));
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Unconfirmed)
    ));
    api.submit_reviewed_revision(&ready).unwrap();
    let requests = sent(&calls);
    assert_eq!(requests[3], requests[5]);
    assert_eq!(requests[3].0, "/lean/skills-record");
    assert_eq!(requests[3].2["preview"], "c".repeat(64));
}

#[test]
fn do_not_accept_mismatched_preview_unchecked_signatures_or_lost_supervision() {
    for (pointer, replacement) in [
        ("/preview/level", json!(4)),
        ("/preview/expires_on", json!(null)),
        ("/preview/planned_on", json!(null)),
        ("/items/0/require_signatures", json!(true)),
        ("/items/0/employee_id", json!("SOMEONE")),
        ("/items/0/version", json!("3")),
        ("/items/1/matrix_id", json!("ONE")),
        ("/total", json!(3)),
    ] {
        let mut reply = preview();
        *reply.pointer_mut(pointer).unwrap() = replacement;
        let (api, calls) = fixture(vec![Ok(supervisor("skills")), Ok(envelope(reply))]);
        assert!(api.prepare_revision(input("observe")).is_err(), "{pointer}");
        assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    }
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(preview())),
        Ok(grants(&["skills"], &[])),
    ]);
    let ready = api.prepare_revision(input("observe")).unwrap();
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Denied)
    ));
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
}

#[test]
fn training_register_binds_intersecting_filters_and_rejects_inconsistent_rows() {
    let criteria:TrainingFilter=serde_json::from_value(json!({"employee_id":"DEMO-E7","course_id":"DEMO-INSPECT",
        "level_min":1,"level_below":2,"plan_from":"2030-03-09","plan_to":"2030-03-09","overdue":false
    })).unwrap();
    let mut answer = preview();
    answer["preview"] = Value::Null;
    let mut other = answer.clone();
    other["items"][1]["courses"] = json!([]);
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(answer)),
        Ok(supervisor("skills")),
        Ok(envelope(other)),
    ]);
    assert_eq!(api.training_records(&criteria).unwrap().items.len(), 2);
    assert!(matches!(
        api.training_records(&criteria),
        Err(Error::InvalidReply)
    ));
    assert_eq!(sent(&calls)[1].2["level_below"], 2);
}

#[test]
fn independent_definition_reviews_exact_version_and_keeps_omitted_tags() {
    let current = json!({"skill_id":"DEMO-SIZE","skill":"Compare fixture sizes","revision":"1","site":"ALL",
        "tags":["Fixture"],"created_at":"2030-03-02T09:00:00+00:00","updated_at":"2030-03-02T09:00:00+00:00"});
    for (name, items, revision) in [("item", vec![], "1"), ("edit", vec![current], "2")] {
        let (api, calls) = fixture(vec![
            Ok(supervisor("skills")),
            Ok(envelope(
                json!({"items":items,"total":items.len(),"next_offset":null}),
            )),
            Ok(supervisor("skills")),
            Ok(receipt("saved", revision, "DEMO-SIZE")),
        ]);
        let prepared = api.prepare_revision(input(name)).unwrap();
        api.submit_reviewed_revision(&prepared).unwrap();
        let requests = sent(&calls);
        assert_eq!(requests[1].0, "/lean/skills-library");
        assert_eq!(requests[3].0, "/lean/skills-definition");
        assert_eq!(requests[3].2["skill_id"], "DEMO-SIZE");
        if name == "edit" {
            assert_eq!(prepared.before()["tags"], json!(["Fixture"]));
            assert!(requests[3].2.get("tags").is_none());
        }
    }
}

#[test]
fn examples_cannot_assign_signin_or_bypass_human_review() {
    for name in ["item", "edit", "person", "observe", "schedule", "sections"] {
        let mut data = example(name);
        data["fields"]["account_sid"] = json!(OPERATOR);
        assert!(serde_json::from_value::<Revision>(data).is_err(), "{name}");
    }
    let mut person = employee("DEMO-E7");
    person["account_sid"] = json!(OPERATOR);
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(json!({"people":[person]}))),
    ]);
    assert!(matches!(
        api.prepare_revision(input("person")),
        Err(Error::ReviewRequired)
    ));
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
}
