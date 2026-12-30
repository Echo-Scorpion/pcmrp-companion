use super::revision_tests::sent;
use super::*;

fn example(name: &str) -> Value {
    let examples: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/courseExamples.json"
    ))
    .unwrap();
    examples[name].clone()
}
fn input(name: &str) -> Revision {
    serde_json::from_value(example(name)).unwrap()
}

fn catalog(revision: &str, archived: bool) -> Value {
    let mut course = example("create")["fields"].take();
    course["archived"] = json!(archived);
    course["levels"] = json!(["Observing", "Assisted", "Independent", "Trainer"]);
    json!({
        "today":"2030-03-02",
        "catalog":[{"course_id":course["course_id"],"revision":revision,"title":course["title"],
        "archived":archived,"minutes":12,"items":2,"assignments":3,"completed":2,"waiting":0,
        "done":4,"assigned_items":6,"skill_ids":["DEMO-ALIGN","DEMO-COLOUR"]}],
        "selected":{"revision":revision,"course":course},
        "skills":[{"employee":"Secret profile"}]
    })
}

fn preview() -> Value {
    let targets:Vec<_> = [("DEMO-ALIGN","Mark alignment",2),("DEMO-COLOUR","Mark colour",1)]
        .into_iter().map(|(id,skill,level)|json!({
        "target":{"employee_id":"DEMO-E7","employee":"Example learner","station":"Bench","shift":"Day",
        "skill_id":id,"skill":skill,"level":level,"due_on":"2030-03-12","archived":false},
        "previous_level":1,"previous_due_on":"2030-03-10","achieved_level":0,"expires_on":null,"version":"1"
    })).collect();
    json!({"today":"2030-03-02","preview":"c".repeat(64),"targets":targets,"problems":[]})
}

#[test]
fn course_catalog_and_training_items_keep_employee_details_and_quiz_answers_private() {
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(catalog("1", false))),
        Ok(supervisor("skills")),
        Ok(envelope(catalog("1", false))),
        Ok(supervisor("skills")),
        Ok(envelope(json!({"training_items":[{
            "skill_id":"DEMO-COLOUR","skill":"Mark colour","matrix_id":"M1","active_targets":0
        }],"people":[{"employee":"Secret profile"}],"items":[],"next_offset":40}))),
    ]);
    assert_eq!(api.courses().unwrap()[0].completed, 2);
    let edition = api.course("DEMO-INSPECT").unwrap();
    assert_eq!(edition.revision, "1");
    assert_eq!(edition.course.sections[0].items[1].skill_id, "DEMO-COLOUR");
    assert_eq!(edition.course.sections[0].items[1].question_count, 1);
    let result = serde_json::to_string(&edition).unwrap();
    for hidden in ["Secret profile", "questions", "correct", "The blue pair"] {
        assert!(!result.contains(hidden));
    }
    let page = api.training_items("Mark", 20).unwrap();
    assert_eq!(page.next_offset, Some(40));
    assert_eq!(page.items[0].matrix_id.as_deref(), Some("M1"));
    assert_eq!(page.items[0].active_targets, 0);
    let requests = sent(&calls);
    assert_eq!(requests[3].2["course_id"], "DEMO-INSPECT");
    assert_eq!(requests[5].0, "/lean/skills-matrices");
    assert_eq!(requests[5].2["training_items"], true);
    assert_eq!(requests[5].2["offset"], 20);
    assert!(requests.iter().all(|row| row.1.is_empty()));
}

#[test]
fn reviewed_course_examples_keep_approved_settings_and_retain_old_revisions() {
    for (action, version, expected) in [
        ("create", "0", "1"),
        ("edit", "1", "2"),
        ("archive", "2", "3"),
    ] {
        let mut current = catalog(version, false);
        if action == "create" {
            current = json!({"catalog":[]});
        }
        let (api, calls) = fixture(vec![
            Ok(supervisor("skills")),
            Ok(envelope(current)),
            Ok(supervisor("skills")),
            Ok(receipt("saved", expected, "DEMO-INSPECT")),
        ]);
        let ready = api.prepare_revision(input(action)).unwrap();
        assert!(!ready.before().to_string().contains("correct"));
        assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
        let receipt = api.submit_reviewed_revision(&ready).unwrap();
        assert_eq!(receipt.revision, expected);
        let requests = sent(&calls);
        let (path, id, body) = requests.last().unwrap();
        assert_eq!(path, "/lean/skills-course");
        assert_eq!(id, &ready.command_id().to_string());
        assert_eq!(body["expected_version"], version);
        let course = &body["course"];
        assert_eq!(course["show_failures"], false);
        assert_eq!(course["retries"], 1);
        assert_eq!(
            course["sections"][0]["items"][1]["questions"][0]["correct"],
            0
        );
        if action == "edit" {
            assert_eq!(course["minutes"], 15);
            assert_eq!(
                course["sections"][0]["items"][0]["material"],
                example("edit")["fields"]["materials"][0]["material"]
            );
        }
        if action == "archive" {
            assert_eq!(*course, catalog("2", true)["selected"]["course"]);
        }
    }
}

