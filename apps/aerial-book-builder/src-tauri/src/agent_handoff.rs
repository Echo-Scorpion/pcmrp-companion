//! The signed-in desktop initiates a single local connection. No network listener,
//! caller-selected path, generic service request, account information or session token.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::os::windows::io::AsRawHandle;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::time::timeout;
use uuid::Uuid;
use windows::Win32::Foundation::{CloseHandle, HANDLE, LUID};
use windows::Win32::Security::{
    GetTokenInformation, TokenStatistics, TOKEN_QUERY, TOKEN_STATISTICS,
};
use windows::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};

const CLOSED: &str = "Local connection closed. Request a new code in the agent.";
const MAX_CALL: usize = 2048;
const MAX_REPLY: usize = 24 * 1024 + 512;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Tool {
    FindInventory,
    PartDetails,
    ExplainDemand,
    WorkOrderComponents,
    FindProcedures,
    ProcedureSteps,
    SkillsCoverage,
    KanbanCard,
}

#[path = "agent_answer.rs"]
mod agent_answer;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Query {
    tool: Tool,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    generation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    query: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    procedure_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_step: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skill_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    card_id: Option<String>,
}

impl Query {
    fn valid_shape(&self) -> bool {
        let supplied = [
            self.part_number.is_some(),
            self.generation_id.is_some(),
            self.query.is_some(),
            self.procedure_id.is_some(),
            self.revision.is_some(),
            self.start_step.is_some(),
            self.skill_id.is_some(),
            self.card_id.is_some(),
        ];
        let count = supplied.into_iter().filter(|field| *field).count();
        match self.tool {
            Tool::FindInventory | Tool::FindProcedures => self.query.is_some() && count == 1,
            Tool::PartDetails | Tool::ExplainDemand | Tool::WorkOrderComponents => {
                self.part_number.is_some() && count == 1 + usize::from(self.generation_id.is_some())
            }
            Tool::ProcedureSteps => {
                self.procedure_id.is_some()
                    && self.revision.is_some()
                    && (1..=40).contains(&self.start_step.unwrap_or(1))
                    && count == 2 + usize::from(self.start_step.is_some())
            }
            Tool::SkillsCoverage => self.skill_id.is_some() && count == 1,
            Tool::KanbanCard => self.card_id.is_some() && count == 1,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Call {
    request_id: Uuid,
    query: Query,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    request_id: Uuid,
    answer: Option<Value>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Available,
    Open {
        connection_id: Uuid,
        locator: String,
        scopes: Vec<Tool>,
    },
    Next {
        connection_id: Uuid,
    },
    Reply {
        connection_id: Uuid,
        reply: Reply,
    },
    Close {
        connection_id: Uuid,
    },
}

fn process_id(locator: &str) -> Result<u32> {
    let (pid, tag) = locator.split_once('-').ok_or(CLOSED)?;
    let id = pid.parse::<u32>().map_err(|_| CLOSED)?;
    if id == 0
        || id.to_string() != pid
        || tag.len() != 12
        || !tag
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(CLOSED);
    }
    Ok(id)
}

fn logon(process: HANDLE) -> Result<LUID> {
    let mut token = HANDLE::default();
    let mut stats = TOKEN_STATISTICS::default();
    let mut size = 0;
    // SAFETY: both handles are borrowed only during these calls. Query-only rights,
    // a fixed-size, aligned output and unconditional closure of the new token handle.
    unsafe {
        OpenProcessToken(process, TOKEN_QUERY, &mut token).map_err(|_| CLOSED)?;
        let result = GetTokenInformation(
            token,
            TokenStatistics,
            Some(std::ptr::addr_of_mut!(stats).cast()),
            std::mem::size_of::<TOKEN_STATISTICS>() as u32,
            &mut size,
        );
        let _ = CloseHandle(token);
        result.map_err(|_| CLOSED)?;
    }
    Ok(stats.AuthenticationId)
}

fn open(locator: &str) -> Result<NamedPipeClient> {
    let expected = process_id(locator)?;
    let pipe = ClientOptions::new()
        // SECURITY_IDENTIFICATION. Never allow server impersonation.
        .security_qos_flags(0x10000)
        .open(format!(r"\\.\pipe\UTEM.Companion.Agent.1.{locator}"))
        .map_err(|_| CLOSED)?;
    let mut pid = 0;
    // SAFETY: the pipe remains open for the PID query. The peer's process handle
    // is query-only and closed on every path. GetCurrentProcess returns a pseudo-handle.
    unsafe {
        GetNamedPipeServerProcessId(HANDLE(pipe.as_raw_handle()), &mut pid).map_err(|_| CLOSED)?;
        if pid != expected {
            return Err(CLOSED);
        }
        let peer =
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|_| CLOSED)?;
        let peer_logon = logon(peer);
        let _ = CloseHandle(peer);
        if peer_logon? != logon(GetCurrentProcess())? {
            return Err(CLOSED);
        }
    }
    Ok(pipe)
}

async fn send(pipe: &mut NamedPipeClient, message: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(message).map_err(|_| CLOSED)?;
    if bytes.len() > MAX_REPLY {
        return Err(CLOSED);
    }
    pipe.write_u32_le(bytes.len() as u32)
        .await
        .map_err(|_| CLOSED)?;
    pipe.write_all(&bytes).await.map_err(|_| CLOSED)
}

struct Channel {
    pipe: NamedPipeClient,
    pending: Option<Call>,
    scopes: Vec<Tool>,
}

impl Channel {
    async fn next(&mut self) -> Result<Value> {
        if self.pending.is_some() {
            return Err(CLOSED);
        }
        // An idle poll may time out without consuming any of a frame. Once a
        // byte arrives, a short/incomplete frame closes the whole connection.
        let mut header = [0; 4];
        match timeout(
            Duration::from_millis(1200),
            self.pipe.read(&mut header[..1]),
        )
        .await
        {
            Err(_) => return Ok(Value::Null),
            Ok(Ok(1)) => (),
            _ => return Err(CLOSED),
        }
        self.pipe
            .read_exact(&mut header[1..])
            .await
            .map_err(|_| CLOSED)?;
        let length = u32::from_le_bytes(header) as usize;
        if !(1..=MAX_CALL).contains(&length) {
            return Err(CLOSED);
        }
        let mut bytes = vec![0; length];
        self.pipe.read_exact(&mut bytes).await.map_err(|_| CLOSED)?;
        let call: Call = serde_json::from_slice(&bytes).map_err(|_| CLOSED)?;
        if call.request_id.is_nil()
            || !self.scopes.contains(&call.query.tool)
            || !call.query.valid_shape()
        {
            return Err(CLOSED);
        }
        let request = serde_json::to_value(&call).map_err(|_| CLOSED)?;
        self.pending = Some(call);
        Ok(request)
    }

