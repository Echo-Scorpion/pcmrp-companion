//! Persistent Print Submission over an authenticated, verified Report Original.
mod groups;
use crate::{
    device_files::{directory, information, options, read, write_new},
    print_identity,
    print_spooler::NativeSpooler,
    Client, ReportSelection, ReportStore,
};
pub use groups::{PrintGroupHistory, PrintGroupRequest, PrintGroupStatus, PrintGroupStore};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    fs::{self, File},
    io,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const UNAVAILABLE: &str = "Print history is unavailable or changed; nothing was resubmitted";
const INVALID: &str = "Invalid or changed print intent";
const HISTORY: usize = 256;
const EVENTS: u32 = 64;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PrintRequest {
    pub submission_id: String,
    pub device_id: String,
    pub selection: ReportSelection,
    pub printer_name: String,
    pub copies: u8,
    pub staple: Staple,
    pub direct_pdf_confirmed: bool,
    pub replaces: Option<String>,
    pub duplicate_risk_confirmed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Staple {
    None,
    StapleTopLeft,
    StapleTopRight,
    StapleDualLeft,
    StapleDualTop,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PrinterQueue {
    pub name: String,
    pub attributes: u32,
}

#[derive(Debug, Serialize)]
pub struct PrinterCapabilities {
    pub name: String,
    pub available: bool,
    pub max_copies: Option<u32>,
    pub staple: Option<bool>,
    pub papers: Option<Vec<&'static str>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct PrinterTarget {
    pub name: String,
    pub server: String,
    pub driver: String,
    pub port: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpoolState {
    Observed,
    Missing,
    IdentityMismatch,
    Unavailable,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SpoolEvidence {
    pub state: SpoolState,
    pub job_id: Option<u32>,
    pub status_bits: Option<u32>,
    pub total_pages: Option<u32>,
    pub pages_printed: Option<u32>,
    pub win32_error: Option<u32>,
}
impl SpoolEvidence {
    pub(crate) fn unavailable(error: u32) -> Self {
        Self {
            state: SpoolState::Unavailable,
            job_id: None,
            status_bits: None,
            total_pages: None,
            pages_printed: None,
            win32_error: Some(error),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Step {
    Intent,
    Submitting,
    Started,
    Written,
    Submitted,
    NotSubmitted,
    Uncertain,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Event {
    revision: u32,
    observed_at: u64,
    step: Step,
    target: Option<PrinterTarget>,
    spool_job_id: Option<u32>,
    bytes_expected: u64,
    bytes_written: u64,
    end_doc_confirmed: bool,
    win32_error: Option<u32>,
    cleanup_failed: bool,
    spool: Option<SpoolEvidence>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Intent {
    version: u8,
    device_id: Uuid,
    request: PrintRequest,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Sealed<T> {
    version: u8,
    device_id: Uuid,
    submission_id: String,
    kind: String,
    value: T,
}

fn seal<T: Serialize>(
    value: &T,
    device: Uuid,
    id: &str,
    kind: &str,
) -> Result<Vec<u8>, &'static str> {
    print_identity::seal(
        &serde_json::to_vec(&Sealed {
            version: 1,
            device_id: device,
            submission_id: id.to_owned(),
            kind: kind.to_owned(),
            value,
        })
        .map_err(|_| UNAVAILABLE)?,
    )
}
fn unseal<T: DeserializeOwned>(
    path: &Path,
    device: Uuid,
    id: &str,
    kind: &str,
) -> Result<T, &'static str> {
    let (_held, bytes) = read(path, 256 * 1024)?;
    let record: Sealed<T> =
        serde_json::from_slice(&print_identity::unseal(&bytes)?).map_err(|_| UNAVAILABLE)?;
    if record.version != 1
        || record.device_id != device
        || record.submission_id != id
        || record.kind != kind
    {
        return Err(UNAVAILABLE);
    }
    Ok(record.value)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SubmissionState {
    NotSubmitted,
    Submitted,
    Uncertain,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PrintReceipt {
    pub version: u8,
    pub device_id: String,
    pub request: PrintRequest,
    pub revision: u32,
    pub observed_at: u64,
    pub state: SubmissionState,
    pub spool_job_id: Option<u32>,
    pub bytes_expected: u64,
    pub bytes_written: u64,
    pub end_doc_confirmed: bool,
    pub win32_error: Option<u32>,
    pub cleanup_failed: bool,
    pub spool: Option<SpoolEvidence>,
}

#[derive(Serialize)]
pub struct PrintHistory {
    pub version: u8,
    pub device_id: String,
    pub selection: ReportSelection,
    pub receipts: Vec<PrintReceipt>,
}

pub(crate) struct Written {
    pub bytes: u32,
    pub error: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrintRejectionReason {
    HistoryFull,
    PreviousSubmissionRequired,
    OriginalUnavailable,
}
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PrintRejection {
    pub version: u8,
    pub device_id: String,
    pub request: PrintRequest,
    pub not_submitted: bool,
    pub reason: PrintRejectionReason,
}
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(untagged)]
pub enum PrintOutcome {
    Receipt(PrintReceipt),
    Refused(PrintRejection),
}
fn refused(request: &PrintRequest, reason: PrintRejectionReason) -> PrintOutcome {
    PrintOutcome::Refused(PrintRejection {
        version: 1,
        device_id: request.device_id.clone(),
        request: request.clone(),
        not_submitted: true,
        reason,
    })
}
pub(crate) trait Spooler {
    fn open(&mut self, name: &str) -> Result<PrinterTarget, u32>;
    fn begin(&mut self, document: &str) -> Result<u32, u32>;
    fn write(&mut self, bytes: &[u8]) -> Written;
    fn end(&mut self) -> Result<(), u32>;
    fn abort(&mut self) -> bool;
    fn close(&mut self) -> bool;
    fn observe(&mut self, id: Option<u32>, document: &str) -> SpoolEvidence;
}

pub struct PrintStore {
    instance: Uuid,
    root: PathBuf,
    identity_root: PathBuf,
    group_id: Option<Uuid>,
    _directories: Vec<File>,
}

fn uuid(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| !id.is_nil() && id.to_string() == value)
}
fn valid_name(value: &str) -> bool {
    !value.is_empty() && value.encode_utf16().count() <= 512 && !value.chars().any(char::is_control)
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |value| value.as_secs())
}
fn document(id: &str) -> String {
    format!("PCMRP Report {id}")
}

impl PrintRequest {
    fn validate(&self, instance: Uuid) -> Result<(), &'static str> {
        self.selection.validate(instance)?;
        if !uuid(&self.submission_id)
            || !uuid(&self.device_id)
            || !valid_name(&self.printer_name)
            || !(1..=99).contains(&self.copies)
            || !self.direct_pdf_confirmed
            || self
                .replaces
                .as_ref()
                .is_some_and(|id| !uuid(id) || *id == self.submission_id)
            || self.replaces.is_some() != self.duplicate_risk_confirmed
        {
            return Err(INVALID);
        }
        Ok(())
    }
}

fn payload(request: &PrintRequest, pdf: &[u8]) -> Vec<u8> {
    let mut value = b"\x1b%-12345X".to_vec();
    if request.copies > 1 {
        value.extend(format!("@PJL SET QTY={}\r\n", request.copies).as_bytes());
    }
    let staple = match request.staple {
        Staple::None => None,
        Staple::StapleTopLeft => Some("LEFTTOP"),
        Staple::StapleTopRight => Some("RIGHTTOP"),
        Staple::StapleDualLeft => Some("LEFTDOUBLE"),
        Staple::StapleDualTop => Some("TOPDOUBLE"),
    };
    if let Some(staple) = staple {
        value.extend(format!("@PJL SET STAPLE={staple}\r\n").as_bytes());
    }
    value.extend(b"@PJL ENTER LANGUAGE=PDF\r\n");
    value.extend(pdf);
    value.extend(b"\x1b%-12345X");
    value
}

impl PrintStore {
    pub fn new(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        Self::new_profile(app_data, instance, None, false)
    }
    #[cfg(test)]
    pub(crate) fn in_individual_group(
        app_data: &Path,
        instance: Uuid,
        group_id: Uuid,
    ) -> Result<Self, &'static str> {
        if group_id.is_nil() {
            return Err(INVALID);
        }
        Self::in_document_group(app_data, instance, group_id, false)
    }
    pub(crate) fn in_document_group(
        app_data: &Path,
        instance: Uuid,
        group_id: Uuid,
        book: bool,
    ) -> Result<Self, &'static str> {
        if group_id.is_nil() {
            return Err(INVALID);
        }
        Self::new_profile(app_data, instance, Some(group_id), book)
    }

    fn new_profile(
        app_data: &Path,
        instance: Uuid,
        group_id: Option<Uuid>,
        book: bool,
    ) -> Result<Self, &'static str> {
        let mut root = app_data.to_owned();
        let mut directories = vec![directory(&root)?];
        for part in [
            "service".to_owned(),
            "printing".into(),
            instance.to_string(),
        ] {
            root.push(part);
            match fs::create_dir(&root) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(_) => return Err(UNAVAILABLE),
            }
            directories.push(directory(&root)?);
        }
        let identity_root = root.clone();
        if let Some(group) = group_id {
            root = app_data.to_owned();
            for part in [
                "service".to_owned(),
                if book {
                    "book-printing"
                } else {
                    "work-order-printing"
                }
                .into(),
                instance.to_string(),
                group.to_string(),
                "submissions".into(),
            ] {
                root.push(part);
                match fs::create_dir(&root) {
                    Ok(()) => {}
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(_) => return Err(UNAVAILABLE),
                }
                directories.push(directory(&root)?);
            }
        }
        Ok(Self {
            instance,
            root,
            identity_root,
            group_id,
            _directories: directories,
        })
    }
    fn lock(&self) -> Result<Vec<File>, &'static str> {
        // Every profile owns the established physical-device lock through the
        // actual Windows operation, including across separate app processes.
        let roots = if self.root == self.identity_root {
            vec![&self.root]
        } else {
            vec![&self.identity_root, &self.root]
        };
        let mut held = Vec::new();
        for root in roots {
            let file = options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .open(root.join(".lock"))
                .map_err(|_| "Print work is busy or unavailable; nothing was resubmitted")?;
            information(&file, false)?;
            held.push(file);
        }
        Ok(held)
    }
    fn history_limit(&self) -> usize {
        if self.group_id.is_some() {
            500
        } else {
            HISTORY
        }
    }
    fn document_name(&self, id: &str) -> String {
        if self.group_id.is_some() {
            format!("PCMRP Work Order {id}")
        } else {
            document(id)
        }
    }
    pub(crate) fn device_id(&self) -> Result<String, &'static str> {
        let _held = self.lock()?;
        Ok(print_identity::device(&self.identity_root, self.instance)?.to_string())
    }
    fn folder(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }
    fn append(&self, id: &str, device: Uuid, event: &mut Event) -> Result<(), &'static str> {
        if event.revision >= EVENTS {
            return Err("Print observation history is full; evidence is preserved");
        }
        event.revision += 1;
        event.observed_at = now();
        write_new(
            &self.folder(id).join(format!("{:03}.bin", event.revision)),
            &seal(event, device, id, "event")?,
        )
        .map_err(|_| UNAVAILABLE)
    }
    fn load(&self, id: &str, device: Uuid) -> Result<(Intent, Event), &'static str> {
        let folder = self.folder(id);
        let _directory = directory(&folder)?;
        let intent: Intent = unseal(&folder.join("intent.bin"), device, id, "intent")?;
        intent.request.validate(self.instance)?;
        if intent.version != 1
            || intent.device_id != device
            || intent.request.device_id != device.to_string()
            || intent.request.submission_id != id
        {
            return Err(UNAVAILABLE);
        }
        let mut names = Vec::new();
        for entry in fs::read_dir(&folder).map_err(|_| UNAVAILABLE)? {
            let name = entry
                .map_err(|_| UNAVAILABLE)?
                .file_name()
                .into_string()
                .map_err(|_| UNAVAILABLE)?;
            if name != "intent.bin" {
                names.push(name);
            }
            if names.len() > EVENTS as usize {
                return Err(UNAVAILABLE);
            }
        }
        names.sort();
        let mut latest: Option<Event> = None;
        for (index, name) in names.iter().enumerate() {
            if *name != format!("{:03}.bin", index + 1) {
                return Err(UNAVAILABLE);
            }
            let event: Event = unseal(&folder.join(name), device, id, "event")?;
            if event.revision != index as u32 + 1
                || event.bytes_written > event.bytes_expected
                || event.bytes_expected
                    != intent.request.selection.artifact.byte_length
                        + payload(&intent.request, &[]).len() as u64
                || event.spool_job_id == Some(0)
                || (event.end_doc_confirmed != (event.step == Step::Submitted))
                || (event.end_doc_confirmed && event.bytes_written != event.bytes_expected)
                || latest.as_ref().is_some_and(|before| {
                    event.bytes_written < before.bytes_written
                        || (before.target.is_some() && before.target != event.target)
                        || (before.spool_job_id.is_some()
                            && before.spool_job_id != event.spool_job_id)
                        || (before.end_doc_confirmed && !event.end_doc_confirmed)
                })
            {
                return Err(UNAVAILABLE);
            }
            latest = Some(event);
        }
        Ok((intent, latest.ok_or(UNAVAILABLE)?))
    }
    fn intents(&self, device: Uuid) -> Result<Vec<(Intent, Event)>, &'static str> {
        let mut values = Vec::new();
        for entry in fs::read_dir(&self.root).map_err(|_| UNAVAILABLE)? {
            let name = entry
                .map_err(|_| UNAVAILABLE)?
                .file_name()
                .into_string()
                .map_err(|_| UNAVAILABLE)?;
            if name == ".lock" || name == "device.bin" {
                continue;
            }
            if !uuid(&name) || values.len() >= self.history_limit() {
                return Err(UNAVAILABLE);
            }
            values.push(self.load(&name, device)?);
        }
        Ok(values)
    }
    fn receipt(intent: Intent, event: Event) -> PrintReceipt {
        PrintReceipt {
            version: 1,
            device_id: intent.device_id.to_string(),
            request: intent.request,
            revision: event.revision,
            observed_at: event.observed_at,
            state: match event.step {
                Step::Intent | Step::NotSubmitted => SubmissionState::NotSubmitted,
                Step::Submitted => SubmissionState::Submitted,
                _ => SubmissionState::Uncertain,
            },
            spool_job_id: event.spool_job_id,
            bytes_expected: event.bytes_expected,
            bytes_written: event.bytes_written,
            end_doc_confirmed: event.end_doc_confirmed,
            win32_error: event.win32_error,
            cleanup_failed: event.cleanup_failed,
            spool: event.spool,
        }
    }
    pub fn printers() -> Result<Vec<PrinterQueue>, &'static str> {
        NativeSpooler::printers()
    }

    pub fn capabilities(name: &str) -> Result<PrinterCapabilities, &'static str> {
        if !valid_name(name) {
            return Err("Invalid printer name");
        }
        NativeSpooler::capabilities(name)
    }

    pub fn submit(
        &self,
        client: &Client,
        originals: &ReportStore,
        request: &PrintRequest,
    ) -> Result<PrintOutcome, &'static str> {
        self.submit_with(
            request,
            || originals.authorize_print(client, &request.selection),
            || originals.print_bytes(&request.selection),
            &mut NativeSpooler::default(),
        )
    }
    fn submit_with(
        &self,
        request: &PrintRequest,
        authorize: impl FnOnce() -> Result<(), &'static str>,
        original: impl FnOnce() -> Result<Vec<u8>, &'static str>,
        spool: &mut impl Spooler,
    ) -> Result<PrintOutcome, &'static str> {
        self.submit_in_journal(request, authorize, original, spool, None)
    }
    fn submit_linked_with(
        &self,
        request: &PrintRequest,
        authorize: impl FnOnce() -> Result<(), &'static str>,
        original: impl FnOnce() -> Result<Vec<u8>, &'static str>,
        spool: &mut impl Spooler,
        parent: &PrintStore,
    ) -> Result<PrintOutcome, &'static str> {
        if self.group_id.is_none()
            || parent.group_id.is_none()
            || self.group_id == parent.group_id
            || self.instance != parent.instance
            || self.identity_root != parent.identity_root
            || request.replaces.is_none()
        {
            return Err(INVALID);
        }
        self.submit_in_journal(request, authorize, original, spool, Some(parent))
    }
    fn submit_in_journal(
        &self,
        request: &PrintRequest,
        authorize: impl FnOnce() -> Result<(), &'static str>,
        original: impl FnOnce() -> Result<Vec<u8>, &'static str>,
        spool: &mut impl Spooler,
        foreign_parent: Option<&PrintStore>,
    ) -> Result<PrintOutcome, &'static str> {
        request.validate(self.instance)?;
        let _lock = self.lock()?;
        let device = print_identity::device(&self.identity_root, self.instance)?;
        if request.device_id != device.to_string() {
            return Err("Print intent belongs to another device; nothing was submitted");
        }
        authorize()?; // Fresh actual service actor, not the process's local SID.
        let (history, history_len) = if self.group_id.is_some() {
            // The group owner authenticates the unique ordered packet IDs and
            // preserves an attempt marker before dispatch. A damaged sibling
            // journal must never be replayed, but need not prevent an explicit
            // remaining-only dispatch of a different, never-attempted packet.
            let mut names = Vec::new();
            for entry in fs::read_dir(&self.root).map_err(|_| UNAVAILABLE)? {
                let name = entry
                    .map_err(|_| UNAVAILABLE)?
                    .file_name()
                    .into_string()
                    .map_err(|_| UNAVAILABLE)?;
                if name == ".lock" {
                    continue;
                }
                if !uuid(&name) || names.len() >= self.history_limit() {
                    return Err(UNAVAILABLE);
                }
                names.push(name);
            }
            let history = if names.contains(&request.submission_id) {
                vec![self.load(&request.submission_id, device)?]
            } else {
                Vec::new()
            };
            (history, names.len())
        } else {
            let history = self.intents(device)?;
            let count = history.len();
            (history, count)
        };
        if let Some((intent, event)) = history
            .iter()
            .find(|(intent, _)| intent.request.submission_id == request.submission_id)
        {
            if intent.request != *request {
                return Err(INVALID);
            }
            return Ok(PrintOutcome::Receipt(Self::receipt(
                intent.clone(),
                event.clone(),
            ))); // Never another Windows call.
        }
        if history_len >= self.history_limit() {
            return Ok(refused(request, PrintRejectionReason::HistoryFull));
        }
        let previous: Vec<_> = history
            .iter()
            .filter(|(intent, _)| intent.request.selection == request.selection)
            .collect();
        let linked = match (foreign_parent, request.replaces.as_ref()) {
            (Some(parent), Some(id)) => {
                // Our common physical lock already excludes parent writers.
                // Re-locking that identity would reject this legitimate read.
                let (intent, _) = parent.load(id, device)?;
                intent.request.selection == request.selection
            }
            _ => false,
        };
        match &request.replaces {
            Some(id)
                if linked
                    || previous
                        .iter()
                        .any(|(intent, _)| intent.request.submission_id == *id) => {}
            None if previous.is_empty() => {}
            _ => {
                return Ok(refused(
                    request,
                    PrintRejectionReason::PreviousSubmissionRequired,
                ))
            }
        }
        let original = match original() {
            Ok(value) => value,
            Err(_) => return Ok(refused(request, PrintRejectionReason::OriginalUnavailable)),
        };
        let bytes = payload(request, &original);
        let intent = Intent {
            version: 1,
            device_id: device,
            request: request.clone(),
        };
        let folder = self.folder(&request.submission_id);
        fs::create_dir(&folder).map_err(|_| UNAVAILABLE)?;
        let _directory = directory(&folder)?;
        write_new(
            &folder.join("intent.bin"),
            &seal(&intent, device, &request.submission_id, "intent")?,
        )?;
        let mut event = Event {
            revision: 0,
            observed_at: 0,
            step: Step::Intent,
            target: None,
            spool_job_id: None,
            bytes_expected: bytes.len() as u64,
            bytes_written: 0,
            end_doc_confirmed: false,
            win32_error: None,
            cleanup_failed: false,
            spool: None,
        };
        self.append(&request.submission_id, device, &mut event)?; // Durable before any spooler call.
        match spool.open(&request.printer_name) {
            Err(error) => {
                event.step = Step::NotSubmitted;
                event.win32_error = Some(error);
            }
            Ok(target) => {
                event.target = Some(target);
                event.step = Step::Submitting;
                self.append(&request.submission_id, device, &mut event)?; // Before StartDocPrinter.
                match spool.begin(&self.document_name(&request.submission_id)) {
                    Err(error) => {
                        event.step = Step::Uncertain;
                        event.win32_error = Some(error);
                    }
                    Ok(id) if id != 0 => {
                        event.spool_job_id = Some(id);
                        event.step = Step::Started;
                        self.append(&request.submission_id, device, &mut event)?;
                        let written = spool.write(&bytes);
                        event.bytes_written = u64::from(written.bytes);
                        event.win32_error = written.error;
                        event.step = Step::Written;
                        self.append(&request.submission_id, device, &mut event)?;
                        if written.error.is_some() || written.bytes as usize != bytes.len() {
                            event.step = Step::Uncertain;
                            event.cleanup_failed = !spool.abort();
                        } else {
                            match spool.end() {
                                Ok(()) => {
                                    event.step = Step::Submitted;
                                    event.end_doc_confirmed = true;
                                }
                                Err(error) => {
                                    event.step = Step::Uncertain;
                                    event.win32_error = Some(error);
                                    event.cleanup_failed = !spool.abort();
                                }
                            }
                        }
                    }
                    Ok(_) => {
                        event.step = Step::Uncertain;
                        event.win32_error = Some(31);
                    }
                }
                self.append(&request.submission_id, device, &mut event)?;
                event.spool = Some(spool.observe(
                    event.spool_job_id,
                    &self.document_name(&request.submission_id),
                ));
            }
        }
        event.cleanup_failed |= !spool.close();
        self.append(&request.submission_id, device, &mut event)?;
        Ok(PrintOutcome::Receipt(Self::receipt(intent, event)))
    }
    pub fn history(
        &self,
        client: &Client,
        originals: &ReportStore,
        selection: &ReportSelection,
    ) -> Result<PrintHistory, &'static str> {
        originals.authorize_print(client, selection)?;
        let receipts = self.history_with(selection)?;
        let _lock = self.lock()?;
        let device_id = print_identity::device(&self.identity_root, self.instance)?.to_string();
        Ok(PrintHistory {
            version: 1,
            device_id,
            selection: selection.clone(),
            receipts,
        })
    }
    fn history_with(&self, selection: &ReportSelection) -> Result<Vec<PrintReceipt>, &'static str> {
        selection.validate(self.instance)?;
        let _lock = self.lock()?;
        let device = print_identity::device(&self.identity_root, self.instance)?;
        Ok(self
            .intents(device)?
            .into_iter()
            .filter(|(intent, _)| intent.request.selection == *selection)
            .map(|(intent, event)| Self::receipt(intent, event))
            .collect())
    }
    pub fn observe(
        &self,
        client: &Client,
        originals: &ReportStore,
        request: &PrintRequest,
    ) -> Result<PrintReceipt, &'static str> {
        originals.authorize_print(client, &request.selection)?;
        self.observe_with(request, &mut NativeSpooler::default())
    }
    fn observe_with(
        &self,
        request: &PrintRequest,
        spool: &mut impl Spooler,
    ) -> Result<PrintReceipt, &'static str> {
        request.validate(self.instance)?;
        let _lock = self.lock()?;
        let device = print_identity::device(&self.identity_root, self.instance)?;
        if request.device_id != device.to_string() {
            return Err("Print intent belongs to another device; nothing was submitted");
        }
        let (intent, mut event) = self.load(&request.submission_id, device)?;
        if intent.request != *request {
            return Err(INVALID);
        }
        if event.revision >= EVENTS {
            return Err("Print observation history is full; evidence is preserved");
        }
        event.spool = Some(match spool.open(&request.printer_name) {
            Err(error) => SpoolEvidence::unavailable(error),
            Ok(target) if event.target.as_ref() != Some(&target) => SpoolEvidence {
                state: SpoolState::IdentityMismatch,
                ..SpoolEvidence::unavailable(0)
            },
            Ok(_) => spool.observe(
                event.spool_job_id,
                &self.document_name(&request.submission_id),
            ),
        });
        // An observed original document may recover a lost StartDoc receipt,
        // but cannot establish accepted bytes, EndDoc or physical output.
        if event.spool_job_id.is_none() {
            if let Some(evidence) = &event.spool {
                if evidence.state == SpoolState::Observed {
                    event.spool_job_id = evidence.job_id;
                }
            }
        }
        event.cleanup_failed |= !spool.close();
        self.append(&request.submission_id, device, &mut event)?;
        Ok(Self::receipt(intent, event))
    }
}

#[cfg(test)]
mod tests;
