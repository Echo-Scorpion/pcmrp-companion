//! The desktop embeds the exact signed, single-file helper if this build includes
//! it. Neither IPC nor installer settings accept a path, account or endpoint.
use super::{exchange, token, Result};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::{
    fs::{MetadataExt, OpenOptionsExt},
    process::CommandExt,
};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use tokio::sync::{oneshot, Mutex};

static READER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/VaultReader.bin"));
const DIGEST: Option<&str> = option_env!("COMPANION_VAULT_READER_SHA256");
const EXE: &str = "UTEM.Vault.Reader.exe";
const CREATE_NO_WINDOW: u32 = 0x08000000;
const REPARSE: u32 = 0x0400;

struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}

fn fixed_version(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

fn ordinary(path: &Path, dir: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(|_| "setup_required")?;
    if meta.file_attributes() & REPARSE != 0 || meta.is_dir() != dir || (!dir && !meta.is_file()) {
        return Err("unverified");
    }
    Ok(())
}

fn directory(base: &Path, version: &str) -> Result<PathBuf> {
    let mut drive = std::env::var_os("SystemDrive").ok_or("setup_required")?;
    drive.push("\\");
    let system = PathBuf::from(drive);
    if !fixed_version(version)
        || !base.is_absolute()
        || !base.starts_with(system)
        || base.components().any(|p| matches!(p, Component::ParentDir))
    {
        return Err("unverified");
    }
    for parent in base.ancestors() {
        ordinary(parent, true)?;
    }
    let mut dir = base.to_path_buf();
    for child in ["PCMRPCompanion", "VaultReader", version] {
        dir.push(child);
        if let Err(e) = fs::create_dir(&dir) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err("setup_required");
            }
        }
        ordinary(&dir, true)?;
    }
    Ok(dir)
}

fn prepare(dir: &Path, bytes: &[u8]) -> Result<(PathBuf, File)> {
    let path = dir.join(EXE);
    // A partial first extraction is never executable. A future launch can
    // recover it without replacing any cached version or active process.
    if !path.exists() {
        let temp = dir.join(format!("{}.part", uuid::Uuid::new_v4().simple()));
        {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .share_mode(0)
                .open(&temp)
                .map_err(|_| "setup_required")?;
            file.write_all(bytes)
                .and_then(|_| file.sync_all())
                .map_err(|_| "setup_required")?;
        }
        // Link without overwriting a concurrent installation. Check the winning bytes below.
        let outcome = fs::hard_link(&temp, &path);
        let _ = fs::remove_file(&temp);
        if outcome.is_err_and(|e| e.kind() != std::io::ErrorKind::AlreadyExists) {
            return Err("setup_required");
        }
    }
    ordinary(&path, false)?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .map_err(|_| "unverified")?;
    let mut data = Vec::new();
    if bytes.is_empty() || file.metadata().map_err(|_| "unverified")?.len() != bytes.len() as u64 {
        return Err("unverified");
    }
    file.read_to_end(&mut data).map_err(|_| "unverified")?;
    if data != bytes {
        return Err("unverified");
    }
    Ok((path, file))
}

fn start() -> Result<Process> {
    let version = DIGEST
        .filter(|v| fixed_version(v))
        .ok_or("setup_required")?;
    if READER.is_empty() {
        return Err("setup_required");
    }
    let sdk = PathBuf::from(
        std::env::var_os("ProgramW6432")
            .or_else(|| std::env::var_os("ProgramFiles"))
            .ok_or("setup_required")?,
    )
    .join(r"Autodesk\Vault Client 2027\Explorer");
    ordinary(&sdk, true)?;
    for library in [
        "Autodesk.Connectivity.WebServices.dll",
        "Autodesk.DataManagement.Client.Framework.Vault.Forms.dll",
    ] {
        ordinary(&sdk.join(library), false)?;
    }
    let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("setup_required")?);
    let dir = directory(&base, version)?;
    let (exe, _locked) = prepare(&dir, READER)?;
    let mut cmd = Command::new(exe);
    cmd.arg(std::process::id().to_string())
        .current_dir(sdk)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if [
            "DOTNET_",
            "CORECLR_",
            "COMPLUS_",
            "COR_",
            "PCMRP_",
            "COMPANION_",
            "PYTHON",
        ]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        {
            cmd.env_remove(key);
        }
    }
    cmd.spawn().map(Process).map_err(|_| "setup_required")
}

struct Active {
    ticket: String,
    process: Option<Process>,
}
static ACTIVE: Mutex<Option<Active>> = Mutex::const_new(None);

// A Cancel must be able to interrupt the Autodesk dialog while ACTIVE is
// occupied. Only the pending request that owns this attempt may be stopped.
#[derive(Default)]
struct Attempts {
    active: Option<(String, oneshot::Sender<()>)>,
    early: std::collections::VecDeque<String>,
}

static LOGIN: std::sync::Mutex<Attempts> = std::sync::Mutex::new(Attempts {
    active: None,
    early: std::collections::VecDeque::new(),
});

impl Attempts {
    fn open(&mut self, id: &str) -> Result<oneshot::Receiver<()>> {
        if self.early.iter().any(|s| s == id) {
            return Err("declined");
        }
        if self.active.is_some() {
            return Err("not_ready");
        }
        let (stop, wait) = oneshot::channel();
        self.active = Some((id.to_owned(), stop));
        Ok(wait)
    }

    fn take(&mut self, id: &str) -> Option<oneshot::Sender<()>> {
        if self.active.as_ref().is_some_and(|(key, _)| key == id) {
            self.active.take().map(|(_, tx)| tx)
        } else {
            None
        }
    }

