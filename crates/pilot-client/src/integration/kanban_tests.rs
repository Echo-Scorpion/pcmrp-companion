use super::revision_tests::sent;
use super::*;

const CARD: &str = "DEMO-BIN-07";

fn example(name: &str) -> Value {
    let examples: Value = serde_json::from_str(include_str!(
        "../../../../apps/aerial-book-builder/src/service/integrations/kanbanExamples.json"
    ))
    .unwrap();
    examples[name].clone()
}

fn buyer() -> Reply {
    envelope(
        json!({"systems":{"enabled":["kanban","procedures"],"supervised":["kanban"]},
        "permissions":{"purchasing":true}}),
    )
}

fn data() -> Value {
    let mut setup = example("create")["fields"]["changes"].clone();
    setup["supplier"] = setup
        .as_object_mut()
        .unwrap()
        .remove("replace_supplier")
        .unwrap();
    setup["card_id"] = json!(CARD);
    setup["part_number"] = json!("DEMO-CLIP");
    setup["stock_unit"] = json!("EA");
    setup["retired"] = json!(false);
    json!({"access":{"policy":{"approval_required":true},"revision":"1"},
        "items":[{"version":"1","card":setup,"has_supplier":true,"refill":null,"pending":false,
            "needs_label":true,"print_status":"due","changed_at":"2026-01-07T11:00:00+00:00",
            "origin":{"created_by":"River","created_at":"2026-01-06T10:00:00+00:00"}}],
        "total":1,"next_offset":null})
}

#[test]
fn authorized_catalog_search_and_exact_lookup_keep_use_supplier_dates_and_zero_padded_codes() {
    let (api, calls) = fixture(vec![
        Ok(grants(&["kanban"], &[])),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
    ]);
    assert!(matches!(api.card_configuration(CARD), Err(Error::Denied)));
    let filter: CardFilter = serde_json::from_value(json!({"part_description":"_%",
        "created_from":"2026-01-01","updated_to":"2026-01-30","created_by":"River",
        "sort":"supplier_part_number","direction":"desc","per_page":1}))
    .unwrap();
    let page = api.find_cards(&filter, 0).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].origin.created_by.as_deref(), Some("River"));
    let row = api.card_configuration(CARD).unwrap();
    assert_eq!(row.card.used_for.as_deref(), Some("Fixture assembly"));
    assert_eq!(
        row.card.design.unwrap().barcode.as_deref(),
        Some("CLIP-0007")
    );
    let terms = row.card.supplier.unwrap();
    assert_eq!(terms.carriage.as_deref(), Some("3.00"));
    assert_eq!(terms.email.as_deref(), Some("orders@example.invalid"));
    let requests = sent(&calls);
    assert_eq!(requests.len(), 5);
    assert_eq!(requests[1].2["include_purchasing"], true);
    assert_eq!(requests[2].0, "/lean/cards");
    assert_eq!(requests[2].2["catalog"]["part_description"], "_%");
    assert_eq!(requests[2].2["catalog"]["sort"], "supplier_part_number");
    assert_eq!(requests[2].2["summary_only"], true);
    assert_eq!(requests[4].2["card_ids"], json!([CARD]));
    assert_eq!(requests[4].2["summary_only"], false);
    assert!(requests.iter().all(|(_, id, _)| id.is_empty()));
}

fn operation(name: &str) -> Revision {
    serde_json::from_value(example(name)).unwrap()
}

