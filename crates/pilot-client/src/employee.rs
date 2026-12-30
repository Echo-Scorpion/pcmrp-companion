mod company;
mod help;

use crate::{Client, Request};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{ptr::null_mut, sync::Mutex};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_NOT_FOUND},
    Security::Credentials::{
        CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    },
};

const STORAGE_ERROR: &str = "Windows could not access the saved Companion sign-in.";
static ACCOUNT_CHANGE: Mutex<()> = Mutex::new(());
#[cfg(test)]
static FIXTURE_OWNER: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
enum Saved {
    SignedOut,
    Employee { actor_sid: String, token: String },
}

fn valid_token(token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn employee_sid(sid: &str) -> bool {
    sid.strip_prefix("S-1-5-21-0-0-1-").is_some_and(|rid| {
        rid.parse::<u32>()
            .is_ok_and(|v| v > 0 && v.to_string() == rid)
    })
}

fn target(instance: Uuid) -> Vec<u16> {
    format!("PCMRP Companion/employee/{instance}")
        .encode_utf16()
        .chain([0])
        .collect()
}

fn saved(instance: Uuid) -> Result<Option<Saved>, &'static str> {
    let target = target(instance);
    let mut credential = null_mut();
    // SAFETY: the target is terminated, and Windows initializes credential on success.
    if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
        // SAFETY: read the calling thread's last error immediately.
        return if unsafe { GetLastError() } == ERROR_NOT_FOUND {
            Ok(None)
        } else {
            Err(STORAGE_ERROR)
        };
    }
    // SAFETY: CredReadW owns this record and the pointed-to blob until CredFree below.
    let record = unsafe { &*credential };
    let result = if record.CredentialBlob.is_null()
        || !(1..=512).contains(&record.CredentialBlobSize)
    {
        Err(STORAGE_ERROR)
    } else {
        // SAFETY: size is supplied by Windows and bounded above.
        let bytes = unsafe {
            std::slice::from_raw_parts(record.CredentialBlob, record.CredentialBlobSize as usize)
        };
        serde_json::from_slice::<Saved>(bytes).map_err(|_| STORAGE_ERROR)
    };
    // SAFETY: exactly the allocation from the successful CredReadW call.
    unsafe { CredFree(credential.cast()) };
    match result? {
        Saved::Employee {
            ref token,
            ref actor_sid,
        } if !valid_token(token) || !employee_sid(actor_sid) => Err(STORAGE_ERROR),
        state => Ok(Some(state)),
    }
}

fn remember(instance: Uuid, state: Saved) -> Result<(), &'static str> {
    let mut name = target(instance);
    let mut blob = serde_json::to_vec(&state).map_err(|_| STORAGE_ERROR)?;
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        ..Default::default()
    };
    // SAFETY: credential and both backing buffers remain valid for this synchronous call.
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        Err(STORAGE_ERROR)
    } else {
        Ok(())
    }
}

pub(crate) struct Route {
    pub path: String,
    pub employee: bool,
    pub token: Option<String>,
}

pub(crate) fn route(instance: Option<Uuid>, path: &str) -> Result<Route, &'static str> {
    let public = matches!(
        path,
        "/auth/sign-in"
            | "/auth/activate"
            | "/auth/request-code"
            | "/auth/use-code"
            | "/auth/company-policy"
            | "/auth/company-start"
            | "/auth/company-finish"
    );
    let state = match instance {
        Some(id) if !public => saved(id)?,
        _ => None,
    };
    let employee = public || state.is_some() || path.starts_with("/auth/");
    let token = match state {
        Some(Saved::Employee { token, .. }) => Some(token),
        Some(Saved::SignedOut) => company::token(instance.ok_or(STORAGE_ERROR)?)?,
        _ => None,
    };
    Ok(Route {
        path: if employee {
            format!("/employee{path}")
        } else {
            path.to_owned()
        },
        employee,
        token,
    })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum Action {
    Status,
    CompanyPolicy,
    CompanySignIn {
        attempt: Uuid,
    },
    CancelCompany {
        attempt: Uuid,
    },
    SignIn {
        username: String,
        password: String,
    },
    RequestCode {
        request: help::RequestCode,
    },
    UseCode {
        request: help::UseCode,
    },
    Activate {
        username: String,
        temporary_password: String,
        new_password: String,
    },
    ChangePassword {
        current_password: String,
        new_password: String,
    },
    SignOut,
}

