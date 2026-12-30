//! Share one currently valid lesson with the supervisor's chosen local composer.
//! No shell command, public redirect, general URI, message body or file from the webview.
#[cfg(test)]
mod tests;

use super::{blocking, RemoteState};
use crate::library::Grant;
use base64::{engine::general_purpose::STANDARD, Engine};
use pcmrp_pilot_client::ServiceContext;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const DENIED: &str = "training-draft-denied";
const INVALID: &str = "training-draft-invalid";

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Channel {
    Email,
    Sms,
    Whatsapp,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    expected_context: ServiceContext,
    subject: String,
    version: String,
    origin: String,
    ticket: String,
    channel: Channel,
    recipient: String,
}

fn domain(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 253
        && name.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn email(value: &str) -> bool {
    let Some((local, host)) = value.split_once('@') else {
        return false;
    };
    value.len() <= 254
        && (1..=64).contains(&local.len())
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+_-".contains(&b))
        && host.contains('.')
        && domain(host)
}

fn phone(value: &str) -> bool {
    let Some(number) = value.strip_prefix('+') else {
        return false;
    };
    (7..=15).contains(&number.len())
        && !number.starts_with('0')
        && number.bytes().all(|b| b.is_ascii_digit())
}

fn hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_lowercase())
}

fn parse(params: Value) -> Result<Request, &'static str> {
    let request: Request = serde_json::from_value(params).map_err(|_| INVALID)?;
    let origin = tauri::Url::parse(&request.origin).map_err(|_| INVALID)?;
    let valid = match request.channel {
        Channel::Email => email(&request.recipient),
        Channel::Sms | Channel::Whatsapp => phone(&request.recipient),
    };
    if !valid
        || request.origin.len() > 255
        || origin.scheme() != "https"
        || !origin.host_str().is_some_and(domain)
        || origin.port() == Some(0)
        || origin.origin().ascii_serialization() != request.origin
        || !request
            .subject
            .strip_prefix("PERSONAL/")
            .is_some_and(|s| hex(s, 12))
        || !hex(&request.ticket, 32)
        || request.version.starts_with('0')
        || !request.version.bytes().all(|b| b.is_ascii_digit())
        || request.version.parse::<u64>().is_err()
    {
        return Err(INVALID);
    }
    Ok(request)
}

fn encoded(value: &str) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

impl Request {
    fn query(&self) -> Value {
        let verify = format!("{:x}", Sha256::digest(self.ticket.as_bytes()));
        let body = json!({"expected_context":self.expected_context,"subjects":[self.subject],"verify_personal":verify});
        json!({"method":"POST","path":"/lean/skills-passes","contract":"companion-v1","commandId":"",
            "cursor":"","contentType":"application/json","body":body.to_string()})
    }

    fn uri(&self, reply: &Value) -> Result<String, &'static str> {
        if reply["status"] != 200 {
            return Err(DENIED);
        }
        let wire = reply["bodyBase64"]
            .as_str()
            .filter(|s| s.len() <= 16 * 1024)
            .ok_or(DENIED)?;
        let bytes = STANDARD.decode(wire).map_err(|_| DENIED)?;
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| DENIED)?;
        let [item] = body["items"].as_array().ok_or(DENIED)?.as_slice() else {
            return Err(DENIED);
        };
        let expires = item["expires_at"]
            .as_str()
            .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok())
            .ok_or(DENIED)?;
        if body["contract"] != "companion-v1"
            || body["context"] != json!(self.expected_context)
            || body["origin"] != self.origin
            || item["subject"] != self.subject
            || item["version"] != self.version
            || !item["personal_unavailable"].is_null()
            || item["active"] != true
            || item["personal_verified"] != true
            || expires <= OffsetDateTime::now_utc()
        {
            return Err(DENIED);
        }
        let link = encoded(&format!(
            "{}/training/#personal={}",
            self.origin, self.ticket
        ));
        let recipient = &self.recipient;
        Ok(match self.channel {
            Channel::Email => format!(
                "mailto:{}?subject=Training&body={link}",
                recipient.replace('+', "%2B")
            ),
            Channel::Sms => format!("sms:{recipient}?body={link}"),
            Channel::Whatsapp => format!("whatsapp://send?phone={}&text={link}", &recipient[1..]),
        })
    }
}

fn dispatch(uri: &str, open: impl FnOnce(&str) -> bool) -> Value {
    json!({"opened":open(uri)})
}

fn compose(uri: &str) -> bool {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let wide: Vec<u16> = uri.encode_utf16().chain([0]).collect();
    // SAFETY: The scheme is fixed and the sole, validated recipient cannot
    // introduce options. The link is encoded and both strings live until return.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::w!("open"),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    result as isize > 32
}

pub(super) async fn open(
    remote: &RemoteState,
    params: Value,
    window: &tauri::Window,
) -> Result<Value, String> {
    let request = parse(params)?;
    remote
        .check_local_grant(&request.expected_context, Grant::Skills)
        .await?;
    let status = remote
        .local_read(request.query())
        .await
        .map_err(|_| DENIED)?;
    let uri = request.uri(&status)?;
    let window = window.clone();
    blocking(&remote.files, move || {
        if !window.is_focused().unwrap_or(false) {
            return Err(DENIED);
        }
        Ok(dispatch(&uri, compose))
    })
    .await
}
