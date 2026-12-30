use super::revision_tests::sent;
use super::*;

fn roster() -> Reply {
    envelope(
        json!({"people":[{"employee_id":"E1","employee":"Practice one","station":"Bench","shift":"Day","version":"2","archived":false},
        {"employee_id":"E2","employee":"Practice two","station":"Packing","shift":"Night","version":"1","archived":true}]}),
    )
}
fn card(id: &str) -> Reply {
    envelope(
        json!({"items":[{"card":{"card_id":id,"part_number":"P-1","area":"Assembly","bin":"B1",
        "stock_unit":"FT","trigger":"1","refill":"5"},"version":"4","needs_label":true}],"next_offset":null}),
    )
}
fn record() -> Value {
    json!({"procedure_id":"P1","title":"Gauge","station":"Bench","revision":"2","status":"reviewing",
        "changed_at":"2026-12-02T00:01:00Z","signoffs":2,"approvals":1,"requires_reverification":true})
}

#[test]
fn exact_lookup_and_profile_search_use_only_current_authorized_records() {
    let (api, calls) = fixture(vec![
        Ok(supervisor("skills")),
        Ok(roster()),
        Ok(supervisor("skills")),
        Ok(roster()),
        Ok(supervisor("skills")),
        Ok(roster()),
        Ok(grants(&["kanban"], &[])),
        Ok(card("A1")),
        Ok(grants(&["kanban"], &[])),
        Ok(card("A2")),
    ]);
    assert_eq!(api.profile("E1").unwrap().version, "2");
    assert!(matches!(api.profile("E3"), Err(Error::Conflict)));
    let results = api.find_profiles("pAcK", 0).unwrap();
    assert_eq!(results.items.len(), 1);
    assert!(results.items[0].archived);
    assert_eq!(api.card("A1").unwrap().card.stock_unit, "FT");
    assert!(matches!(api.card("A1"), Err(Error::InvalidReply)));
    assert_eq!(sent(&calls)[7].2["card_ids"], json!(["A1"]));
    assert_eq!(sent(&calls)[7].2["summary_only"], true);
    assert!(sent(&calls).iter().all(|r| r.1.is_empty()));
}

#[test]
fn pending_history_and_target_reads_are_scoped_and_never_become_approved_instructions() {
    let history = json!({"selected":record(),"history":[record()],"next_offset":20,"content":{"steps":[{"photo":"private"}]}});
    let skill = json!({"target":{"employee_id":"E1","skill_id":"S1","skill":"Gauge","level":3,
        "procedure_id":"P1","archived":true},"version":"2","level":1,"gaps":["level"]});
    let (api, calls) = fixture(vec![
        Ok(supervisor("procedures")),
        Ok(envelope(json!({"items":[record()],"next_offset":null}))),
        Ok(supervisor("procedures")),
        Ok(envelope(history)),
        Ok(supervisor("skills")),
        Ok(grants(&["skills", "procedures"], &["skills"])),
        Ok(envelope(json!({"targets":[skill],"history":["private"]}))),
        Ok(grants(&["skills", "procedures"], &["skills"])),
        Ok(envelope(json!({"targets":[skill]}))),
    ]);
    assert_eq!(
        api.pending_procedures("", 0).unwrap().items[0].status,
        "reviewing"
    );
    assert_eq!(sent(&calls)[1].2["show"], "pending");
    let changes = api.procedure_history("P1", 0).unwrap();
    assert_eq!(changes.items[0].approvals, 1);
    assert_eq!(changes.next_offset, Some(20));
    assert!(matches!(api.procedure_skills("P1"), Err(Error::Denied)));
    assert!(api.procedure_skills("P1").unwrap()[0].target.archived);
    assert_eq!(sent(&calls)[6].2["procedure_id"], "P1");
    assert!(matches!(
        api.procedure_skills("P2"),
        Err(Error::InvalidReply)
    ));
}

#[test]
fn lookup_guards_partial_access_substitution_and_invalid_filters() {
    let (api, calls) = fixture(vec![
        Ok(grants(&["skills"], &[])),
        Ok(grants(&["procedures"], &[])),
        Ok(grants(&["procedures"], &[])),
        Ok(grants(&[], &[])),
        Ok(supervisor("procedures")),
        Ok(envelope(
            json!({"selected":record(),"history":[record()],"next_offset":null}),
        )),
    ]);
    assert!(matches!(api.find_profiles("", 0), Err(Error::Denied)));
    assert!(matches!(api.pending_procedures("", 0), Err(Error::Denied)));
    assert!(matches!(api.procedure_history("P1", 0), Err(Error::Denied)));
    assert!(matches!(api.card("A1"), Err(Error::Denied)));
    assert!(matches!(
        api.procedure_history("P2", 0),
        Err(Error::InvalidReply)
    ));
    for bad in ["", "../F", "wrong"] {
        assert!(matches!(api.profile(bad), Err(Error::InvalidInput)));
        assert!(matches!(api.card(bad), Err(Error::InvalidInput)));
        assert!(matches!(
            api.procedure_skills(bad),
            Err(Error::InvalidInput)
        ));
    }
    assert_eq!(sent(&calls).len(), 6);
}
