use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};

const PDF: &[u8] = b"%PDF-1.7\napproved fixture\n%%EOF\n";

fn request() -> Value {
    json!({
        "expected_context":{"instance_id":"48bcde33-59d9-4829-8d7a-34d95d3801c6","actor_sid":"S-1-5-21-1-2-3-8"},
        "procedure_id":"INS-1", "revision":"4",
        "expected_state":{"current":"6","held":false,"archived":false},
        "approval":{"language":"es-MX","volume":2,"pages":1,"size":PDF.len(),
            "sha256":format!("{:x}",Sha256::digest(PDF)), "source_sha256":"6".repeat(64)}
    })
}

fn response(raw: &Value) -> Value {
    json!({
        "contract":"companion-v1","context":raw["expected_context"], "procedure_id":raw["procedure_id"],
        "revision":raw["revision"],"state":raw["expected_state"],"items":[raw["approval"]],
        "approved_at":"2026-12-20T12:34:00Z", "approved_by":"Sam", "previous_revision":"2",
        "next_revision":"6"
    })
}

fn reply(body: &Value) -> Value {
    json!({"status":200,"bodyBase64":STANDARD.encode(body.to_string())})
}

#[test]
fn approval_picker_restricts_fields_and_never_accepts_a_filename_or_content() {
    for (field, value) in [
        ("path", "C:/demo.pdf"),
        ("copy_id", "P0123456789ABCDEF00000000"),
        ("data", "JVBERi0="),
        ("procedure_id", "../INS-10"),
        ("revision", "004"),
    ] {
        let mut raw = request();
        raw[field] = json!(value);
        assert!(Save::parse(raw).is_err(), "{field}");
    }
    for (field, value) in [
        ("language", json!("../es")),
        ("language", json!("en-us")),
        ("volume", json!(0)),
        ("volume", json!(2_147_483_648u64)),
        ("pages", json!(65)),
        ("size", json!(MAX_BYTES + 1)),
        ("source_sha256", json!("deadbeef")),
        ("sha256", json!("A".repeat(64))),
        ("data", json!(STANDARD.encode(PDF))),
    ] {
        let mut raw = request();
        raw["approval"][field] = value;
        assert!(Save::parse(raw).is_err(), "{field}");
    }
    let mut raw = request();
    raw["expected_state"]["current"] = Value::Null;
    assert!(Save::parse(raw).is_err());
    let saved = Save::parse(request()).unwrap();
    assert_eq!(saved.label(), "INS-1 revision 4 es-MX audit part 2");
    for content in [false, true] {
        let read: pcmrp_pilot_client::Request =
            serde_json::from_value(saved.read(content)).unwrap();
        assert_eq!(read.method, "POST");
        assert_eq!(read.path, "/lean/sop-approval-pdfs");
        assert!(read.command_id.is_empty());
        let mut expected = json!({"expected_context":request()["expected_context"],"procedure_id":"INS-1","revision":"4"});
        if content {
            expected["file"] = json!({"language":"es-MX","volume":2});
        }
        assert_eq!(serde_json::from_str::<Value>(&read.body).unwrap(), expected);
    }
}

#[test]
fn approval_listing_and_save_bind_the_reviewed_record_and_fresh_authorization() {
    let raw = request();
    let saved = Save::parse(raw.clone()).unwrap();
    let mut body = response(&raw);
    let mut first = raw["approval"].clone();
    first["volume"] = json!(1);
    body["items"].as_array_mut().unwrap().insert(0, first);
    assert!(saved.verified(&reply(&body), false).unwrap().is_empty());
    assert!(saved.verified(&reply(&body), true).is_err());
    body["data"] = json!(STANDARD.encode(PDF));
    assert!(saved.verified(&reply(&body), true).is_err());
    body["items"].as_array_mut().unwrap().remove(0);
    assert!(saved.verified(&reply(&body), false).is_err());
    assert_eq!(saved.verified(&reply(&body), true).unwrap(), PDF);
    let mut denied = reply(&body);
    denied["status"] = json!(403);
    assert!(saved.verified(&denied, true).is_err());
    for (field, value) in [
        ("revision", json!("6")),
        ("procedure_id", json!("INS-3")),
        ("contract", json!("v2")),
        (
            "data",
            json!(STANDARD.encode(b"%PDF-1.7\nreplaced fixture\n%%EOF\n")),
        ),
    ] {
        let mut changed = body.clone();
        changed[field] = value;
        assert!(saved.verified(&reply(&changed), true).is_err(), "{field}");
    }
    for (field, value) in [
        ("language", json!("es")),
        ("volume", json!(1)),
        ("pages", json!(2)),
        ("size", json!(PDF.len() + 1)),
        ("source_sha256", json!("7".repeat(64))),
        ("sha256", json!("7".repeat(64))),
    ] {
        let mut changed = body.clone();
        changed["items"][0][field] = value;
        assert!(saved.verified(&reply(&changed), true).is_err(), "{field}");
    }
    let mut wrong = body.clone();
    wrong["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-9");
    assert!(saved.verified(&reply(&wrong), true).is_err());
    for (field, value) in [
        ("held", json!(true)),
        ("current", json!("7")),
        ("archived", json!(true)),
    ] {
        let mut changed = body.clone();
        changed["state"][field] = value;
        assert_eq!(saved.verified(&reply(&changed), true), Err(COPY_CHANGED));
        changed.as_object_mut().unwrap().remove("data");
        assert_eq!(saved.verified(&reply(&changed), false), Err(COPY_CHANGED));
    }
    let mut archived = raw;
    archived["expected_state"] = json!({"held":false,"current":null,"archived":true});
    let saved = Save::parse(archived.clone()).unwrap();
    body["state"] = archived["expected_state"].clone();
    assert_eq!(saved.verified(&reply(&body), true).unwrap(), PDF);
}
