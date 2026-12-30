use super::revision_tests::sent;
use super::*;

fn scope() -> ActivityQuery {
    ActivityQuery {
        procedure_id: Some("P1".into()),
        start_date: Some("2026-12-01".into()),
        end_date: Some("2026-12-31".into()),
    }
}
fn info() -> Value {
    json!({"start_date":"2026-12-01","end_date":"2026-12-31","now":"2026-12-31T06:00:00Z","audit_ready":true,
        "records":[{"record_id":"A1","procedure_id":"P1","revision":"3","title":"Practice","station":"Bench",
            "action":"run","recorded_at":"2026-12-04T00:05:00Z","failed":[1],"critical_failed":[1],"stopped":true,
            "actor":{"sid":"S-1-1","name":"S-1-1"},"assignee":{"sid":"S-1-2","name":"Lead"},
            "task_id":"T0000000000000001","due_on":"2026-12-03","resolved_at":"2026-12-10T16:00:00Z"}],
        "dates":[{"task_id":"T0000000000000001","procedure_id":"P1","revision":"3","title":"Practice",
            "station":"Bench","due_on":"2026-12-03","due_at":"2026-12-03T00:00:00Z","zone":"UTC",
            "worker":{"sid":"S-1-2","name":"Trainer"},"action":"failed","missed":false,"was_started":true,
            "failed_count":1,"resolved":true,"finished_at":null}]})
}

#[test]
fn procedure_activity_keeps_runs_feedback_and_scheduled_dates_distinct_and_hides_accounts() {
    let mut first = info();
    let mut feedback = first["records"][0].clone();
    feedback["record_id"] = json!("A2");
    feedback["action"] = json!("feedback");
    feedback["failed"] = json!([]);
    feedback["critical_failed"] = json!([]);
    feedback["stopped"] = json!(false);
    feedback["task_id"] = Value::Null;
    feedback["due_on"] = Value::Null;
    let mut read = feedback.clone();
    read["action"] = json!("read");
    read["record_id"] = json!("A3");
    first["records"]
        .as_array_mut()
        .unwrap()
        .extend([feedback, read]);
    first["next_page"] = json!({"source":"dates","offset":1});
    let mut second = info();
    second["records"] = json!([]);
    second["dates"][0]["due_on"] = json!("2026-12-04");
    second["dates"][0]["missed"] = json!(true);
    second["dates"][0]["failed_count"] = json!(0);
    second["dates"][0]["action"] = Value::Null;
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(first)),
        Ok(supervisor("procedures")),
        Ok(envelope(second)),
    ]);
    let data = api.procedure_activity(&scope(), None).unwrap();
    assert_eq!(data.records.len(), 3);
    assert_eq!(data.records[0].action, "run");
    assert_eq!(data.records[0].critical_failed, vec![1]);
    assert!(data.records[0].resolved_at.is_some());
    assert_eq!(data.records[1].action, "feedback");
    assert_eq!(data.records[2].action, "read");
    assert_eq!(data.dates.len(), 1);
    assert_eq!(data.dates[0].worker.name.as_deref(), Some("Trainer"));
    assert!(!serde_json::to_string(&data).unwrap().contains("S-1-"));
    let later = api
        .procedure_activity(&scope(), data.next_page.as_ref())
        .unwrap();
    assert!(later.dates[0].missed);
    assert!(later.next_page.is_none());
    let requests = sent(&calls);
    assert_eq!(
        requests[1].2["page"],
        json!({"source":"records","offset":0})
    );
    assert_eq!(requests[3].2["page"], json!({"source":"dates","offset":1}));
    for idx in [1, 3] {
        assert_eq!(requests[idx].2["start_date"], "2026-12-01");
        assert_eq!(requests[idx].2["procedure_id"], "P1");
        assert_eq!(requests[idx].0, "/lean/sop-insights");
        assert!(requests[idx].1.is_empty());
    }
}

#[test]
fn authority_dates_selectors_and_page_direction_are_checked_for_every_activity_request() {
    let mut invalid = scope();
    invalid.start_date = None;
    let (api, calls) = fixture(vec![Ok(grants(&["procedures"], &[]))]);
    assert!(matches!(
        api.procedure_activity(&invalid, None),
        Err(Error::InvalidInput)
    ));
    assert!(matches!(
        api.procedure_activity(&scope(), None),
        Err(Error::Denied)
    ));
    assert_eq!(sent(&calls).len(), 1);
    for (path, bad) in [
        ("/records/0/procedure_id", json!("P2")),
        ("/dates/0/procedure_id", json!("P2")),
        ("/records/0/action", json!("write")),
        ("/records/0/critical_failed", json!([3])),
        ("/start_date", json!("2026-11-30")),
        ("/next_page", json!({"source":"records","offset":0})),
    ] {
        let mut reply = info();
        reply["next_page"] = Value::Null;
        *reply.pointer_mut(path).unwrap() = bad;
        let (api, _) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(reply))]);
        assert!(
            matches!(
                api.procedure_activity(&scope(), None),
                Err(Error::InvalidReply)
            ),
            "{path}"
        );
    }
}

#[test]
fn all_history_and_audit_detail_filter_out_private_notes_and_require_every_selected_record() {
    let mut page = info();
    page["start_date"] = json!("2000-01-01");
    let mut detail = page.clone();
    detail["dates"] = json!([]);
    detail["records"][0]["audit"] = json!({"started_at":"2026-12-01T00:00:00Z","quantity":5,"planned_seconds":55,
        "passed":[2],"comment":"private note","resolution":"private note"});
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(page)),
        Ok(supervisor("procedures")),
        Ok(envelope(detail.clone())),
        Ok(supervisor("procedures")),
        Ok(envelope(detail)),
    ]);
    let all = ActivityQuery {
        procedure_id: None,
        start_date: None,
        end_date: None,
    };
    let summary = api.procedure_activity(&all, None).unwrap();
    assert_eq!(summary.records.len(), 1);
    assert_eq!(sent(&calls)[1].2["full_history"], true);
    let details = api.procedure_audit(&all, &["A1"]).unwrap();
    assert_eq!(details[0].audit.as_ref().unwrap().passed, vec![2]);
    assert!(!serde_json::to_string(&details)
        .unwrap()
        .contains("private note"));
    assert_eq!(sent(&calls)[3].2["audit_ids"], json!(["A1"]));
    assert!(sent(&calls)[3].2.get("page").is_none());
    assert!(matches!(
        api.procedure_audit(&all, &["A1", "A1"]),
        Err(Error::InvalidInput)
    ));
    assert!(matches!(
        api.procedure_audit(&all, &["A1", "A2"]),
        Err(Error::Conflict)
    ));
}