    async fn reply(&mut self, reply: Reply) -> Result<Value> {
        let call = self.pending.take().ok_or(CLOSED)?;
        if call.request_id != reply.request_id {
            return Err(CLOSED);
        }
        match (&reply.answer, reply.error.as_deref()) {
            (Some(answer), None) if call.query.permits_answer(answer) => (),
            (None, Some("denied" | "changed" | "not_found" | "limited" | "unavailable")) => (),
            _ => return Err(CLOSED),
        }
        send(&mut self.pipe, &reply).await?;
        Ok(Value::Null)
    }
}

struct Link {
    id: Uuid,
    expires: Instant,
    channel: tokio::sync::Mutex<Channel>,
}

#[derive(Default)]
pub(crate) struct AgentHandoff(Mutex<Option<Arc<Link>>>);

impl AgentHandoff {
    pub(crate) fn close(&self, id: Option<Uuid>) {
        if let Ok(mut slot) = self.0.lock() {
            if id.is_none() || slot.as_ref().map(|link| link.id) == id {
                *slot = None;
            }
        }
    }

    fn current(&self, id: Uuid) -> Result<Arc<Link>> {
        self.0
            .lock()
            .map_err(|_| CLOSED)?
            .as_ref()
            .filter(|link| link.id == id && Instant::now() < link.expires)
            .cloned()
            .ok_or(CLOSED)
    }

