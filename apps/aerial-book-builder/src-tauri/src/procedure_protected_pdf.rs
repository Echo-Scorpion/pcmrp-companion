//! One-shot download. Only the service can produce a protected derivative.
use super::{signed_body, verified_bytes, ServiceContext, COPY_CHANGED, INVALID, UNAVAILABLE};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

const MAX_PROTECTED: usize = 9 * 1024 * 1024;

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Volume<'a> {
    pub(super) language: &'a str,
    pub(super) volume: i32,
}

#[derive(Serialize)]
pub(super) struct Source<'a> {
    pub(super) expected_context: &'a ServiceContext,
    pub(super) procedure_id: &'a str,
    pub(super) revision: &'a str,
    pub(super) expected_state: Value,
    pub(super) original_sha256: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) copy_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) file: Option<Volume<'a>>,
    #[serde(skip)]
    pub(super) pages: Option<usize>,
}

// Keep this value out of Debug, ordinary reads, generated names and command receipts.
pub(super) struct Password(String);

impl Password {
    pub(super) fn take(params: &mut Value) -> Result<Option<Self>, &'static str> {
        match params.as_object_mut().ok_or(INVALID)?.remove("password") {
            None => Ok(None),
            Some(Value::String(value))
                if (12..=64).contains(&value.len())
                    && value.trim() == value
                    && value.bytes().all(|b| (b' '..=b'~').contains(&b)) =>
            {
                Ok(Some(Self(value)))
            }
            _ => Err(INVALID),
        }
    }

    pub(super) fn request(self, source: &Source<'_>, path: &Path) -> Result<Value, &'static str> {
        if path.to_string_lossy().contains(&self.0) {
            return Err(INVALID);
        }
        #[derive(Serialize)]
        struct Body<'a> {
            #[serde(flatten)]
            source: &'a Source<'a>,
            password: String,
        }
        let mut request = json!({
            "method":"POST", "contract":"companion-v1", "path":"/lean/sop-protected-pdf",
            "commandId":"", "cursor":"", "contentType":"application/json"
        });
        request["body"] = Value::String(
            serde_json::to_string(&Body {
                source,
                password: self.0,
            })
            .map_err(|_| INVALID)?,
        );
        Ok(request)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply<'a> {
    contract: &'a str,
    context: ServiceContext,
    procedure_id: &'a str,
    revision: &'a str,
    copy_id: Option<&'a str>,
    #[serde(borrow)]
    file: Option<Volume<'a>>,
    original_sha256: &'a str,
    algorithm: &'a str,
    pages: usize,
    sha256: &'a str,
    size: usize,
    data: &'a str,
}

fn changed(reply: &Value) -> bool {
    reply["status"] == 409
        && reply["bodyBase64"]
            .as_str()
            .filter(|s| s.len() <= 2048)
            .and_then(|s| STANDARD.decode(s).ok())
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .is_some_and(|v| matches!(v["error"].as_str(), Some("stale_lean" | "sop_copy_changed")))
}