#[test]
fn code128_edits_replace_only_the_old_symbol_and_keep_the_bin_choice_in_review() {
    let (api, calls) = fixture(vec![
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("kanban_submitted", "2", CARD)),
    ]);
    for design in [
        json!({"barcode":"A","code128":"B"}),
        json!({"code128":"é"}),
        json!({"code128":"X\nY"}),
        json!({"code128":"   "}),
        json!({"code128":"123456789012345678901"}),
    ] {
        let mut input = example("edit");
        input["fields"]["changes"] = json!({"design":design});
        assert!(matches!(
            api.prepare_revision(serde_json::from_value(input).unwrap()),
            Err(Error::InvalidInput)
        ));
    }
    assert!(sent(&calls).is_empty());
    let mut input = example("edit");
    input["fields"]["changes"] = json!({"design":{"code128":"BRKT/a-5.01","barcode_on_bins":true}});
    let plan = api
        .prepare_revision(serde_json::from_value(input).unwrap())
        .unwrap();
    assert_eq!(plan.before()["design"]["barcode"], "CLIP-0007");
    api.submit_reviewed_revision(&plan).unwrap();
    let writes = sent(&calls);
    let design = &writes.last().unwrap().2["rows"][0]["card"]["design"];
    assert!(design.get("barcode").is_none());
    assert_eq!(design["code128"], "BRKT/a-5.01");
    assert_eq!(design["barcode_on_bins"], true);
    assert_eq!(design["item_code"], "SUP-07");
}

#[test]
fn two_approved_procedure_ids_are_required_before_offering_a_second_printed_action() {
    let (api, calls) = fixture(vec![
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("kanban_submitted", "2", CARD)),
    ]);
    for primary in [Value::Null, json!("DEMO-PACK")] {
        let mut input = example("create");
        input["fields"]["changes"]["procedure_id"] = primary;
        input["fields"]["changes"]["second_procedure_id"] = json!("DEMO-PACK");
        input["fields"]["changes"]["design"]["qr_target"] = json!("procedure2");
        assert!(matches!(
            api.prepare_revision(serde_json::from_value(input).unwrap()),
            Err(Error::InvalidInput)
        ));
    }
    assert!(sent(&calls).is_empty());
    let mut input = example("edit");
    input["fields"]["changes"]["second_procedure_id"] = json!("DEMO-PACK");
    input["fields"]["changes"]["design"]["qr_target"] = json!("procedure2");
    let plan = api
        .prepare_revision(serde_json::from_value(input).unwrap())
        .unwrap();
    api.submit_reviewed_revision(&plan).unwrap();
    let writes = sent(&calls);
    let card = &writes.last().unwrap().2["rows"][0]["card"];
    assert_eq!(card["procedure_id"], "DEMO-CHECK");
    assert_eq!(card["second_procedure_id"], "DEMO-PACK");
    assert_eq!(card["design"]["qr_target"], "procedure2");
}

#[test]
fn reviewed_supplier_choices_keep_the_other_template_separate_and_never_send() {
    let (api, calls) = fixture(vec![
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("kanban_submitted", "2", CARD)),
    ]);
    let mut input = example("edit");
    let mut terms = example("create")["fields"]["changes"]["replace_supplier"].clone();
    terms["to_more"] = json!(["sales@example.invalid"]);
    terms["second_email"] = json!({"email":"west@example.invalid","to_more":["support@example.invalid"],"subject":"Pack size","message":"Confirm freight."});
    input["fields"]["changes"] =
        json!({"replace_supplier":terms,"design":{"qr_target":"supplier2"}});
    for edit in [
        json!({"email":"support@example.invalid"}),
        json!({"subject":"Price\nBcc: hidden"}),
        json!({"message":"hidden@example.invalid"}),
    ] {
        let mut invalid = input.clone();
        let copy = &mut invalid["fields"]["changes"]["replace_supplier"]["second_email"];
        copy.as_object_mut()
            .unwrap()
            .extend(edit.as_object().unwrap().clone());
        assert!(matches!(
            api.prepare_revision(serde_json::from_value(invalid).unwrap()),
            Err(Error::InvalidInput)
        ));
    }
    assert!(sent(&calls).is_empty());
    let plan = api
        .prepare_revision(serde_json::from_value(input).unwrap())
        .unwrap();
    api.submit_reviewed_revision(&plan).unwrap();
    let requests = sent(&calls);
    let row = &requests.last().unwrap().2["rows"][0]["card"];
    assert_eq!(row["design"]["qr_target"], "supplier2");
    assert_eq!(row["supplier"]["to_more"][0], "sales@example.invalid");
    assert_eq!(
        row["supplier"]["second_email"]["to_more"][0],
        "support@example.invalid"
    );
    assert_eq!(
        row["supplier"]["second_email"]["message"],
        "Confirm freight."
    );
}

