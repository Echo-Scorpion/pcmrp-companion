use super::*;

fn sample(name: &str) -> Revision {
    let mut examples: BTreeMap<String, Revision> = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/revisionExamples.json"
    ))
    .unwrap();
    assert_eq!(examples.len(), 3);
    examples.remove(name).unwrap()
}

#[test]
fn retired_listing_requires_supervision_and_never_confuses_an_active_card_with_a_retired_one() {
    let mut retired = card_data();
    retired["items"][0]["card"]["retired"] = json!(true);
    retired["items"][0]["needs_label"] = json!(false);
    let mut active = retired.clone();
    active["items"][0]["card"]["retired"] = json!(false);
    let (api, calls) = fixture(vec![
        Ok(grants(&["kanban"], &[])),
        Ok(supervisor("kanban")),
        Ok(envelope(retired)),
        Ok(supervisor("kanban")),
        Ok(envelope(active)),
    ]);
    assert!(matches!(api.retired_cards("DEMO", 0), Err(Error::Denied)));
    let cards = api.retired_cards("DEMO", 0).unwrap();
    assert_eq!(cards.page.items[0].version, "2");
    assert!(cards.page.items[0].card.retired);
    assert!(matches!(
        api.retired_cards("DEMO", 0),
        Err(Error::InvalidReply)
    ));
    let requests = sent(&calls);
    assert_eq!(requests[2].2["show"], "retired");
    assert_eq!(requests[2].2["summary_only"], true);
}

#[test]
fn changing_retirement_or_archive_status_is_an_explicit_independent_review() {
    for (name, system, current, field, flag, old_key, old_value) in [
        (
            "profile",
            "skills",
            roster(),
            "/people/0/archived",
            "archived",
            "shift",
            json!("Day"),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/items/0/card/retired",
            "retired",
            "trigger",
            json!("2"),
        ),
    ] {
        for archived in [true, false] {
            let mut data = current.clone();
            *data.pointer_mut(field).unwrap() = json!(archived);
            let mut update = serde_json::to_value(sample(name)).unwrap();
            update["fields"][flag] = json!(!archived);
            let (api, _) = fixture(vec![
                Ok(supervisor(system)),
                Ok(envelope(data.clone())),
                Ok(supervisor(system)),
                Ok(envelope(data)),
            ]);
            assert!(matches!(
                api.prepare_revision(serde_json::from_value(update.clone()).unwrap()),
                Err(Error::InvalidInput)
            ));
            update["fields"][old_key] = old_value.clone();
            if name == "kanban" {
                update["fields"]["refill"] = json!("8");
            }
            let proposal = api
                .prepare_revision(serde_json::from_value(update).unwrap())
                .unwrap();
            assert_eq!(proposal.before()[flag], archived);
        }
    }
}

#[test]
fn all_edits_reject_a_changed_or_missing_approval_receipt() {
    for (name, system, data) in [
        ("profile", "skills", roster()),
        ("procedure", "procedures", approved()),
        ("kanban", "kanban", card_data()),
    ] {
        let mut responses = vec![
            Ok(supervisor(system)),
            Ok(envelope(data)),
            Ok(supervisor(system)),
        ];
        if name == "kanban" {
            responses.push(Ok(policy("3", true)));
        }
        responses.push(Ok(receipt("saved", "1", "DEMO-CHECK")));
        let (api, calls) = fixture(responses);
        let reviewed = api.prepare_revision(sample(name)).unwrap();
        assert!(matches!(
            api.submit_reviewed_revision(&reviewed),
            Err(Error::Unconfirmed)
        ));
        assert_eq!(
            sent(&calls)
                .iter()
                .filter(|(_, cmd, _)| !cmd.is_empty())
                .count(),
            1
        );
    }
}

#[test]
fn changed_policy_or_identity_stops_edit_before_submission() {
    for (review, policy_revision, expected) in [
        (true, "4", Error::Conflict),
        (false, "3", Error::ReviewRequired),
    ] {
        let (api, calls) = fixture(vec![
            Ok(supervisor("kanban")),
            Ok(envelope(card_data())),
            Ok(supervisor("kanban")),
            Ok(policy(policy_revision, review)),
        ]);
        let proposed = api.prepare_revision(sample("kanban")).unwrap();
        let (mut other, elsewhere) = fixture(vec![]);
        other.installation = [12; 32];
        assert!(matches!(
            other.submit_reviewed_revision(&proposed),
            Err(Error::Identity)
        ));
        assert!(sent(&elsewhere).is_empty());
        assert_eq!(
            api.submit_reviewed_revision(&proposed).unwrap_err(),
            expected
        );
        assert!(sent(&calls).iter().all(|(_, id, _)| id.is_empty()));
    }
}