pub(super) fn verified(source: &Source<'_>, response: &Value) -> Result<Vec<u8>, &'static str> {
    if changed(response) {
        return Err(COPY_CHANGED);
    }
    let body = signed_body(response, MAX_PROTECTED)?;
    let reply: Reply<'_> = serde_json::from_slice(&body).map_err(|_| UNAVAILABLE)?;
    if reply.contract != "companion-v1"
        || reply.algorithm != "AES-256"
        || &reply.context != source.expected_context
        || reply.procedure_id != source.procedure_id
        || reply.revision != source.revision
        || reply.copy_id != source.copy_id
        || reply.file != source.file
        || reply.original_sha256 != source.original_sha256
        || reply.sha256 == source.original_sha256
        || !(1..=64).contains(&reply.pages)
        || source.pages.is_some_and(|pages| pages != reply.pages)
    {
        return Err(UNAVAILABLE);
    }
    let bytes = verified_bytes(reply.data, reply.size, reply.sha256, MAX_PROTECTED)?;
    // The service reopens and decrypts its own output. Also fail closed if the
    // expected pypdf encryption trailer or AES stream filter is absent in transit.
    let tail = &bytes[bytes.len().saturating_sub(4096)..];
    const TRAILER: &[u8] = b"/Encrypt ";
    const FILTER: &[u8] = b"/CFM /AESV3";
    if !tail.windows(TRAILER.len()).any(|w| w == TRAILER)
        || !bytes.windows(FILTER.len()).rev().any(|w| w == FILTER)
    {
        return Err(UNAVAILABLE);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::super::{SavedPdf, MAX_BYTES};
    use super::*;
    use sha2::{Digest, Sha256};

    // These are transport fixtures. Actual decryption and rendering are tested
    // against the service writer and an independent PDF.js reader.
    const FRAME: &[u8] = b"%PDF-1.7\n/CFM /AESV3\ntrailer\n<< /Encrypt 4 0 R >>\n%%EOF\n";
    const ID: &str = "PC0123456789ABCDEF0000000";

    fn request(approval: bool) -> Value {
        let mut params = json!({
            "expected_context":{"instance_id":"48bcde33-59d9-4829-8d7a-34d95d3801c6","actor_sid":"S-1-5-21-1-2-3-8"},
            "procedure_id":"INS-10","revision":"7",
            "password":"z".repeat(16)
        });
        if approval {
            params["expected_state"] = json!({"current":"8","held":false,"archived":false});
            params["approval"] = json!({"language":"es","volume":3,"pages":2,"size":750,
                "sha256":"d".repeat(64),"source_sha256":"e".repeat(64)});
        } else {
            params["expected_state"] =
                json!({"current":"7","status":"issued","version":"1","held":false,"replace":false});
            params["copy_id"] = json!(ID);
            params["sha256"] = json!("d".repeat(64));
        }
        params
    }

    fn reply(status: u16, body: &Value) -> Value {
        json!({"status":status,"bodyBase64":STANDARD.encode(body.to_string())})
    }

    fn answer(approval: bool, bytes: &[u8]) -> Value {
        let mut body = json!({
            "contract":"companion-v1","context":request(approval)["expected_context"],
            "procedure_id":"INS-10","revision":"7","original_sha256":"d".repeat(64),
            "algorithm":"AES-256","pages":2,"size":bytes.len(),
            "sha256":format!("{:x}", Sha256::digest(bytes)),"data":STANDARD.encode(bytes)
        });
        if approval {
            body["file"] = json!({"language":"es","volume":3});
        } else {
            body["copy_id"] = json!(ID);
        }
        body
    }

    #[test]
    fn password_only_enters_the_selected_read_after_the_picker() {
        for audit in [true, false] {
            let params = request(audit);
            let (save, password) = SavedPdf::parse(params.clone()).unwrap();
            assert!(!save.label().contains(&"z".repeat(16)));
            assert!(!save.read().to_string().contains("password"));
            let read: pcmrp_pilot_client::Request = serde_json::from_value(
                password
                    .unwrap()
                    .request(&save.source(), Path::new("copy.pdf"))
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(read.path, "/lean/sop-protected-pdf");
            assert_eq!(read.method, "POST");
            assert!(read.command_id.is_empty() && read.cursor.is_empty());
            let body: Value = serde_json::from_str(&read.body).unwrap();
            assert!(body["password"] == params["password"]);
            assert_eq!(body["original_sha256"], "d".repeat(64));
            assert_eq!(body["expected_state"], params["expected_state"]);
            assert_eq!(body["expected_context"], params["expected_context"]);
            assert_eq!(body.as_object().unwrap().len(), 7);
            if audit {
                assert_eq!(body["file"], json!({"language":"es","volume":3}));
            } else {
                assert_eq!(body["copy_id"], ID);
            }
            let mut ordinary = params;
            ordinary.as_object_mut().unwrap().remove("password");
            assert!(SavedPdf::parse(ordinary).unwrap().1.is_none());
        }
    }

    #[test]
    fn malformed_opt_in_never_falls_back_to_the_unprotected_route() {
        for bad in [
            Value::Null,
            json!(true),
            json!(""),
            json!("a".repeat(11)),
            json!("a".repeat(65)),
            json!(" ".repeat(14)),
            json!("ab\ncdefghijklm"),
            json!("á".repeat(14)),
        ] {
            let mut params = request(true);
            params["password"] = bad;
            assert!(SavedPdf::parse(params).is_err());
        }
        for field in ["html", "path", "data", "file", "protected"] {
            let mut params = request(false);
            params[field] = json!("x");
            assert!(SavedPdf::parse(params).is_err());
        }
        let (save, password) = SavedPdf::parse(request(false)).unwrap();
        assert!(password
            .unwrap()
            .request(
                &save.source(),
                Path::new(&format!("{}.pdf", "z".repeat(16)))
            )
            .is_err());
    }

    #[test]
    fn protected_reply_binds_the_approved_part_or_tracked_copy_and_fresh_digest() {
        for audit in [true, false] {
            let (save, _) = SavedPdf::parse(request(audit)).unwrap();
            let source = save.source();
            let body = answer(audit, FRAME);
            assert_eq!(verified(&source, &reply(200, &body)).unwrap(), FRAME);
            for (field, value) in [
                ("contract", json!("other")),
                ("procedure_id", json!("INS-20")),
                ("revision", json!("8")),
                ("original_sha256", json!("e".repeat(64))),
                ("sha256", json!("a".repeat(64))),
                ("algorithm", json!("AES-128")),
                ("data", json!("bad")),
                ("size", json!(MAX_PROTECTED + 1)),
                ("pages", json!(65)),
                ("copy_id", json!("P".repeat(25))),
                ("file", json!({"language":"es","volume":2})),
                ("unexpected", json!(1)),
            ] {
                let mut changed = body.clone();
                changed[field] = value;
                assert!(verified(&source, &reply(200, &changed)).is_err(), "{field}");
            }
            let mut changed = body.clone();
            changed["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-9");
            assert!(verified(&source, &reply(200, &changed)).is_err());
            if audit {
                let mut wrong_pages = body.clone();
                wrong_pages["pages"] = json!(3);
                assert!(verified(&source, &reply(200, &wrong_pages)).is_err());
            }
            for plain in [
                b"%PDF-1.7\n%%EOF".as_slice(),
                b"%PDF-1.7\n/Encrypt 4 0 R\n%%EOF",
            ] {
                assert!(verified(&source, &reply(200, &answer(audit, plain))).is_err());
            }
            assert_eq!(
                verified(&source, &reply(409, &json!({"error":"stale_lean"}))),
                Err(COPY_CHANGED)
            );
            assert_eq!(verified(&source, &reply(403, &body)), Err(UNAVAILABLE));
        }
    }

    #[test]
    fn only_the_protected_derivative_has_room_for_encryption_overhead() {
        let mut bytes = vec![b' '; MAX_PROTECTED];
        bytes[..5].copy_from_slice(b"%PDF-");
        bytes[MAX_PROTECTED - 5..].copy_from_slice(b"%%EOF");
        let data = STANDARD.encode(&bytes);
        let hash = format!("{:x}", Sha256::digest(&bytes));
        assert!(verified_bytes(&data, bytes.len(), &hash, MAX_BYTES).is_err());
        assert!(verified_bytes(&data, bytes.len() + 1, &hash, MAX_PROTECTED).is_err());
        assert_eq!(
            verified_bytes(&data, bytes.len(), &hash, MAX_PROTECTED)
                .unwrap()
                .len(),
            MAX_PROTECTED
        );
    }
}