#[test]
fn paper_choices_keep_approved_headings_and_reject_invisible_header_text() {
    let (api, calls) = fixture(vec![
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("kanban_submitted", "2", CARD)),
    ]);
    for invalid in [
        json!({"header_color":"#777777","header_text_color":"white"}),
        json!({"header_color":"red"}),
        json!({"print_language":"auto"}),
        json!({"custom_field_2":"x".repeat(26)}),
    ] {
        let mut input = example("edit");
        input["fields"]["changes"] = json!({"design":invalid});
        assert!(matches!(
            api.prepare_revision(serde_json::from_value(input).unwrap()),
            Err(Error::InvalidInput)
        ));
    }
    assert!(sent(&calls).is_empty());
    let mut input = example("edit");
    input["fields"]["changes"] = json!({"design":{
        "custom_field_1":"Jig 193","custom_field_2":"0012","print_language":"es",
        "header_color":"#CDEFBC","header_text_color":"black","headings":{"custom_1":"Fixture","custom_2":"Lot"}
    }});
    let plan = api
        .prepare_revision(serde_json::from_value(input).unwrap())
        .unwrap();
    api.submit_reviewed_revision(&plan).unwrap();
    let requests = sent(&calls);
    let design = &requests.last().unwrap().2["rows"][0]["card"]["design"];
    assert_eq!(design["print_language"], "es");
    assert_eq!(design["header_color"], "#CDEFBC");
    assert_eq!(design["header_text_color"], "black");
    assert_eq!(design["custom_field_2"], "0012");
    assert_eq!(design["headings"]["trigger"], "Order at");
    assert_eq!(design["headings"]["custom_1"], "Fixture");
}

#[test]
fn malformed_configuration_and_query_fields_never_start_a_request() {
    let (api, calls) = fixture(vec![]);
    for (path, value) in [
        (
            "/fields/changes/replace_supplier/links",
            json!(["https://me@example.invalid/order"]),
        ),
        (
            "/fields/changes/replace_supplier/links",
            json!(["file:///bin"]),
        ),
        (
            "/fields/changes/replace_supplier/email",
            json!("desk@example.invalid\r\nCc: copy@example.invalid"),
        ),
        ("/fields/changes/replace_supplier/price", json!("12.3456")),
        ("/fields/changes/replace_supplier/currency", json!("usd")),
        ("/fields/changes/lead_days", json!(3651)),
        ("/fields/changes/second_bin", json!("rack a")),
        ("/fields/changes/design/barcode", json!("lower")),
        ("/fields/changes/design/headings/refill", json!("ORDER AT")),
        ("/fields/changes/design/tags", json!(["Blue", "blue"])),
        ("/fields/changes/design/qr_target", json!("procedure")),
        ("/fields/changes/source_kind", json!("move")),
        ("/fields/changes/order_quantity", json!("0")),
        ("/fields/changes/order_unit", Value::Null),
        ("/fields/expected_policy", json!("0")),
    ] {
        let mut input = example("create");
        *input.pointer_mut(path).unwrap() = value;
        let change = serde_json::from_value(input).unwrap();
        assert!(
            matches!(api.prepare_revision(change), Err(Error::InvalidInput)),
            "{path}"
        );
    }
    for name in [
        "retired",
        "supplier",
        "command_id",
        "photo_url",
        "path",
        "actor_sid",
    ] {
        let mut input = example("edit");
        input["fields"]["changes"][name] = json!("hidden");
        assert!(serde_json::from_value::<Revision>(input).is_err());
    }
    for filter in [
        json!({"per_page":101}),
        json!({"part_description":" "}),
        json!({"created_from":"2026-04-02","created_to":"2026-04-01"}),
        json!({"updated_to":"2026-02-29"}),
    ] {
        let filter = serde_json::from_value(filter).unwrap();
        assert!(matches!(
            api.find_cards(&filter, 0),
            Err(Error::InvalidInput)
        ));
    }
    assert!(sent(&calls).is_empty());
}