fn refused_before_sign_in(path: &str, status: u16, bytes: &[u8]) -> bool {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Refusal<'a> {
        error: &'a str,
    }
    path == "/auth/sign-in"
        && status == 503
        && serde_json::from_slice::<Refusal>(bytes).is_ok_and(|r| r.error == "sign_in_busy")
}

impl Client {
    pub fn employee_account(&self, params: Value) -> Result<Value, &'static str> {
        let action: Action =
            serde_json::from_value(params).map_err(|_| "Invalid employee account request.")?;
        if let Action::CancelCompany { attempt } = action {
            return Ok(
                json!({"status":if company::cancel(attempt){"cancelling"}else{"already_finished"}}),
            );
        }
        if matches!(action, Action::CompanyPolicy) {
            return company::policy(self);
        }
        let _guard = ACCOUNT_CHANGE
            .try_lock()
            .map_err(|_| "Another sign-in is in progress.")?;
        let instance = self.instance_id();
        let current = saved(instance)?;
        let company_signed_in =
            matches!(current, Some(Saved::SignedOut)) && company::token(instance)?.is_some();
        let current_actor = match &current {
            Some(Saved::Employee { actor_sid, .. }) => Some(actor_sid),
            _ => None,
        };
        let (path, body) = match action {
            Action::Status if company_signed_in => return Ok(json!({"status":"company"})),
            Action::CompanySignIn { attempt } => return company::sign_in(self, attempt),
            Action::Status => {
                return Ok(
                    json!({"status":match current {Some(Saved::Employee {..}) => "employee", Some(Saved::SignedOut) => "signed_out", None => "windows"}}),
                )
            }
            Action::SignIn { username, password } => (
                "/auth/sign-in",
                json!({ "username":username, "password":password }),
            ),
            Action::RequestCode { request } => ("/auth/request-code", json!(request)),
            Action::UseCode { request } => ("/auth/use-code", json!(request)),
            Action::Activate {
                username,
                temporary_password,
                new_password,
            } => (
                "/auth/activate",
                json!({ "username":username, "temporary_password":temporary_password, "new_password":new_password }),
            ),
            Action::ChangePassword {
                current_password,
                new_password,
            } if current_actor.is_some() => (
                "/auth/change-password",
                json!({ "current_password":current_password, "new_password":new_password }),
            ),
            Action::SignOut if current_actor.is_some() || company_signed_in => {
                ("/auth/sign-out", json!({}))
            }
            _ => return Err("Sign in to your Companion employee account first."),
        };
        let reply = self.http_inner(Request {
            method: "POST".into(),
            path: path.into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: body.to_string(),
        }).map_err(|error| match error {
            "Pilot service request failed; no automatic retry" => "Could not reach the Companion service. Check your office connection and try again.",
            "Pilot request capacity occupied" => "Another sign-in is in progress. Try again in a moment.",
            _ => "The service did not confirm the account change. Try signing in again.",
        })?;
        let bytes = STANDARD
            .decode(&reply.body_base64)
            .map_err(|_| "Invalid sign-in reply.")?;
        if refused_before_sign_in(path, reply.status, &bytes) {
            // The gateway/service guarantees this attempt did not reach password verification.
            return Ok(json!({"status":"sign_in_busy"}));
        }
        let result: Value = serde_json::from_slice(&bytes).map_err(|_| "Invalid sign-in reply.")?;
        if path == "/auth/sign-out"
            && (matches!(reply.status, 401 | 403)
                || (reply.status == 200 && result["status"] == "signed_out"))
        {
            remember(instance, Saved::SignedOut)?;
            company::clear(instance)?;
            return Ok(json!({"status":"signed_out"}));
        }
        if reply.status == 403 && result["error"] == "mfa_required" {
            return Err(
                "Sign in with your company account and complete the second verification step.",
            );
        }
        if reply.status != 200 {
            return Err(match reply.status {
                401 => "Check your username and password. An expired temporary password can be reset in Settings.",
                403 => "This account does not currently have access. Ask your Companion administrator to check it in Settings.",
                422 | 400 => "Check the account details. Choose a different password of 15 to 128 characters.",
                429 => "Too many attempts. Wait five minutes and try again.",
                404 => "This service does not offer employee sign-in.",
                _ => "The Companion service could not complete the request. Try again when connected.",
            });
        }
        if result["contract"] != "companion-v1" {
            return Err("Invalid sign-in reply.");
        }
        if matches!(path, "/auth/request-code" | "/auth/use-code") {
            return help::confirmation(path, &body, &result);
        }
        if path == "/auth/sign-in"
            && result["status"] == "password_change_required"
            && result["session_token"].is_null()
            && result["context"].is_null()
        {
            return Ok(json!({"status":"password_change_required"}));
        }
        let context = &result["context"];
        let actor = context["actor_sid"]
            .as_str()
            .filter(|v| employee_sid(v))
            .ok_or("Invalid employee identity.")?;
        if result["status"] != "signed_in"
            || context["instance_id"] != instance.to_string()
            || (path == "/auth/change-password" && current_actor.map(String::as_str) != Some(actor))
        {
            return Err("Employee identity did not match this workspace.");
        }
        let token = result["session_token"]
            .as_str()
            .filter(|v| valid_token(v))
            .ok_or("Invalid employee session.")?;
        remember(
            instance,
            Saved::Employee {
                actor_sid: actor.into(),
                token: token.into(),
            },
        )?;
        company::clear(instance)?;
        Ok(json!({"status":"signed_in","context":{"actor_sid":actor,"instance_id":instance}}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use windows_sys::Win32::Security::Credentials::CredDeleteW;

    #[test]
    fn only_a_confirmed_preexecution_employee_sign_in_refusal_permits_requeue() {
        let exact = br#"{"error":"sign_in_busy"}"#;
        assert!(refused_before_sign_in("/auth/sign-in", 503, exact));
        for status in [200, 400, 401, 403, 404, 409, 422, 426, 429, 500, 502, 504] {
            assert!(!refused_before_sign_in("/auth/sign-in", status, exact));
        }
        for path in [
            "/auth/activate",
            "/auth/request-code",
            "/auth/use-code",
            "/auth/change-password",
            "/auth/sign-out",
            "/users/reset-password",
        ] {
            assert!(!refused_before_sign_in(path, 503, exact));
        }
        for invalid in [
            &br#"{"error":"capacity"}"#[..],
            br#"{"error":"unavailable"}"#,
            br#"{"error":"sign_in_busy","detail":"unknown"}"#,
            br#"{"error":"unavailable","error":"sign_in_busy"}"#,
            br#"{"error":"sign_in_busy""#,
            b"",
        ] {
            assert!(!refused_before_sign_in("/auth/sign-in", 503, invalid));
        }
    }

    #[test]
    fn native_sign_in_returns_preexecution_marker_without_changing_saved_account() {
        let _owner = super::FIXTURE_OWNER.lock().unwrap();
        let (port, server) = crate::test_server::serve(1, |mut socket, request| {
            assert!(request.starts_with("POST /employee/auth/sign-in "));
            let body = r#"{"error":"sign_in_busy"}"#;
            write!(
                socket,
                "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        let instance = Uuid::new_v4();
        let client = Client::service_fixture(port, instance);
        let reply = client
            .employee_account(json!({"action":"sign-in","username":"fixture","password":"synthetic-fixture-password"}))
            .unwrap();
        server.join().unwrap();
        assert_eq!(reply, json!({"status":"sign_in_busy"}));
        assert!(saved(instance).unwrap().is_none());
    }

    #[test]
    fn windows_and_employee_sign_in_remain_separate_under_one_profile() {
        let instance = Uuid::new_v4();
        let other = Uuid::new_v4();
        let token = "X".repeat(43);
        assert!(!route(Some(instance), "/inventory/query").unwrap().employee);
        remember(
            instance,
            Saved::Employee {
                actor_sid: "S-1-5-21-0-0-1-1".into(),
                token: token.clone(),
            },
        )
        .unwrap();
        let read = route(Some(instance), "/inventory/query").unwrap();
        assert_eq!(read.path, "/employee/inventory/query");
        assert!(read.token.as_deref() == Some(token.as_str()));
        assert!(route(Some(instance), "/auth/sign-in")
            .unwrap()
            .token
            .is_none());
        for path in ["/auth/request-code", "/auth/use-code"] {
            let target = route(Some(instance), path).unwrap();
            assert!(target.token.is_none());
            assert_eq!(target.path, format!("/employee{path}"));
        }
        assert!(!route(Some(other), "/events").unwrap().employee);
        remember(instance, Saved::SignedOut).unwrap();
        let signed_out = route(Some(instance), "/events").unwrap();
        assert!(signed_out.employee && signed_out.token.is_none());
        let name = target(instance);
        // SAFETY: the target names only this test's randomly generated generic credential.
        assert_ne!(
            unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) },
            0
        );
    }
}
