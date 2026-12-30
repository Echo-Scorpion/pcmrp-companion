use super::revision_tests::sent;
use super::*;

fn change(archived: bool) -> Revision {
    let mut inputs: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/lifecycleExamples.json"
    ))
    .unwrap();
    let mut update = inputs["archive"].take();
    if !archived {
        update["fields"]["expected_version"] = json!("1");
        update["fields"]["archived"] = json!(false);
        update["fields"]["reason"] = json!("Practice bench is back in use.");
    }
    serde_json::from_value(update).unwrap()
}

fn page(archived: bool) -> Value {
    json!({"items":[{"procedure_id":"DEMO-GAUGE","revision":"2","version":if archived {"1"}else{"0"},
        "title":"Practice gauge","station":"Training","archived":archived,
        "decided_by":"account not exported","blockers":[]}],"next_offset":null})
}

#[test]
fn archive_lookup_requires_supervision_and_an_exact_single_current_status() {
    let (api, calls) = fixture(vec![
        Ok(grants(&["procedures"], &[])),
        Ok(supervisor("procedures")),
        Ok(envelope(page(true))),
        Ok(supervisor("procedures")),
        Ok(envelope(page(false))),
        Ok(supervisor("procedures")),
        Ok(envelope(page(false))),
    ]);
    assert!(matches!(api.archived_procedures("", 0), Err(Error::Denied)));
    let archived = api.archived_procedures("", 0).unwrap();
    assert_eq!(archived.items[0].version, "1");
    assert!(matches!(
        api.archived_procedures("DEMO", 0),
        Err(Error::InvalidReply)
    ));
    let entry = api.procedure_status("DEMO-GAUGE").unwrap();
    assert!(!entry.archived);
    let requests = sent(&calls);
    assert_eq!(requests[2].0, "/lean/sop-lifecycle");
    assert!(requests[2].2.get("search").is_none());
    assert_eq!(requests[4].2["search"], "DEMO");
    assert_eq!(requests[6].2["procedure_id"], "DEMO-GAUGE");
    assert!(requests.iter().all(|r| r.1.is_empty()));
}

#[test]
fn archive_and_restore_keep_lifecycle_version_distinct_from_approved_revision() {
    for archived in [true, false] {
        let next = if archived { "1" } else { "2" };
        let (api, calls) = fixture(vec![
            Ok(supervisor("procedures")),
            Ok(envelope(page(!archived))),
            Ok(supervisor("procedures")),
            Ok(receipt("recorded", next, "DEMO-GAUGE")),
        ]);
        let ready = api.prepare_revision(change(archived)).unwrap();
        assert_eq!(ready.before()["archived"], !archived);
        assert!(!ready.before().to_string().contains("account not exported"));
        assert_eq!(sent(&calls).len(), 2);
        assert_eq!(api.submit_reviewed_revision(&ready).unwrap().revision, next);
        let requests = sent(&calls);
        let (path, id, body) = &requests[3];
        assert_eq!(path, "/lean/sop-set-archived");
        assert_eq!(id, &ready.command_id().to_string());
        assert_eq!(body["revision"], "2");
        assert_eq!(body["expected_version"], if archived { "0" } else { "1" });
        assert_eq!(body["archived"], archived);
        assert!(body["reason"].is_string());
        assert!(body.get("content").is_none());
    }
}

#[test]
fn archive_rejects_unreviewed_records_blockers_and_changed_access_or_receipt() {
    for (path, value) in [
        ("/items/0/procedure_id", json!("OTHER")),
        ("/items/0/version", json!("3")),
        ("/items/0/revision", json!("1")),
        ("/items/0/archived", json!(true)),
        ("/items/0/blockers", json!(["Active lesson"])),
        ("/items", json!([])),
        ("/next_offset", json!(1)),
    ] {
        let mut data = page(false);
        *data.pointer_mut(path).unwrap() = value;
        let (api, calls) = fixture(vec![Ok(supervisor("procedures")), Ok(envelope(data))]);
        assert!(api.prepare_revision(change(true)).is_err());
        assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
    }
    for reason in [String::new(), " reason".to_string(), "n".repeat(161)] {
        let mut proposal = change(true);
        if let Revision::SetProcedureArchived(input) = &mut proposal {
            input.reason = reason;
        }
        let (api, _) = fixture(vec![]);
        assert!(matches!(
            api.prepare_revision(proposal),
            Err(Error::InvalidInput)
        ));
    }
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(page(false))),
        Ok(grants(&["procedures"], &[])),
        Ok(supervisor("procedures")),
        Ok(receipt("recorded", "2", "DEMO-GAUGE")),
    ]);
    let ready = api.prepare_revision(change(true)).unwrap();
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Denied)
    ));
    assert_eq!(sent(&calls).len(), 3);
    assert!(matches!(
        api.submit_reviewed_revision(&ready),
        Err(Error::Unconfirmed)
    ));
}