pub(super) fn approved() -> Value {
    let current = json!({"procedure_id":"DEMO-CHECK","title":"Check fixture","station":"Bench","revision":"4","status":"approved"});
    json!({"selected":current,"current":current,"latest":current,"held":false,
        "approvers":[{"sid":"review-a","name":"Reviewer A"},{"sid":"review-b","name":"Reviewer B"}],
        "content":{"procedure_id":"DEMO-CHECK","language":"en","station":"Bench","title":"Check fixture",
            "revision_note":"Initial","folder":"Bench","signoffs":2,"tags":["Operations"],
            "requires_reverification":false,"translations":[],
            "steps":[{"title":"Marks","instruction":"Old instructions.","expected":"Old result.",
            "warning":"Practice fixture only.","critical":true,"instruction_marks":[],"expected_marks":[],
            "photo":null,"check":null},{"title":"Leave","instruction":"Leave in rack.","expected":"Returned."}]}})
}

fn roster() -> Value {
    json!({"people":[{"employee_id":"DEMO-E7","employee":"Practice operator","version":"1",
        "station":"Training bench","shift":"Day","account_sid":null,"active_access":false,
        "archived":false,"has_photo":true,"details":{"clock_number":"0018"}}]})
}

fn card_data() -> Value {
    json!({"items":[{"version":"2","pending":false,"refill":null,"has_supplier":false,
        "card":{"card_id":"DEMO-BIN","part_number":"DEMO-CLIP","source_kind":"move","source":"Stores",
            "area":"Training bench","stock_unit":"EA","bin":"Rack A","second_bin":"Rack B",
            "trigger":"2","refill":"8","retired":false,
            "design":{"tags":["Operations"]},"photo":{"data":"synthetic"}}}],
        "access":{"revision":"3","policy":{"approval_required":true}},"next_offset":null})
}

pub(super) fn sent(calls: &Calls) -> Vec<(String, String, Value)> {
    calls
        .lock()
        .unwrap()
        .iter()
        .map(|req| {
            (
                req.path.clone(),
                req.command_id.clone(),
                serde_json::from_str(&req.body).unwrap(),
            )
        })
        .collect()
}

#[test]
fn typed_step_edit_binds_current_release_and_keeps_reviewers_tags_checks_and_other_steps() {
    let original = approved();
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(original.clone())),
        Ok(supervisor("procedures")),
        Ok(receipt("draft", "5", "DEMO-CHECK")),
    ]);
    let proposal = api.prepare_revision(sample("procedure")).unwrap();
    assert_eq!(proposal.before()["instruction"], "Old instructions.");
    assert_eq!(proposal.before()["warning"], "Practice fixture only.");
    assert_eq!(sent(&calls).len(), 2);
    assert!(api.submit_reviewed_revision(&proposal).is_ok());
    let requests = sent(&calls);
    let (path, token, body) = &requests[3];
    assert_eq!(requests[1].0, "/lean/procedure");
    assert_eq!(requests[1].2["check_library_holds"], true);
    assert_eq!(path, "/lean/save-procedure");
    assert_eq!(token, &proposal.command_id().to_string());
    assert_eq!(body["expected_revision"], "4");
    assert_eq!(body["expected_status"], "approved");
    assert_eq!(body["expect_no_holds"], true);
    assert_eq!(body["approvers"], json!(["review-a", "review-b"]));
    let mut expected = original["content"].clone();
    let Revision::ReviseStep(input) = proposal.change() else {
        panic!()
    };
    expected["steps"][0]["instruction"] = json!(input.instruction);
    expected["steps"][0]["expected"] = json!(input.expected);
    expected["revision_note"] = json!(input.revision_note);
    expected["requires_reverification"] = json!(true);
    assert_eq!(body["content"], expected);
}

