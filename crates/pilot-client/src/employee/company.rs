//! A browser sign-in initiated only by the native account command. The WebView
//! never receives the challenge exchange, redirect, code, verifier or token.
mod callback;
use super::{valid_token, Client, Request};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use callback::{listener, wait_for_callback};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    net::Ipv4Addr,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use url::{Host, Url};
use uuid::Uuid;
#[cfg(test)]
use {
    callback::{read_form, Received},
    std::io::Read,
};

const FAILED: &str = "Company sign-in is unavailable. Check your connection and try again.";
const INVALID: &str = "Could not verify the company sign-in. Please start again.";
const CANCELLED: &str = "Company sign-in cancelled.";
const DENIED: &str = "Your company account needs access to Companion. Ask your administrator.";
const MFA: &str = "Sign in with your company account and complete the second verification step.";
static ATTEMPT: Mutex<Option<Uuid>> = Mutex::new(None);

// A company sign-in lasts only in this process. Keep only a signed-out marker
// in the Windows profile so exit cannot revert to ambient Windows access.
pub(super) struct Session {
    pub token: String,
}
static SESSIONS: LazyLock<Mutex<BTreeMap<Uuid, Session>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));
pub(super) fn token(instance: Uuid) -> Result<Option<String>, &'static str> {
    Ok(SESSIONS
        .lock()
        .map_err(|_| FAILED)?
        .get(&instance)
        .map(|s| s.token.clone()))
}
pub(super) fn clear(instance: Uuid) -> Result<(), &'static str> {
    SESSIONS.lock().map_err(|_| FAILED)?.remove(&instance);
    Ok(())
}

pub(super) fn company_sid(identity: &str) -> bool {
    let Some(fields) = identity.strip_prefix("S-1-5-21-") else {
        return false;
    };
    fields.split('-').count() == 4
        && fields
            .split('-')
            .all(|s| s.parse::<u32>().is_ok_and(|v| v.to_string() == s))
}

struct Attempt(Uuid);
impl Attempt {
    fn begin(id: Uuid) -> Result<Self, &'static str> {
        let mut current = ATTEMPT.lock().map_err(|_| FAILED)?;
        if current.is_some() || id.is_nil() {
            return Err(FAILED);
        }
        *current = Some(id);
        Ok(Self(id))
    }
    fn active(&self) -> bool {
        ATTEMPT.lock().is_ok_and(|x| *x == Some(self.0))
    }
}
impl Drop for Attempt {
    fn drop(&mut self) {
        cancel(self.0);
    }
}
pub(super) fn cancel(id: Uuid) -> bool {
    if let Ok(mut active) = ATTEMPT.lock() {
        if *active == Some(id) {
            *active = None;
            return true;
        }
    }
    false
}

fn authorization_url(
    value: &str,
    port: u16,
    state: &str,
    challenge: &str,
) -> Result<Url, &'static str> {
    let url = Url::parse(value).map_err(|_| INVALID)?;
    if url.as_str() != value
        || value.len() > 8192
        || !value
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'\\' | b'"' | b'\'' | b'<' | b'>'))
        || url.scheme() != "https"
        || !matches!(url.host(),Some(Host::Domain(h)) if h.contains('.') && !h.ends_with('.'))
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !valid_token(state)
        || !valid_token(challenge)
    {
        return Err(INVALID);
    }
    let mut args = BTreeMap::new();
    for (key, val) in url.query_pairs() {
        if !matches!(
            key.as_ref(),
            "response_type"
                | "response_mode"
                | "scope"
                | "state"
                | "nonce"
                | "client_id"
                | "prompt"
                | "code_challenge"
                | "code_challenge_method"
                | "redirect_uri"
                | "max_age"
                | "acr_values"
        ) || val.is_empty()
            || args.insert(key, val).is_some()
        {
            return Err(INVALID);
        }
    }
    let get = |key: &str| args.get(key).map(|v| v.as_ref()).unwrap_or_default();
    let prompt = match get("prompt") {
        "select_account" => get("max_age").is_empty() && get("acr_values").is_empty(),
        "login" => get("max_age") == "0" && !get("acr_values").is_empty(),
        _ => false,
    };
    if !prompt
        || get("scope") != "openid"
        || get("state") != state
        || !valid_token(get("nonce"))
        || get("client_id").is_empty()
        || get("redirect_uri")
            != format!("http://{}:{port}/companion/callback", Ipv4Addr::LOCALHOST)
        || get("response_mode") != "form_post"
        || get("response_type") != "code"
        || get("code_challenge") != challenge
        || get("code_challenge_method") != "S256"
    {
        return Err(INVALID);
    }
    Ok(url)
}

