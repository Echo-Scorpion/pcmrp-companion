use super::*;
use serde_json::json;

const TICKET: &str = "0123456789ABCDEF0123456789ABCDEF";
const STAFF: &str = "https://staff.example.invalid:8443";

fn message(channel: &str, recipient: &str) -> Value {
    json!({
        "expected_context": {
            "instance_id":"11111111-1111-4111-8111-111111111111",
            "actor_sid":"S-1-5-21-1-2-3-1100"
        },
        "subject":"PERSONAL/112233AABBCC","version":"17","origin":STAFF,
        "ticket":TICKET, "channel":channel,"recipient":recipient
    })
}
fn approved(request: &Request) -> Value {
    json!({"contract":"companion-v1","context":request.expected_context,"origin":STAFF,
        "items":[{"subject":request.subject,"version":"17","expires_at":"2099-01-01T00:00:00Z",
            "active":true,"personal_verified":true}]})
}
fn wire(body: &Value) -> Value {
    json!({"status":200,"bodyBase64":STANDARD.encode(body.to_string())})
}

#[test]
fn prepare_exact_unsent_messages_for_registered_clients_only() {
    for (channel, recipient, prefix) in [
        (
            "email",
            "worker+two@example.invalid",
            "mailto:worker%2Btwo@example.invalid?subject=Training&body=",
        ),
        ("sms", "+12025550172", "sms:+12025550172?body="),
        (
            "whatsapp",
            "+12025550172",
            "whatsapp://send?phone=12025550172&text=",
        ),
    ] {
        let req = parse(message(channel, recipient)).unwrap();
        let query = req.query();
        assert_eq!(query["path"], "/lean/skills-passes");
        assert!(!query.to_string().contains(TICKET));
        assert!(!query.to_string().contains(recipient));
        let verify: Value = serde_json::from_str(query["body"].as_str().unwrap()).unwrap();
        assert_eq!(verify["subjects"], json!([req.subject]));
        assert_eq!(
            verify["verify_personal"],
            format!("{:x}", Sha256::digest(TICKET))
        );
        let uri = req.uri(&wire(&approved(&req))).unwrap();
        assert_eq!(uri,format!("{prefix}https%3A%2F%2Fstaff.example.invalid%3A8443%2Ftraining%2F%23personal%3D{TICKET}"));
        let answer = dispatch(&uri, |value| {
            assert_eq!(value, uri);
            true
        });
        assert_eq!(answer, json!({"opened":true}));
        assert_eq!(dispatch(&uri, |_| false), json!({"opened":false}));
    }
}

#[test]
fn reject_foreign_schemes_header_injection_and_ambiguous_recipients() {
    for (k, v) in [
        ("channel", "https"),
        ("origin", "https://staff.example.invalid/redirect"),
        ("origin", "https://staff.example.invalid@public.example"),
        ("origin", "https://staff.example.invalid?x"),
        ("origin", "http://staff.example.invalid"),
        ("recipient", "abc@example.invalid;joe@example.invalid"),
        ("recipient", "abc@example.invalid?cc=other@ex.com"),
        ("recipient", "abc%0d%0abcc@example.invalid"),
        ("recipient", "a\r\n@ex.com"),
        ("recipient", "a@-mail.invalid"),
        ("recipient", "a..b@ex.com"),
        ("ticket", "DEAD"),
        ("ticket", "0123456789abcdef0123456789abcdef"),
        ("subject", "STATION"),
        ("subject", "112233AABBCC"),
        ("version", "017"),
        ("version", "0"),
        ("message", "not supplied by renderer"),
    ] {
        let mut body = message("email", "tester@example.invalid");
        body[k] = json!(v);
        assert!(parse(body).is_err(), "{k}");
    }
    for bad in [
        "+01234567",
        "2025550172",
        "+1234",
        "+12025550172&body=evil",
        "+12025550172\n",
        "+1234567890123456",
    ] {
        assert!(parse(message("whatsapp", bad)).is_err());
        assert!(parse(message("sms", bad)).is_err());
    }
}

#[test]
fn reject_stale_access_missing_proof_and_another_assignment() {
    let req = parse(message("sms", "+12025550172")).unwrap();
    let ok = approved(&req);
    for (field, v) in [
        ("active", json!(false)),
        ("personal_unavailable", json!("account")),
        ("personal_verified", Value::Null),
        ("version", json!("18")),
        ("subject", json!("PERSONAL/112233AABBCE")),
        ("expires_at", json!("2020-01-01T00:00:00Z")),
    ] {
        let mut body = ok.clone();
        body["items"][0][field] = v;
        assert_eq!(req.uri(&wire(&body)), Err(DENIED));
    }
    for (field, v) in [
        ("context", Value::Null),
        ("contract", json!("different")),
        ("origin", json!("https://other.example")),
        ("items", json!([ok["items"][0], ok["items"][0]])),
    ] {
        let mut body = ok.clone();
        body[field] = v;
        assert_eq!(req.uri(&wire(&body)), Err(DENIED));
    }
    let mut denied = wire(&ok);
    denied["status"] = json!(403);
    assert_eq!(req.uri(&denied), Err(DENIED));
}