#[test]
fn unlinked_profile_retries_only_the_same_review_without_editing_portraits_details_or_access() {
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(envelope(roster())),
        Ok(supervisor("skills")),
        Err(Error::Unavailable),
        Ok(supervisor("skills")),
        Ok(receipt("saved", "2", "1 training record(s)")),
    ]);
    let proposal = api.prepare_revision(sample("profile")).unwrap();
    assert_eq!(proposal.before()["shift"], "Day");
    assert!(proposal.before().get("account_sid").is_none());
    assert!(matches!(
        api.submit_reviewed_revision(&proposal),
        Err(Error::Unconfirmed)
    ));
    assert!(api.submit_reviewed_revision(&proposal).is_ok());
    let requests = sent(&calls);
    assert_eq!(requests[3], requests[5]);
    assert_eq!(requests[3].0, "/lean/skills-people");
    assert_eq!(
        requests[3].2["people"],
        json!([{"employee_id":"DEMO-E7","expected_version":"1",
        "employee":"Practice operator","station":"Training bench","shift":"Night","archived":false}])
    );
}

#[test]
fn exact_card_edit_preserves_both_bins_design_and_photo_and_rechecks_live_review_policy() {
    let data = card_data();
    let (api, calls) = fixture(vec![
        Ok(supervisor("kanban")),
        Ok(envelope(data.clone())),
        Ok(supervisor("kanban")),
        Ok(policy("3", true)),
        Ok(receipt("kanban_submitted", "21", "DEMO-BIN")),
    ]);
    let proposal = api.prepare_revision(sample("kanban")).unwrap();
    assert_eq!(proposal.before()["refill"], "8");
    assert!(proposal.before().get("photo").is_none());
    assert!(api.submit_reviewed_revision(&proposal).is_ok());
    let requests = sent(&calls);
    assert_eq!(requests[1].2["summary_only"], false);
    assert_eq!(requests[1].2["show"], "all");
    let (path, _, body) = &requests[4];
    assert_eq!(path, "/lean/save-cards");
    assert_eq!(body["expected_policy"], "3");
    let mut expected = data["items"][0]["card"].clone();
    expected["trigger"] = json!("3");
    expected["refill"] = json!("12");
    assert_eq!(
        body["rows"],
        json!([{"expected_version":"2","card":expected}])
    );
}

#[test]
fn stale_incomplete_or_protected_edits_never_reach_a_write() {
    let cases = [
        (
            "procedure",
            "procedures",
            approved(),
            "/latest/revision",
            json!("5"),
        ),
        ("procedure", "procedures", approved(), "/held", json!(true)),
        (
            "procedure",
            "procedures",
            approved(),
            "/content/translations",
            json!([{"language":"es"}]),
        ),
        (
            "procedure",
            "procedures",
            approved(),
            "/content/steps/0/instruction_marks",
            json!([{"bold":true}]),
        ),
        (
            "profile",
            "skills",
            roster(),
            "/people/0/account_sid",
            json!("linked"),
        ),
        (
            "profile",
            "skills",
            roster(),
            "/people/0/version",
            json!("2"),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/items/0/version",
            json!("3"),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/items/0/has_supplier",
            json!(true),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/items/0/card/stock_unit",
            json!("FT"),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/items/0/pending",
            json!(true),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/items/0/refill",
            json!({"state":"requested"}),
        ),
        (
            "kanban",
            "kanban",
            card_data(),
            "/access/policy/approval_required",
            json!(false),
        ),
    ];
    for (example, system, data, key, value) in cases {
        let mut row = data;
        *row.pointer_mut(key).unwrap() = value;
        let (api, calls) = fixture(vec![Ok(supervisor(system)), Ok(envelope(row))]);
        assert!(
            api.prepare_revision(sample(example)).is_err(),
            "{example} accepted {key}"
        );
        assert!(sent(&calls)
            .iter()
            .all(|(_, command, _)| command.is_empty()));
    }
}

#[test]
fn each_revision_requires_live_supervision_and_rejects_caller_supplied_context() {
    for (name, system, data) in [
        ("profile", "skills", roster()),
        ("procedure", "procedures", approved()),
        ("kanban", "kanban", card_data()),
    ] {
        let (api, calls) = fixture(vec![
            Ok(supervisor(system)),
            Ok(envelope(data)),
            Ok(grants(&[system], &[])),
        ]);
        let candidate = api.prepare_revision(sample(name)).unwrap();
        assert!(matches!(
            api.submit_reviewed_revision(&candidate),
            Err(Error::Denied)
        ));
        assert!(sent(&calls)
            .iter()
            .all(|(_, command, _)| command.is_empty()));
        for key in [
            "account_sid",
            "expected_context",
            "path",
            "raw",
            "approve",
            "approvers",
            "force",
            "command_id",
        ] {
            let mut fields = serde_json::to_value(sample(name)).unwrap();
            fields["fields"][key] = json!("blocked");
            assert!(serde_json::from_value::<Revision>(fields).is_err());
        }
    }
}