#[test]
fn course_edits_require_exact_active_revision_and_protected_materials_stay_in_companion() {
    let mut manual = catalog("1", false);
    manual["selected"]["course"]["sections"][0]["items"][0]["manual"] =
        json!({"document_id":"REF"});
    let mut wrong = catalog("1", false);
    wrong["selected"]["course"]["course_id"] = json!("OTHER");
    for (action, item, error) in [
        ("create", catalog("2", false), Error::Conflict),
        ("edit", catalog("2", false), Error::Conflict),
        ("edit", catalog("1", true), Error::Conflict),
        ("archive", catalog("2", true), Error::Conflict),
        ("edit", manual, Error::ReviewRequired),
        ("edit", wrong, Error::InvalidReply),
        ("assign", catalog("2", true), Error::Conflict),
    ] {
        let (api, calls) = fixture(vec![Ok(supervisor("skills")), Ok(envelope(item))]);
        assert!(matches!(api.prepare_revision(input(action)),Err(e) if e==error));
        assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    }
    let mut restore = example("archive");
    restore["fields"]["archived"] = json!(false);
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(catalog("2", true))),
        Ok(supervisor("skills")),
        Ok(receipt("saved", "3", "DEMO-INSPECT")),
    ]);
    let ready = api
        .prepare_revision(serde_json::from_value(restore).unwrap())
        .unwrap();
    api.submit_reviewed_revision(&ready).unwrap();
    assert_eq!(
        sent(&calls)[3].2["course"],
        catalog("2", false)["selected"]["course"]
    );
}

#[test]
fn assignment_review_binds_real_targets_and_replays_only_the_unchanged_signed_preview() {
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(catalog("2", false))),
        Ok(envelope(preview())),
        Ok(supervisor("skills")),
        Err(Error::Unavailable),
        Ok(supervisor("skills")),
        Ok(receipt("saved", "2", "AB1034CDEF99")),
    ]);
    let ready = api.prepare_revision(input("assign")).unwrap();
    let public = ready.before().to_string();
    for hidden in ["correct", "profile", "preview", &"c".repeat(64)] {
        assert!(!public.contains(hidden));
    }
    assert_eq!(
        ready.before()["targets"][0]["target"]["employee"],
        "Example learner"
    );
    assert_eq!(
        ready.before()["targets"][1]["previous_due_on"],
        "2030-03-10"
    );
    assert_eq!(sent(&calls)[2].0, "/lean/skills-plan");
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Unconfirmed)
    ));
    assert_eq!(
        api.submit_reviewed_revision(&ready).unwrap().reference,
        "AB1034CDEF99"
    );
    let requests = sent(&calls);
    assert_eq!(requests[4], requests[6]);
    assert_eq!(requests[4].0, "/lean/skills-assign");
    assert_eq!(requests[4].2["preview"], preview()["preview"]);
    let mut body = requests[4].2.clone();
    body.as_object_mut().unwrap().remove("preview");
    assert_eq!(body, requests[2].2);
}

#[test]
fn assignment_rejects_changed_or_incomplete_targets_and_never_replaces_individual_plans() {
    for (path, value) in [
        ("/preview", json!("invalid")),
        ("/problems", json!(["Needs a sign-in"])),
        ("/targets", json!([])),
        ("/targets/0/target/skill_id", json!("DEMO-COLOUR")),
        ("/targets/1/target/employee_id", json!("OTHER")),
        ("/targets/1/target/level", json!(4)),
        ("/targets/0/target/due_on", json!("2030-03-09")),
        ("/targets/0/target/archived", json!(true)),
        ("/today", json!("2030-03-13")),
        ("/targets/0/previous_planned_on", json!("2030-03-10")),
    ] {
        let mut proposal = preview();
        if path.ends_with("previous_planned_on") {
            proposal["targets"][0]["previous_planned_on"] = value;
        } else {
            *proposal.pointer_mut(path).unwrap() = value;
        }
        let (api, calls) = fixture(vec![
            Ok(supervisor("skills")),
            Ok(envelope(catalog("2", false))),
            Ok(envelope(proposal)),
        ]);
        assert!(api.prepare_revision(input("assign")).is_err(), "{path}");
        assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    }
}