    async fn exchange(&self, action: Action) -> Result<Value> {
        match action {
            Action::Available => Ok(Value::Bool(true)),
            Action::Open {
                connection_id,
                locator,
                scopes,
            } => {
                if connection_id.is_nil()
                    || !(1..=4).contains(&scopes.len())
                    || scopes
                        .iter()
                        .enumerate()
                        .any(|(index, tool)| scopes[..index].contains(tool))
                {
                    return Err(CLOSED);
                }
                let mut pipe = open(&locator)?;
                timeout(
                    Duration::from_secs(3),
                    send(&mut pipe, &json!({"scopes": scopes})),
                )
                .await
                .map_err(|_| CLOSED)??;
                let mut slot = self.0.lock().map_err(|_| CLOSED)?;
                *slot = Some(Arc::new(Link {
                    id: connection_id,
                    expires: Instant::now() + Duration::from_secs(600),
                    channel: tokio::sync::Mutex::new(Channel {
                        pipe,
                        pending: None,
                        scopes,
                    }),
                }));
                Ok(Value::Null)
            }
            Action::Close { connection_id } => {
                self.close(Some(connection_id));
                Ok(Value::Null)
            }
            Action::Next { connection_id } | Action::Reply { connection_id, .. } => {
                let link = self.current(connection_id)?;
                let mut channel = link.channel.try_lock().map_err(|_| CLOSED)?;
                let terminal = matches!(&action, Action::Reply {reply,..}
                    if matches!(reply.error.as_deref(), Some("denied" | "unavailable")));
                let result = timeout(Duration::from_secs(3), async {
                    if let Action::Reply { reply, .. } = action {
                        channel.reply(reply).await
                    } else {
                        channel.next().await
                    }
                })
                .await
                .unwrap_or(Err(CLOSED));
                // Never carry an invalid or half-consumed frame into another request.
                // A late close must not discard a newer pairing, even with the same ID.
                let mut slot = self.0.lock().map_err(|_| CLOSED)?;
                if !slot
                    .as_ref()
                    .is_some_and(|current| Arc::ptr_eq(current, &link))
                {
                    return Err(CLOSED);
                }
                let expired = Instant::now() >= link.expires;
                if terminal || expired || result.is_err() {
                    *slot = None;
                }
                if expired {
                    Err(CLOSED)
                } else {
                    result
                }
            }
        }
    }

    pub(crate) async fn call(&self, params: Value) -> std::result::Result<Value, String> {
        let action = serde_json::from_value(params).map_err(|_| CLOSED.to_owned())?;
        self.exchange(action).await.map_err(str::to_owned)
    }
}

#[cfg(test)]
#[path = "agent_handoff_tests.rs"]
mod native_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_local_process_locator_can_select_a_pipe() {
        assert_eq!(process_id("127-00abcdef0012"), Ok(127));
        for bad in [
            "0-0123456789ab",
            "01-0123456789ab",
            "host",
            r"\\host\pipe\x",
            "123-abcdef0123/4",
        ] {
            assert!(process_id(bad).is_err());
        }
    }

    #[test]
    fn shop_queries_are_independent_read_scopes() {
        for raw in [
            json!({"tool":"find_procedures","query":"Inspection"}),
            json!({"tool":"procedure_steps","procedure_id":"INS-10","revision":"2","start_step":3}),
            json!({"tool":"skills_coverage","skill_id":"GAUGE"}),
            json!({"tool":"kanban_card","card_id":"BIN-A"}),
        ] {
            let query: Query = serde_json::from_value(raw.clone()).unwrap();
            assert!(query.valid_shape());
            assert_eq!(serde_json::to_value(query).unwrap(), raw);
            let mut mixed = raw.clone();
            mixed["part_number"] = json!("COMP");
            assert!(!serde_json::from_value::<Query>(mixed)
                .unwrap()
                .valid_shape());
            let mut forged = raw;
            forged["save"] = json!(true);
            assert!(serde_json::from_value::<Query>(forged).is_err());
        }
    }

    #[test]
    fn connector_has_no_generic_service_dispatch() {
        let mut message =
            json!({"request_id": Uuid::new_v4(), "query":{"tool":"find_inventory","query":"COMP"}});
        assert!(serde_json::from_value::<Call>(message.clone()).is_ok());
        message["query"]["path"] = json!("/users/list");
        assert!(serde_json::from_value::<Call>(message).is_err());
        assert!(serde_json::from_value::<Action>(json!({"action":"http"})).is_err());
    }
}