fn open_authorization(url: &Url) -> Result<(), &'static str> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let wide: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
    // SAFETY: validated HTTPS URL, no arguments or shell interpreter. Both
    // strings are NUL-terminated throughout this synchronous shell dispatch.
    let status = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::w!("open"),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if status as isize > 32 {
        Ok(())
    } else {
        Err(FAILED)
    }
}

fn exchange(client: &Client, path: &str, body: Value) -> Result<Value, &'static str> {
    let reply = client
        .http_inner(Request {
            method: "POST".into(),
            path: path.into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: body.to_string(),
        })
        .map_err(|_| FAILED)?;
    if reply.status == 404 && path == "/auth/company-policy" {
        return Ok(json!({"contract":"companion-v1","mode":"off","provider":null}));
    }
    let bytes = STANDARD.decode(&reply.body_base64).map_err(|_| INVALID)?;
    let result: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    match reply.status {
        200 if result["contract"] == "companion-v1" => Ok(result),
        403 if result["error"] == "mfa_required" => Err(MFA),
        403 => Err(DENIED),
        401 => Err(INVALID),
        429 => Err("Too many attempts. Wait five minutes and try again."),
        _ => Err(FAILED),
    }
}

pub(super) fn policy(client: &Client) -> Result<Value, &'static str> {
    let result = exchange(client, "/auth/company-policy", json!({}))?;
    if result["mode"] == "off" && result["provider"].is_null() {
        return Ok(json!({"mode":"off","provider":null}));
    }
    let name = result["provider"]
        .as_str()
        .filter(|v| {
            (1..=60).contains(&v.len())
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b" .&()-".contains(&b))
        })
        .ok_or(INVALID)?;
    if !matches!(result["mode"].as_str(), Some("optional" | "required_mfa")) {
        return Err(INVALID);
    }
    Ok(json!({"mode":result["mode"],"provider":name}))
}

pub(super) fn sign_in(client: &Client, id: Uuid) -> Result<Value, &'static str> {
    sign_in_using(client, id, open_authorization)
}

fn sign_in_using(
    client: &Client,
    id: Uuid,
    open: impl FnOnce(&Url) -> Result<(), &'static str>,
) -> Result<Value, &'static str> {
    let attempt = Attempt::begin(id)?;
    let (local, port) = listener()?;
    let mut random = [0; 32];
    getrandom::fill(&mut random).map_err(|_| FAILED)?;
    let verifier = URL_SAFE_NO_PAD.encode(random);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let deadline = Instant::now() + Duration::from_secs(180);
    let reply = exchange(
        client,
        "/auth/company-start",
        json!({"redirect_port":port,"code_challenge":challenge}),
    )?;
    let state = reply["state"].as_str().ok_or(INVALID)?;
    if reply["expires_in"] != 180 {
        return Err(INVALID);
    }
    let url = authorization_url(
        reply["authorization_url"].as_str().ok_or(INVALID)?,
        port,
        state,
        &challenge,
    )?;
    if !attempt.active() {
        return Err(CANCELLED);
    }
    open(&url)?;
    let code = wait_for_callback(local, port, state, &attempt, deadline)?;
    // Only the winner of this handoff may exchange the proof. Cancel is refused
    // once submission starts, so the operator always sees the final result.
    if !cancel(id) {
        return Err(CANCELLED);
    }
    let reply = exchange(
        client,
        "/auth/company-finish",
        json!({"state":state,"code":code,"code_verifier":verifier}),
    )?;
    let instance = client.instance_id();
    let context = &reply["context"];
    let actor = context["actor_sid"]
        .as_str()
        .filter(|sid| company_sid(sid))
        .ok_or(INVALID)?;
    let token = reply["session_token"]
        .as_str()
        .filter(|v| valid_token(v))
        .ok_or(INVALID)?;
    if reply["status"] != "signed_in" || context["instance_id"] != instance.to_string() {
        return Err(INVALID);
    }
    let mut sessions = SESSIONS.lock().map_err(|_| FAILED)?;
    super::remember(instance, super::Saved::SignedOut)?;
    sessions.insert(
        instance,
        Session {
            token: token.into(),
        },
    );
    Ok(json!({"status":"signed_in","context":{"actor_sid":actor,"instance_id":instance}}))
}

#[cfg(test)]
mod tests;
