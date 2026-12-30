//! Assemble an unsent reorder from signed data only. The webview can supply
//! neither recipients nor a command, destination, subject or message body.
mod card;
mod outlook;
#[cfg(test)]
mod tests;

use super::{blocking, RemoteState};
use crate::library::{access_request, permits, Grant};
use base64::{engine::general_purpose::STANDARD, Engine};
use pcmrp_pilot_client::ServiceContext;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use uuid::Uuid;

const INVALID: &str = "reorder-draft-invalid";
const DENIED: &str = "reorder-draft-denied";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    expected_context: ServiceContext,
    command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Review {
        card_id: String,
        note: String,
        digest: String,
    },
    Display {
        id: Uuid,
        note: String,
    },
}

struct Draft {
    to: String,
    to_more: Vec<String>,
    cc: Vec<String>,
    bcc: Vec<String>,
    subject: String,
    message: String,
}

impl Draft {
    fn preview(&self, id: Uuid) -> Value {
        json!({"id":id,"subject":self.subject,"message":self.message})
    }
}

// One main-window review can be active. Keep only a digest and its binding,
// never addresses, a note, or a copy of the fully composed message.
struct Ticket {
    id: Uuid,
    context: ServiceContext,
    card_id: String,
    digest: String,
    created: Instant,
}
impl Ticket {
    fn new(context: ServiceContext, card_id: String, digest: String, created: Instant) -> Self {
        Self {
            id: Uuid::new_v4(),
            context,
            card_id,
            digest,
            created,
        }
    }
}
fn tickets() -> &'static Mutex<Option<Ticket>> {
    static SLOT: OnceLock<Mutex<Option<Ticket>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}
fn consume(
    slot: &mut Option<Ticket>,
    id: Uuid,
    context: &ServiceContext,
    now: Instant,
) -> Result<Ticket, &'static str> {
    if slot.as_ref().map(|ticket| ticket.id) != Some(id) {
        return Err(INVALID);
    }
    let ticket = slot.take().ok_or(INVALID)?;
    if &ticket.context != context
        || now.saturating_duration_since(ticket.created) >= Duration::from_secs(600)
    {
        return Err(INVALID);
    }
    Ok(ticket)
}

fn decode(reply: &Value, context: &ServiceContext) -> Result<Value, &'static str> {
    if reply["status"] != 200 {
        return Err(DENIED);
    }
    let encoded = reply["bodyBase64"]
        .as_str()
        .filter(|s| s.len() <= 1_048_576)
        .ok_or(DENIED)?;
    let bytes = STANDARD.decode(encoded).map_err(|_| DENIED)?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| DENIED)?;
    if body["contract"] != "companion-v1" || body["context"] != json!(context) {
        return Err(DENIED);
    }
    Ok(body)
}
fn allowed(reply: &Value, context: &ServiceContext) -> bool {
    if !permits(reply, context, Grant::Kanban) {
        return false;
    }
    let Ok(access) = decode(reply, context) else {
        return false;
    };
    access["role"] == "Administrator"
        || (access["role"] == "Operator"
            && access["permissions"]["purchasing"] == true
            && access["permissions"]["prepare_purchases"] == true)
}

async fn authorize(remote: &RemoteState, context: &ServiceContext) -> Result<(), String> {
    let reply = remote.local_read(access_request()).await?;
    if allowed(&reply, context) {
        Ok(())
    } else {
        Err(DENIED.to_owned())
    }
}
fn card_request(ticket: &Ticket) -> Value {
    let body = json!({"expected_context":ticket.context,"show":"active","summary_only":true,"card_ids":[ticket.card_id]});
    json!({"method":"POST","path":"/lean/cards","contract":"companion-v1",
        "commandId":"","cursor":"","contentType":"application/json","body":body.to_string()})
}

pub(super) async fn open(remote: &RemoteState, params: Value) -> Result<Value, String> {
    let Request {
        expected_context: context,
        command,
    } = serde_json::from_value(params).map_err(|_| INVALID)?;
    let (ticket, note, display) = match command {
        Command::Review {
            card_id,
            note,
            digest,
        } => {
            if !card::card_id(&card_id)
                || digest.len() != 64
                || !digest.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(INVALID.into());
            }
            (
                Ticket::new(context, card_id, digest, Instant::now()),
                note,
                false,
            )
        }
        Command::Display { id, note } => {
            // Consume before any await, even if rechecking or displaying fails.
            let mut slot = tickets().lock().map_err(|_| DENIED)?;
            (
                consume(&mut slot, id, &context, Instant::now())?,
                note,
                true,
            )
        }
    };
    if !card::safe_note(&note) {
        return Err(INVALID.into());
    }
    authorize(remote, &ticket.context).await?;
    let page = decode(
        &remote.local_read(card_request(&ticket)).await?,
        &ticket.context,
    )?;
    let draft = card::checked(&page, &ticket.card_id, &note, &ticket.digest)?;
    authorize(remote, &ticket.context).await?;
    if display {
        blocking(&remote.files, move || {
            outlook::display(&draft)?;
            Ok(json!({"displayed":true}))
        })
        .await
    } else {
        let response = draft.preview(ticket.id);
        *tickets().lock().map_err(|_| DENIED)? = Some(ticket);
        Ok(response)
    }
}