#[test]
fn mismatched_scope_pending_or_open_cards_and_stale_versions_are_not_editable() {
    for (path, value, expected) in [
        ("/items/0/pending", json!(true), Error::Conflict),
        ("/items/0/version", json!("2"), Error::Conflict),
        (
            "/items/0/refill",
            json!({"state":"requested"}),
            Error::Conflict,
        ),
        (
            "/items/0/refill",
            json!({"state":"reordered"}),
            Error::Conflict,
        ),
        ("/items/0/card/card_id", json!("OTHER"), Error::InvalidReply),
        ("/items/0/card/retired", json!(true), Error::Conflict),
        ("/items/0/card/stock_unit", json!("PKG"), Error::Conflict),
        ("/items/0/card/part_number", json!("OTHER"), Error::Conflict),
        ("/items/0/has_supplier", json!(false), Error::InvalidReply),
        ("/items/0/card/supplier", Value::Null, Error::InvalidReply),
        (
            "/access/policy/approval_required",
            json!(false),
            Error::ReviewRequired,
        ),
        ("/access/revision", json!("2"), Error::Conflict),
        ("/next_offset", json!(1), Error::InvalidReply),
    ] {
        let mut page = data();
        *page.pointer_mut(path).unwrap() = value;
        let (api, calls) = fixture(vec![Ok(buyer()), Ok(envelope(page))]);
        assert_eq!(
            api.prepare_revision(operation("edit")).err(),
            Some(expected),
            "{path}"
        );
        assert!(sent(&calls).iter().all(|(_, id, _)| id.is_empty()));
    }
}

#[test]
fn redacted_cards_remain_readable_but_cannot_overwrite_supplier_terms_or_accept_unredacted_replies()
{
    let mut redacted = data();
    redacted["items"][0]["card"]
        .as_object_mut()
        .unwrap()
        .remove("supplier");
    let (api, calls) = fixture(vec![
        Ok(supervisor("kanban")),
        Ok(envelope(redacted.clone())),
        Ok(supervisor("kanban")),
        Ok(envelope(redacted)),
        Ok(supervisor("kanban")),
        Ok(envelope(data())),
        Ok(supervisor("kanban")),
    ]);
    let row = api.card_configuration(CARD).unwrap();
    assert!(row.has_supplier && row.card.supplier.is_none());
    assert_eq!(
        api.prepare_revision(operation("edit")).err(),
        Some(Error::Denied)
    );
    assert!(matches!(
        api.card_configuration(CARD),
        Err(Error::InvalidReply)
    ));
    assert_eq!(
        api.prepare_revision(operation("create")).err(),
        Some(Error::Denied)
    );
    assert!(sent(&calls).iter().all(|(_, id, _)| id.is_empty()));
}

#[test]
fn approval_rights_and_links_are_rechecked_even_after_a_lost_reply() {
    let no_link = envelope(
        json!({"systems":{"enabled":["kanban"],"supervised":["kanban"]},
        "permissions":{"purchasing":true}}),
    );
    let mut disabled = data();
    disabled["access"]["policy"]["approval_required"] = json!(false);
    let (api, calls) = fixture(vec![
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Err(Error::Unavailable),
        Ok(supervisor("kanban")),
        Ok(no_link),
        Ok(buyer()),
        Ok(envelope(disabled)),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("saved", "2", CARD)),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("kanban_submitted", "4", CARD)),
    ]);
    let proposed = api.prepare_revision(operation("edit")).unwrap();
    for expected in [
        Error::Unconfirmed,
        Error::Denied,
        Error::Denied,
        Error::ReviewRequired,
        Error::Unconfirmed,
    ] {
        assert_eq!(
            api.submit_reviewed_revision(&proposed).unwrap_err(),
            expected
        );
    }
    assert_eq!(
        api.submit_reviewed_revision(&proposed).unwrap().revision,
        "4"
    );
    let writes: Vec<_> = sent(&calls)
        .into_iter()
        .filter(|(_, id, _)| !id.is_empty())
        .collect();
    assert_eq!(writes.len(), 3);
    assert!(writes.iter().all(|item| item == &writes[0]));
}

