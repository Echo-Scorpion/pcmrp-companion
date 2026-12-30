use super::*;
use std::time::Duration;

const NOTE: &str = "Confirm A&B + 20%?\nThank you.";
const REVIEW: &str = "50d0a31126c6515ef5426178f26f8083de68f9346e5669c19fbd7ca6cbacc8fb";

fn context() -> ServiceContext {
    ServiceContext {
        instance_id: "11111111-1111-4111-8111-111111111111".to_string(),
        actor_sid: "S-1-5-21-1-2-3-1001".to_string(),
    }
}
fn response(body: &Value) -> Value {
    json!({"status":200, "bodyBase64":STANDARD.encode(body.to_string())})
}
fn sample() -> Value {
    json!({"contract":"companion-v1","context":context(),"access":{"policy":{}}, "next_offset":null,
    "items":[{"version":"2",
      "card":{"card_id":"BIN-1","source_kind":"buy","retired":false,"source":"Workshop",
        "part_number":"CLIP-24","design":{"item_code":"C-24"},"refill":"20","stock_unit":"EA",
        "supplier":{"email":"prices@demo.invalid","cc":["desk@demo.invalid","day@demo.invalid"],"bcc":["private@demo.invalid"],"price":"19.95"}},
      "refill":{"state":"requested","event":"2","request":"1","requested_quantity":"20","placed_total":"12","remaining_quantity":"8","stock_unit":"EA"}
    }]})
}

#[test]
fn approved_card_rebuilds_exact_review_without_exposing_recipients() {
    let draft = card::checked(&sample(), "BIN-1", NOTE, REVIEW).unwrap();
    assert_eq!(draft.to, "prices@demo.invalid");
    assert_eq!(draft.cc.len(), 2);
    assert_eq!(draft.bcc, ["private@demo.invalid"]);
    assert!(draft.message.contains("Requested quantity · 8 EA"));
    assert!(draft.message.contains(NOTE));
    assert!(!draft.subject.contains('@') && !draft.message.contains('@'));
    assert!(!draft.message.contains("19.95"));
    assert!(draft.message.contains("purchase order"));
    let preview = draft.preview(Uuid::new_v4());
    assert_eq!(preview.as_object().unwrap().len(), 3);
    assert!(!preview.to_string().contains('@'));
}

#[test]
fn alternate_preset_keeps_each_recipient_private_and_is_bound_to_the_exact_review() {
    let mut page = sample();
    page["items"][0]["card"]["supplier"]["second_email"] = json!({
        "email":"second@demo.invalid","to_more":["extra@demo.invalid"],
        "cc":["shop@demo.invalid"],"bcc":["private2@demo.invalid"],
        "subject":"Check available packs","message":"Confirm freight."
    });
    let digest = "19146f86f29ec20f7cd5258dcd4629e447d7436ca53df71d0c939c47972f18a6";
    assert!(card::checked(&page, "BIN-1", NOTE, REVIEW).is_err());
    let draft = card::checked(&page, "BIN-1", NOTE, digest).unwrap();
    assert_eq!(draft.to, "second@demo.invalid");
    assert_eq!(draft.to_more, ["extra@demo.invalid"]);
    assert_eq!(draft.cc, ["shop@demo.invalid"]);
    assert_eq!(draft.bcc, ["private2@demo.invalid"]);
    assert_eq!(draft.subject, "Check available packs");
    assert!(draft.message.contains("Confirm freight."));
    assert!(draft.message.contains("purchase order"));
    assert!(!draft.preview(Uuid::new_v4()).to_string().contains('@'));
    for input in [
        json!("Changed"),
        json!("Bcc: desk"),
        json!("line\nbcc: vendor"),
        json!("hidden@demo.invalid"),
    ] {
        page["items"][0]["card"]["supplier"]["second_email"]["message"] = input;
        assert!(card::checked(&page, "BIN-1", NOTE, digest).is_err());
    }
}