#[test]
fn skills_operations_require_live_supervision_and_valid_course_and_assignment_inputs() {
    for name in ["create", "edit", "archive", "assign"] {
        let (api, calls) = fixture(vec![Ok(grants(&["skills"], &[]))]);
        assert!(matches!(
            api.prepare_revision(input(name)),
            Err(Error::Denied)
        ));
        assert_eq!(sent(&calls).len(), 1);
        let mut raw = example(name);
        raw["fields"]["preview"] = json!("b".repeat(64));
        assert!(serde_json::from_value::<Revision>(raw).is_err());
    }
    for (name, path, value) in [
        (
            "create",
            "/fields/sections/0/items/1/questions/0/correct",
            json!(2),
        ),
        (
            "create",
            "/fields/sections/0/items/1/questions/0/choices/0",
            json!("the orange  PAIR"),
        ),
        (
            "create",
            "/fields/sections/0/items/0/skill_id",
            json!("DEMO-COLOUR"),
        ),
        ("edit", "/fields/expected_version", json!("0")),
        ("edit", "/fields/materials/0/material", json!("  ")),
        ("assign", "/fields/planned_on", json!("2030-03-14")),
        ("assign", "/fields/due_on", json!("2030-02-29")),
        ("assign", "/fields/employees", json!(["E7", "E7"])),
    ] {
        let mut raw = example(name);
        *raw.pointer_mut(path).unwrap() = value;
        let (api, _) = fixture(vec![]);
        assert!(matches!(
            api.prepare_revision(serde_json::from_value(raw).unwrap()),
            Err(Error::InvalidInput)
        ));
    }
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(catalog("2", false))),
        Ok(envelope(preview())),
        Ok(grants(&["skills"], &[])),
        Ok(supervisor("skills")),
        Ok(receipt("saved", "2", "1 target")),
    ]);
    let ready = api.prepare_revision(input("assign")).unwrap();
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Denied)
    ));
    assert_eq!(sent(&calls).len(), 4);
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Unconfirmed)
    ));
}

#[test]
fn course_directory_uses_inclusive_utc_dates_and_excludes_archived_entries() {
    let mut current = catalog("2", false);
    let mut row = current["catalog"][0].clone();
    row["created_at"] = json!("2030-03-02T09:00:00+00:00");
    row["updated_at"] = json!("2030-03-03T23:59:59+00:00");
    let mut archived = row.clone();
    archived["course_id"] = json!("OLD");
    archived["archived"] = json!(true);
    let mut recent = row.clone();
    recent["course_id"] = json!("NEW");
    recent["updated_at"] = json!("2030-03-04T00:00:00+00:00");
    current["catalog"] = json!([row, archived, recent]);
    let (api, calls) = fixture(vec![Ok(supervisor("skills")), Ok(envelope(current))]);
    let query: CourseFilter =
        serde_json::from_value(json!({"title":"INSPECTION","updated_to":"2030-03-03",
      "created_from":"2030-03-02","skill_id":"DEMO-COLOUR","sort":"updated","descending":true}))
        .unwrap();
    let page = api.course_directory(&query).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].course_id, "DEMO-INSPECT");
    assert_eq!(sent(&calls)[1].2["include_dates"], true);
}

#[test]
fn section_edit_preserves_other_lessons_and_grading_unless_the_sections_are_explicitly_replaced() {
    for replace in [false, true] {
        let mut requested = super::skills_registry_tests::example("sections");
        requested["fields"]["replace_sections"] = json!(replace);
        let (api, calls) = fixture(vec![
            Ok(supervisor("skills")),
            Ok(envelope(catalog("2", false))),
            Ok(supervisor("skills")),
            Ok(receipt("saved", "3", "DEMO-INSPECT")),
        ]);
        let prepared = api
            .prepare_revision(serde_json::from_value(requested).unwrap())
            .unwrap();
        assert!(!prepared.before().to_string().contains("correct"));
        api.submit_reviewed_revision(&prepared).unwrap();
        let submitted = sent(&calls);
        let (path, _, body) = &submitted[3];
        assert_eq!(path, "/lean/skills-course");
        assert_eq!(body["expected_version"], "2");
        let course = &body["course"];
        assert_eq!(course["retries"], 1);
        assert_eq!(course["require_signature"], true);
        let items = course["sections"][0]["items"].as_array().unwrap();
        assert_eq!(items.len(), if replace { 1 } else { 3 });
        assert_eq!(items.last().unwrap()["skill_id"], "DEMO-SIZE");
        if !replace {
            assert_eq!(items[1]["questions"][0]["correct"], 0);
        }
    }
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(catalog("3", false))),
    ]);
    let request = super::skills_registry_tests::example("sections");
    assert!(matches!(
        api.prepare_revision(serde_json::from_value(request).unwrap()),
        Err(Error::Conflict)
    ));
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
}

#[test]
fn linked_courses_recheck_procedures_before_saving() {
    let mut raw = example("create");
    let step = &mut raw["fields"]["sections"][0]["items"][0];
    step["procedure_id"] = json!("PROC");
    step["procedure_revision"] = json!("7");
    let (api, calls) = fixture(vec![
        Ok(grants(&["skills", "procedures"], &["skills"])),
        Ok(envelope(json!({"catalog":[]}))),
        Ok(supervisor("skills")),
    ]);
    let ready = api
        .prepare_revision(serde_json::from_value(raw).unwrap())
        .unwrap();
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Denied)
    ));
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
}