#[test]
fn supplier_change_requires_a_deliberate_decision_for_both_the_old_price_and_item_code() {
    let (api, calls) = fixture(vec![
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(buyer()),
        Ok(envelope(data())),
        Ok(receipt("kanban_submitted", "5", CARD)),
    ]);
    let mut input = example("edit");
    input["fields"]["changes"] = json!({"source":"Other sample supplier"});
    for missing in [json!([]), json!(["supplier"])] {
        input["fields"]["changes"]["clear"] = missing;
        assert_eq!(
            api.prepare_revision(serde_json::from_value(input.clone()).unwrap())
                .err(),
            Some(Error::InvalidInput)
        );
    }
    input["fields"]["changes"]["clear"] = json!(["supplier", "item_code"]);
    let prepared = api
        .prepare_revision(serde_json::from_value(input).unwrap())
        .unwrap();
    api.submit_reviewed_revision(&prepared).unwrap();
    let requests = sent(&calls);
    let card = &requests.last().unwrap().2["rows"][0]["card"];
    assert!(card.get("supplier").is_none());
    assert!(card["design"].get("item_code").is_none());
    assert_eq!(card["design"]["barcode"], "CLIP-0007");
}

#[test]
fn create_edit_and_status_only_changes_stay_in_review_and_preserve_unmentioned_data() {
    let mut state = data();
    state["items"] = json!([]);
    state["total"] = json!(0);
    for (version, name) in ["create", "edit", "archive", "restore"].iter().enumerate() {
        let (api, calls) = fixture(vec![
            Ok(buyer()),
            Ok(envelope(state.clone())),
            Ok(buyer()),
            Ok(envelope(state.clone())),
            Ok(receipt("kanban_submitted", "12", CARD)),
        ]);
        let prepared = api.prepare_revision(operation(name)).unwrap();
        assert_eq!(sent(&calls).len(), 2);
        if version > 0 {
            assert_eq!(prepared.before()["supplier"]["price"], "12.50");
            assert_eq!(prepared.before()["photo"]["alt"], "Practice clip");
            assert!(prepared.before()["photo"].get("data").is_none());
        }
        assert_eq!(
            api.submit_reviewed_revision(&prepared).unwrap().revision,
            "12"
        );
        let sent = sent(&calls);
        assert!(sent[..4].iter().all(|item| item.1.is_empty()));
        let (path, id, body) = &sent[4];
        assert_eq!(path, "/lean/save-cards");
        assert_eq!(id, &prepared.command_id().to_string());
        assert_eq!(body["expected_policy"], "1");
        assert_eq!(body["rows"][0]["expected_version"], version.to_string());
        let card = &body["rows"][0]["card"];
        assert_eq!(card["card_id"], CARD);
        assert_eq!(card["used_for"], "Fixture assembly");
        assert_eq!(card["supplier"]["links"][0], "https://example.invalid/clip");
        assert_eq!(card["design"]["headings"]["refill"], "Refill");
        assert_eq!(card["retired"], version == 2);
        if version > 0 {
            assert_eq!(card["design"]["qr_target"], "procedure");
            assert_eq!(card["procedure_id"], "DEMO-CHECK");
            assert_eq!(card["lead_days"], 7);
            assert_eq!(card["design"]["barcode"], "CLIP-0008");
            assert_eq!(card["photo"]["data"],"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        }
        state = data();
        state["items"][0]["version"] = json!((version + 1).to_string());
        state["items"][0]["card"] = card.clone();
        state["items"][0]["card"]["photo"] = json!({"mime":"image/png","alt":"Practice clip",
            "data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="});
    }
}