#[test]
fn signed_access_must_match_the_enrollment_and_all_current_grants() {
    let body = json!({"contract":"companion-v1","context":context(),"role":"Operator",
        "permissions":{"purchasing":true,"prepare_purchases":true},
        "systems":{"enabled":["kanban"],"supervised":["kanban"]}});
    assert!(allowed(&response(&body), &context()));
    for path in [
        "/permissions/purchasing",
        "/permissions/prepare_purchases",
        "/context/actor_sid",
        "/context/instance_id",
        "/systems/enabled",
        "/systems/supervised",
        "/role",
        "/contract",
    ] {
        let mut invalid = body.clone();
        *invalid.pointer_mut(path).unwrap() = Value::Null;
        assert!(!allowed(&response(&invalid), &context()));
    }
    let mut failed = response(&body);
    failed["status"] = json!(403);
    assert!(!allowed(&failed, &context()));
    assert!(decode(&response(&sample()), &context()).is_ok());
    let mut wrong = sample();
    wrong["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-7");
    assert!(decode(&response(&wrong), &context()).is_err());
}

#[test]
fn rejects_stale_recipient_revision_order_or_balance_and_header_injection() {
    for (path, value) in [
        ("/access/policy", Value::Null),
        ("/items/0/version", json!("3")),
        ("/items/0/card/retired", json!(true)),
        ("/items/0/card/source_kind", json!("make")),
        ("/items/0/card/supplier/bcc/0", json!("other@demo.invalid")),
        ("/items/0/card/supplier/cc/0", json!("other@demo.invalid")),
        (
            "/items/0/card/supplier/email",
            json!("prices@demo.invalid\nBCC: hidden"),
        ),
        ("/items/0/refill/state", json!("reordered")),
        ("/items/0/refill/event", json!("4")),
        ("/items/0/refill/placed_total", json!("11")),
        ("/items/0/refill/remaining_quantity", json!("8.1")),
        ("/items/0/refill/stock_unit", json!("BOX")),
    ] {
        let mut data = sample();
        *data.pointer_mut(path).unwrap() = value;
        assert!(card::checked(&data, "BIN-1", NOTE, REVIEW).is_err());
    }
    let mut linked = sample();
    linked["items"][0]["refill"]["line"] = json!({"line_id":"1"});
    assert!(card::checked(&linked, "BIN-1", NOTE, REVIEW).is_err());
    for note in [
        "Bcc: hidden",
        "Hello\n\tTo: code",
        "Header\r\nSubject: new",
        "invisible\u{202e}",
        "private@demo.invalid",
    ] {
        assert!(!card::safe_note(note));
    }
}

#[test]
fn one_review_cannot_be_reopened_replayed_or_inherited() {
    let now = Instant::now();
    let stage = || Ticket::new(context(), "BIN-1".to_string(), REVIEW.to_string(), now);
    let mut slot = Some(stage());
    let id = slot.as_ref().unwrap().id;
    assert!(consume(&mut slot, id, &context(), now).is_ok());
    assert!(consume(&mut slot, id, &context(), now).is_err());
    let mut slot = Some(stage());
    let id = slot.as_ref().unwrap().id;
    let mut other = context();
    other.actor_sid.push('9');
    assert!(consume(&mut slot, id, &other, now).is_err());
    assert!(consume(&mut slot, id, &context(), now).is_err());
    let mut slot = Some(stage());
    let id = slot.as_ref().unwrap().id;
    assert!(consume(&mut slot, id, &context(), now + Duration::from_secs(601)).is_err());
    assert!(consume(&mut None, id, &context(), now).is_err());
}

#[test]
fn stale_display_cannot_consume_a_newer_review() {
    let now = Instant::now();
    let mut slot = Some(Ticket::new(
        context(),
        "BIN-1".to_owned(),
        REVIEW.to_owned(),
        now,
    ));
    let id = slot.as_ref().unwrap().id;
    assert!(consume(&mut slot, Uuid::new_v4(), &context(), now).is_err());
    assert!(consume(&mut slot, id, &context(), now).is_ok());
}

#[test]
fn caller_cannot_supply_addresses_external_commands_or_an_arbitrary_message() {
    for extra in ["to", "cc", "bcc", "body", "subject", "send", "path"] {
        let mut command = json!({"action":"review","card_id":"BIN-1","digest":REVIEW,"note":NOTE});
        command[extra] = json!("Injected");
        assert!(serde_json::from_value::<Command>(command).is_err());
    }
}