    fn cancel(&mut self, id: &str) {
        if let Some(stop) = self.take(id) {
            let _ = stop.send(());
        }
        // A Tauri cancel can run before its connect task gets scheduled.
        if self.early.len() >= 16 {
            self.early.pop_front();
        }
        self.early.push_back(id.to_owned());
    }
}

struct Pending<'a>(&'a str);
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut attempts) = LOGIN.lock() {
            attempts.take(self.0);
        }
    }
}

impl Active {
    async fn finish(mut self) {
        // Let Autodesk finish signing out. If the helper is stuck, Drop closes
        // only the exact child handle held by this desktop.
        if let Some(mut child) = self.process.take() {
            let _ = tokio::task::spawn_blocking(move || {
                for _ in 0..60 {
                    if !matches!(child.0.try_wait(), Ok(None)) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
            })
            .await;
        }
    }
}

fn accepted(previous: Option<&str>, reply: &Value) -> bool {
    token(reply.get("session"))
        && match previous {
            None => true,
            Some(ticket) => reply["session"] == ticket,
        }
}

pub(super) async fn dispatch(input: &Value, wire: &[u8]) -> Result<Value> {
    if let Some(id) = input["attempt"].as_str() {
        if input["action"] == "cancel_direct" {
            LOGIN.lock().map_err(|_| "closed")?.cancel(id);
            return Ok(json!({"status":"declined"}));
        }
        let stop = LOGIN.lock().map_err(|_| "closed")?.open(id)?;
        let _guard = Pending(id);
        tokio::select! {
            biased;
            _ = stop => Err("declined"),
            // Dropping the pending exchange drops only its own child handle.
            reply = route(input, wire) => reply,
        }
    } else {
        route(input, wire).await
    }
}

async fn route(input: &Value, wire: &[u8]) -> Result<Value> {
    // Serialize sign-in and reads so a late response from the previous account
    // can never become a new connection or change the selected transport.
    let mut slot = ACTIVE.lock().await;
    let direct = input["action"] == "connect_direct";
    let connecting = direct || input["action"] == "connect";
    let mut connection = if connecting {
        if let Some(old) = slot.take() {
            let closing = serde_json::to_vec(&json!({"action":"disconnect","session":old.ticket}))
                .map_err(|_| "closed")?;
            let _ = exchange(&closing, old.process.as_ref().map(|p| p.0.id()), false).await;
            old.finish().await;
        }
        let process = if direct {
            Some(
                tokio::task::spawn_blocking(start)
                    .await
                    .map_err(|_| "setup_required")??,
            )
        } else {
            None
        };
        Active {
            ticket: String::new(),
            process,
        }
    } else {
        if !slot
            .as_ref()
            .is_some_and(|current| input["session"] == current.ticket)
        {
            return Err("changed");
        }
        slot.take().ok_or("closed")?
    };
    let request = if direct {
        br#"{"action":"connect"}"# as &[u8]
    } else {
        wire
    };
    let pid = connection.process.as_ref().map(|child| child.0.id());
    let reply = exchange(request, pid, connecting).await?;
    if matches!(
        reply["status"].as_str(),
        Some("ready" | "items_unavailable")
    ) && input["action"] != "disconnect"
    {
        if !accepted((!connecting).then_some(connection.ticket.as_str()), &reply) {
            return Err("changed");
        }
        if connecting {
            connection.ticket = reply["session"].as_str().ok_or("unverified")?.to_string();
        }
        *slot = Some(connection);
    } else {
        connection.finish().await;
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancel_belongs_to_one_attempt_and_can_arrive_first() {
        let mut attempts = Attempts::default();
        let mut waiting = attempts.open("first").unwrap();
        attempts.cancel("other");
        assert!(matches!(
            waiting.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        assert!(matches!(attempts.open("first"), Err("not_ready")));
        attempts.cancel("first");
        assert_eq!(waiting.try_recv(), Ok(()));
        assert!(matches!(attempts.open("other"), Err("declined")));
        let mut next = attempts.open("next").unwrap();
        attempts.take("first");
        assert!(matches!(
            next.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        attempts.cancel("next");
        assert_eq!(next.try_recv(), Ok(()));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancel_preempts_a_queued_connection_without_opening_autodesk() {
        let _busy = ACTIVE.lock().await;
        let attempt = "e0000000000000000000000000000001";
        let request = json!({"action":"connect_direct", "attempt":attempt});
        let cancel = json!({"action":"cancel_direct", "attempt":attempt});
        let (connection, cancellation) =
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                tokio::join!(biased; dispatch(&request, b""), dispatch(&cancel, b""))
            })
            .await
            .unwrap();
        assert_eq!(connection, Err("declined"));
        assert_eq!(cancellation.unwrap()["status"], "declined");
        assert!(LOGIN.lock().unwrap().active.is_none());
    }

    #[test]
    fn binds_desktop_response_to_the_opened_session() {
        let first = "00000000000000000000000000000001";
        let second = "00000000000000000000000000000002";
        let reply = json!({"session":first});
        assert!(accepted(None, &reply));
        assert!(accepted(Some(first), &reply));
        assert!(!accepted(Some(second), &reply));
        assert!(!accepted(None, &json!({"session":"anything"})));
    }

    #[test]
    fn only_exact_embedded_program_can_be_used() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let sample = b"read-only fixture";
        let (path, lock) = prepare(&dir, sample).unwrap();
        assert_eq!(fs::read(&path).unwrap(), sample);
        assert!(fs::write(&path, b"change").is_err());
        drop(lock);
        assert!(prepare(&dir, sample).is_ok());
        fs::write(&path, b"broken").unwrap();
        assert!(matches!(prepare(&dir, sample), Err("unverified")));
        assert_eq!(fs::read(&path).unwrap(), b"broken");
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
        assert!(fixed_version(&"A".repeat(64)));
        assert!(!fixed_version("../other"));
    }
}
