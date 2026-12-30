//! Account help uses a separate anonymous request. Never translate a proof
//! result into a local credential or a new session.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum RequestCode {
    Join { email: String, display_name: String },
    Recover { email: String },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum UseCode {
    Join {
        email: String,
        code: String,
    },
    Activate {
        email: String,
        code: String,
        new_password: String,
    },
    Recover {
        email: String,
        code: String,
        new_password: String,
    },
}

pub(super) fn confirmation(
    path: &str,
    request: &Value,
    result: &Value,
) -> Result<Value, &'static str> {
    const INVALID: &str = "Invalid account help reply.";
    if result["contract"] != "companion-v1" || !result.as_object().is_some_and(|row| row.len() == 2)
    {
        return Err(INVALID);
    }
    let status = result["status"].as_str().ok_or(INVALID)?;
    match (path, request["action"].as_str(), status) {
        ("/auth/request-code", Some("recover" | "join"), "requested")
        | ("/auth/use-code", Some("recover" | "activate" | "join"), "invalid")
        | ("/auth/use-code", Some("join"), "waiting")
        | ("/auth/use-code", Some("activate"), "ready")
        | ("/auth/use-code", Some("recover"), "updated") => Ok(json!({"status":status})),
        _ => Err(INVALID),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use uuid::Uuid;

    #[test]
    fn confirmation_must_match_the_requested_step_and_return_only_the_outcome() {
        let change = json!({"action":"recover"});
        let result = json!({"contract":"companion-v1","status":"updated"});
        let path = "/auth/use-code";
        assert_eq!(
            confirmation(path, &change, &result),
            Ok(json!({"status":"updated"}))
        );
        for status in ["signed_in", "requested", "ready", "waiting", "verified"] {
            let wrong = json!({"contract":"companion-v1","status":status});
            assert!(confirmation(path, &change, &wrong).is_err());
        }
        let mut extra = result.clone();
        extra["token"] = json!("do not return");
        assert!(confirmation(path, &change, &extra).is_err());
        assert!(confirmation("/auth/request-code", &change, &result).is_err());
        assert!(
            serde_json::from_value::<UseCode>(json!({"action":"join","code":"private",
            "email":"learner@example.invalid","manage_users":true}))
            .is_err()
        );
    }

    #[test]
    fn inbox_help_never_stores_a_session_or_sends_an_employee_token() {
        let _owner = crate::employee::FIXTURE_OWNER.lock().unwrap();
        let (port, server) = crate::test_server::serve(2, |mut socket, request| {
            assert!(!request.to_ascii_lowercase().contains("x-companion-session"));
            let (headers, prefix) = request.split_once("\r\n\r\n").unwrap();
            let len = headers
                .lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(field, _)| field.eq_ignore_ascii_case("content-length"))
                .unwrap()
                .1
                .trim()
                .parse::<usize>()
                .unwrap();
            let mut bytes = prefix.as_bytes().to_vec();
            bytes.resize(len, 0);
            socket.read_exact(&mut bytes[prefix.len()..]).unwrap();
            let payload: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(payload["action"], "recover");
            assert_eq!(payload["email"], "employee@example.invalid");
            let status = if request.starts_with("POST /employee/auth/request-code ") {
                assert!(payload.get("new_password").is_none());
                "requested"
            } else {
                assert!(request.starts_with("POST /employee/auth/use-code "));
                assert_eq!(payload["new_password"], "practice-only-test");
                "updated"
            };
            let body = json!({"contract":"companion-v1","status":status}).to_string();
            write!(socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()).unwrap();
        });
        let instance = Uuid::new_v4();
        let client = crate::Client::service_fixture(port, instance);
        let email = "employee@example.invalid";
        let ask = client
            .employee_account(json!({"action":"request-code",
            "request":{"action":"recover","email":email}}))
            .unwrap();
        assert_eq!(ask, json!({"status":"requested"}));
        let redeem = client
            .employee_account(json!({"action":"use-code","request":{"action":"recover",
            "email":email,"code":"0".repeat(32),"new_password":"practice-only-test"}}))
            .unwrap();
        assert_eq!(redeem, json!({"status":"updated"}));
        server.join().unwrap();
        assert!(crate::employee::saved(instance).unwrap().is_none());
    }
}
