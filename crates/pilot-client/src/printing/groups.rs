//! Ordered Work Order packets compose the existing per-original print journal.
//! Reads and exact Submit replay never continue an interrupted group.
use super::*;
use crate::reports::{IndividualOriginalGroup, IndividualPacket};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

const GROUPS: usize = 64;
const PHASES: u32 = 64;
const GROUP_UNAVAILABLE: &str =
    "Work Order print history is unavailable or changed; nothing was resubmitted";

// Same-parent publication only; do not replace an earlier immutable record.
// https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-movefileexw
fn move_new(from: &Path, to: &Path) -> Result<(), &'static str> {
    let parent = from.parent().ok_or(GROUP_UNAVAILABLE)?;
    if to.parent() != Some(parent) {
        return Err(GROUP_UNAVAILABLE);
    }
    let held = directory(parent)?;
    let physical = crate::device_files::resolved_path(&held)?;
    let from: Vec<u16> = physical
        .join(from.file_name().ok_or(GROUP_UNAVAILABLE)?)
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let to: Vec<u16> = physical
        .join(to.file_name().ok_or(GROUP_UNAVAILABLE)?)
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: both buffers are NUL-terminated and live through this synchronous
    // call; the verified parent remains held. No replace/copy/reboot flags.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(GROUP_UNAVAILABLE);
    }
    Ok(())
}
fn unpublished(name: &str) -> bool {
    name.strip_prefix(".writing-").is_some_and(uuid)
}
fn publish(folder: &Path, name: &str, bytes: &[u8]) -> Result<(), &'static str> {
    let _held = directory(folder)?;
    if bytes.len() > 192 * 1024 {
        return Err(GROUP_UNAVAILABLE);
    }
    let mut stages = 0;
    for entry in fs::read_dir(folder).map_err(|_| GROUP_UNAVAILABLE)? {
        let name = entry.map_err(|_| GROUP_UNAVAILABLE)?.file_name();
        if name.to_str().is_some_and(unpublished) {
            stages += 1;
        }
        if stages >= GROUPS {
            return Err("Unfinished group writes are full; evidence is preserved");
        }
    }
    let stage = folder.join(format!(".writing-{}", Uuid::new_v4()));
    write_new(&stage, bytes)?;
    move_new(&stage, &folder.join(name))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PrintGroupRequest {
    pub group_id: String,
    pub device_id: String,
    pub selection: ReportSelection,
    pub printer_name: String,
    pub copies: u8,
    pub staple: Staple,
    pub direct_pdf_confirmed: bool,
    pub replaces: Option<String>,
    pub replaces_revision: Option<u32>,
    pub duplicate_risk_confirmed: bool,
}
impl PrintGroupRequest {
    fn validate(&self, instance: Uuid) -> Result<(), &'static str> {
        self.packet_request(
            &self.selection,
            &self.group_id,
            self.replaces.clone(),
            self.staple.clone(),
        )
        .validate(instance)?;
        if self.replaces.is_some() != self.replaces_revision.is_some()
            || self.replaces.is_some() != self.duplicate_risk_confirmed
            || self.replaces_revision == Some(0)
        {
            return Err(INVALID);
        }
        Ok(())
    }
    fn packet_request(
        &self,
        selection: &ReportSelection,
        id: &str,
        replaces: Option<String>,
        staple: Staple,
    ) -> PrintRequest {
        PrintRequest {
            submission_id: id.into(),
            device_id: self.device_id.clone(),
            selection: selection.clone(),
            printer_name: self.printer_name.clone(),
            copies: self.copies,
            staple,
            direct_pdf_confirmed: self.direct_pdf_confirmed,
            duplicate_risk_confirmed: replaces.is_some(),
            replaces,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Admission {
    version: u8,
    ordinal: u32,
    request: PrintGroupRequest,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PacketPlan {
    packet: IndividualPacket,
    submission_id: String,
    replaces: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    version: u8,
    packet_hashes: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Phase {
    revision: u32,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PrintGroupPacket {
    pub part_number: String,
    pub qty: u64,
    pub has_drawing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub book_sections: Option<Vec<String>>,
    pub request: PrintRequest,
    pub attempted: bool,
    pub receipt: Option<PrintReceipt>,
    pub journal_unavailable: bool,
    pub refused: Option<PrintRejectionReason>,
}
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PrintGroupStatus {
    pub version: u8,
    pub request: PrintGroupRequest,
    pub ordinal: u32,
    pub revision: u32,
    pub admitted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_cancelled: Option<bool>,
    pub packets: Vec<PrintGroupPacket>,
}
#[derive(Serialize)]
pub struct PrintGroupHead {
    pub group_id: String,
    pub ordinal: u32,
    pub revision: u32,
    pub admitted: bool,
    pub packet_count: usize,
    pub attempted: usize,
    pub submitted: usize,
    pub uncertain: usize,
}
#[derive(Serialize)]
pub struct PrintGroupHistory {
    pub version: u8,
    pub device_id: String,
    pub selection: ReportSelection,
    pub groups: Vec<PrintGroupHead>,
}

/// Private paths are derived only from the enrolled instance and canonical UUIDs.
pub struct PrintGroupStore {
    book: bool,
    app_data: PathBuf,
    root: PathBuf,
    instance: Uuid,
    _directories: Vec<File>,
}
impl PrintGroupStore {
    pub fn new(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        Self::new_profile(app_data, instance, false)
    }
    pub fn new_book(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        Self::new_profile(app_data, instance, true)
    }
    fn new_profile(app_data: &Path, instance: Uuid, book: bool) -> Result<Self, &'static str> {
        if instance.is_nil() {
            return Err(INVALID);
        }
        let mut root = app_data.to_owned();
        let mut directories = vec![directory(&root)?];
        for part in [
            "service".into(),
            if book {
                "book-printing"
            } else {
                "work-order-printing"
            }
            .into(),
            instance.to_string(),
        ] {
            root.push(part);
            match fs::create_dir(&root) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(_) => return Err(GROUP_UNAVAILABLE),
            }
            directories.push(directory(&root)?);
        }
        Ok(Self {
            book,
            app_data: app_data.into(),
            root,
            instance,
            _directories: directories,
        })
    }
    fn lock(&self) -> Result<File, &'static str> {
        let file = options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(self.root.join(".lock"))
            .map_err(|_| "Work Order printing is busy; read its history before continuing")?;
        information(&file, false)?;
        Ok(file)
    }
    fn ids(&self) -> Result<Vec<String>, &'static str> {
        let mut ids = Vec::new();
        let mut unfinished = 0;
        for entry in fs::read_dir(&self.root).map_err(|_| GROUP_UNAVAILABLE)? {
            let name = entry
                .map_err(|_| GROUP_UNAVAILABLE)?
                .file_name()
                .into_string()
                .map_err(|_| GROUP_UNAVAILABLE)?;
            if name == ".lock" {
                continue;
            }
            // An unpublished admission has never been eligible for Windows.
            // Keep its bytes as evidence without adopting it as group history.
            if name.strip_prefix(".admitting-").is_some_and(uuid) {
                unfinished += 1;
                if unfinished > GROUPS {
                    return Err(GROUP_UNAVAILABLE);
                }
                continue;
            }
            if !uuid(&name) || ids.len() >= GROUPS {
                return Err(GROUP_UNAVAILABLE);
            }
            ids.push(name);
        }
        Ok(ids)
    }
    fn device(&self) -> Result<Uuid, &'static str> {
        let store = PrintStore::new(&self.app_data, self.instance)?;
        if !self.ids()?.is_empty()
            && !store
                .identity_root
                .join("device.bin")
                .try_exists()
                .map_err(|_| GROUP_UNAVAILABLE)?
        {
            return Err(GROUP_UNAVAILABLE);
        }
        Uuid::parse_str(&store.device_id()?).map_err(|_| GROUP_UNAVAILABLE)
    }
    fn admission(&self, id: &str, device: Uuid) -> Result<Admission, &'static str> {
        if !uuid(id) {
            return Err(INVALID);
        }
        let folder = self.root.join(id);
        let _held = directory(&folder)?;
        let value: Admission =
            unseal(&folder.join("admission.bin"), device, id, "group-admission")?;
        value.request.validate(self.instance)?;
        if value.version != 1
            || value.ordinal == 0
            || value.ordinal > GROUPS as u32
            || value.request.group_id != id
            || value.request.device_id != device.to_string()
        {
            return Err(GROUP_UNAVAILABLE);
        }
        Ok(value)
    }
    fn packet_kind(index: usize) -> String {
        format!("group-packet-{index:03}")
    }
    fn packet_path(folder: &Path, index: usize) -> PathBuf {
        folder.join(format!("packet-{index:03}.bin"))
    }
    fn plan(
        &self,
        admission: &Admission,
        device: Uuid,
    ) -> Result<Option<Vec<PacketPlan>>, &'static str> {
        let id = &admission.request.group_id;
        let folder = self.root.join(id);
        let _held = directory(&folder)?;
        let has_header = folder
            .join("header.bin")
            .try_exists()
            .map_err(|_| GROUP_UNAVAILABLE)?;
        let mut packet_files = Vec::new();
        let mut unfinished = 0;
        for (entry_index, entry) in fs::read_dir(&folder)
            .map_err(|_| GROUP_UNAVAILABLE)?
            .enumerate()
        {
            if entry_index >= 1700 {
                return Err(GROUP_UNAVAILABLE);
            }
            let name = entry
                .map_err(|_| GROUP_UNAVAILABLE)?
                .file_name()
                .into_string()
                .map_err(|_| GROUP_UNAVAILABLE)?;
            if unpublished(&name) {
                unfinished += 1;
                if unfinished > GROUPS {
                    return Err(GROUP_UNAVAILABLE);
                }
                continue;
            }
            match name.as_str() {
                "admission.bin" | "header.bin" => {}
                "submissions" if has_header => {}
                _ if (name.starts_with("phase-")
                    || name.starts_with("attempt-")
                    || name.starts_with("refused-"))
                    && has_header => {}
                _ if self.book
                    && (name == "dispatch.lock" || name.starts_with("cancel-"))
                    && has_header => {}
                _ if name.starts_with("packet-") => packet_files.push(name),
                _ => return Err(GROUP_UNAVAILABLE),
            }
            if packet_files.len() > 500 {
                return Err(GROUP_UNAVAILABLE);
            }
        }
        packet_files.sort();
        for (index, name) in packet_files.iter().enumerate() {
            if *name != format!("packet-{index:03}.bin") {
                return Err(GROUP_UNAVAILABLE);
            }
        }
        if !has_header {
            // Partial admission is readable but cannot dispatch. Never infer
            // absence of Windows work if any submission journal is present.
            return Ok(None);
        }
        let header: Header = unseal(&folder.join("header.bin"), device, id, "group-header")?;
        if header.version != 1
            || header.packet_hashes.is_empty()
            || header.packet_hashes.len() != packet_files.len()
        {
            return Err(GROUP_UNAVAILABLE);
        }
        let mut plans = Vec::new();
        let mut ids = HashSet::new();
        for (index, hash) in header.packet_hashes.iter().enumerate() {
            let path = Self::packet_path(&folder, index);
            let (_file, bytes) = read(&path, 128 * 1024)?;
            if format!("{:x}", Sha256::digest(bytes)) != *hash {
                return Err(GROUP_UNAVAILABLE);
            }
            let plan: PacketPlan = unseal(&path, device, id, &Self::packet_kind(index))?;
            if !uuid(&plan.submission_id)
                || !ids.insert(plan.submission_id.clone())
                || plan.replaces.as_ref().is_some_and(|id| !uuid(id))
            {
                return Err(GROUP_UNAVAILABLE);
            }
            plans.push(plan);
        }
        if plans
            .iter()
            .any(|plan| plan.packet.book_sections.is_some() != self.book)
        {
            return Err(GROUP_UNAVAILABLE);
        }
        IndividualOriginalGroup {
            selection: admission.request.selection.clone(),
            packets: plans.iter().map(|plan| plan.packet.clone()).collect(),
        }
        .validate(self.instance)?;
        Ok(Some(plans))
    }
    fn phase(&self, id: &str, device: Uuid) -> Result<u32, &'static str> {
        let folder = self.root.join(id);
        let mut names = Vec::new();
        for entry in fs::read_dir(&folder).map_err(|_| GROUP_UNAVAILABLE)? {
            let name = entry
                .map_err(|_| GROUP_UNAVAILABLE)?
                .file_name()
                .into_string()
                .map_err(|_| GROUP_UNAVAILABLE)?;
            if name.starts_with("phase-") {
                names.push(name);
            }
            if names.len() > PHASES as usize {
                return Err(GROUP_UNAVAILABLE);
            }
        }
        names.sort();
        for (index, name) in names.iter().enumerate() {
            if *name != format!("phase-{:03}.bin", index + 1) {
                return Err(GROUP_UNAVAILABLE);
            }
            let phase: Phase = unseal(&folder.join(name), device, id, "group-phase")?;
            if phase.revision != index as u32 + 1 {
                return Err(GROUP_UNAVAILABLE);
            }
        }
        Ok(names.len() as u32)
    }
    fn status_with(
        &self,
        admission: &Admission,
        device: Uuid,
    ) -> Result<PrintGroupStatus, &'static str> {
        let request = &admission.request;
        let _directory = directory(&self.root.join(&request.group_id))?;
        let plan = self.plan(admission, device)?;
        let mut result = PrintGroupStatus {
            version: 1,
            request: request.clone(),
            ordinal: admission.ordinal,
            revision: 1,
            admitted: plan.is_some(),
            remaining_cancelled: self.book.then_some(false),
            packets: Vec::new(),
        };
        if let Some(plans) = plan {
            result.revision += 1; // A completed header advances partial admission.
            let phase = self.phase(&request.group_id, device)?;
            result.revision += phase * if self.book { 2 } else { 1 };
            if self.book && phase > 0 {
                let folder = self.root.join(&request.group_id);
                let cancelled = self.cancelled(&folder, &request.group_id, device, phase)?;
                result.remaining_cancelled = Some(cancelled);
                result.revision += u32::from(cancelled);
            }
            let store = PrintStore::in_document_group(
                &self.app_data,
                self.instance,
                Uuid::parse_str(&request.group_id).map_err(|_| INVALID)?,
                self.book,
            )?;
            let _lock = store.lock()?;
            let mut journal_ids = HashSet::new();
            for entry in fs::read_dir(&store.root).map_err(|_| GROUP_UNAVAILABLE)? {
                let name = entry
                    .map_err(|_| GROUP_UNAVAILABLE)?
                    .file_name()
                    .into_string()
                    .map_err(|_| GROUP_UNAVAILABLE)?;
                if name == ".lock" {
                    continue;
                }
                if !uuid(&name) || journal_ids.len() >= 500 {
                    return Err(GROUP_UNAVAILABLE);
                }
                journal_ids.insert(name);
            }
            let mut allowed = HashSet::from([
                "admission.bin".to_owned(),
                "header.bin".into(),
                "submissions".into(),
            ]);
            for revision in 1..=phase {
                allowed.insert(format!("phase-{revision:03}.bin"));
                if self.book
                    && self.cancelled(
                        &self.root.join(&request.group_id),
                        &request.group_id,
                        device,
                        revision,
                    )?
                {
                    allowed.insert(format!("cancel-{revision:03}.bin"));
                }
            }
            if self.book {
                allowed.insert("dispatch.lock".into());
            }
            for (index, plan) in plans.into_iter().enumerate() {
                allowed.insert(format!("packet-{index:03}.bin"));
                let selection = ReportSelection {
                    context: request.selection.context.clone(),
                    job_id: request.selection.job_id.clone(),
                    artifact: plan.packet.artifact.clone(),
                };
                let expected = request.packet_request(
                    &selection,
                    &plan.submission_id,
                    plan.replaces,
                    if plan.packet.book_staple == Some(false) {
                        Staple::None
                    } else {
                        request.staple.clone()
                    },
                );
                expected.validate(self.instance)?;
                if request.replaces.is_none() && expected.replaces.is_some() {
                    return Err(GROUP_UNAVAILABLE);
                }
                let folder = self.root.join(&request.group_id);
                let attempt_name = format!("attempt-{index:03}.bin");
                let attempted = folder
                    .join(&attempt_name)
                    .try_exists()
                    .map_err(|_| GROUP_UNAVAILABLE)?;
                if attempted {
                    let saved: String = unseal(
                        &folder.join(&attempt_name),
                        device,
                        &request.group_id,
                        &attempt_name,
                    )?;
                    if saved != expected.submission_id {
                        return Err(GROUP_UNAVAILABLE);
                    }
                    result.revision += 1;
                    allowed.insert(attempt_name);
                }
                let refused_name = format!("refused-{index:03}.bin");
                let refused: Option<PrintRejectionReason> = if folder
                    .join(&refused_name)
                    .try_exists()
                    .map_err(|_| GROUP_UNAVAILABLE)?
                {
                    if !attempted {
                        return Err(GROUP_UNAVAILABLE);
                    }
                    result.revision += 1;
                    allowed.insert(refused_name.clone());
                    Some(unseal(
                        &folder.join(&refused_name),
                        device,
                        &request.group_id,
                        &refused_name,
                    )?)
                } else {
                    None
                };
                let has_journal = journal_ids.remove(&plan.submission_id);
                if has_journal && !attempted {
                    return Err(GROUP_UNAVAILABLE);
                }
                let (receipt, journal_unavailable, event_revision) = if has_journal {
                    match store.load(&plan.submission_id, device) {
                        Ok((intent, event)) => {
                            if intent.request != expected {
                                return Err(GROUP_UNAVAILABLE);
                            }
                            let revision = event.revision;
                            (Some(PrintStore::receipt(intent, event)), false, revision)
                        }
                        Err(_) => {
                            // The marker still proves an attempted ID. Preserve
                            // its damaged/incomplete primitive journal and never
                            // pass that ID to Submit again. Only untouched IDs
                            // may proceed after explicit risk acknowledgement.
                            let mut count = 0;
                            let path = store.folder(&plan.submission_id);
                            let _guard = directory(&path)?;
                            for entry in fs::read_dir(&path).map_err(|_| GROUP_UNAVAILABLE)? {
                                let name = entry
                                    .map_err(|_| GROUP_UNAVAILABLE)?
                                    .file_name()
                                    .into_string()
                                    .map_err(|_| GROUP_UNAVAILABLE)?;
                                if name == "intent.bin" {
                                    continue;
                                }
                                count += 1;
                                if count > EVENTS {
                                    return Err(GROUP_UNAVAILABLE);
                                }
                            }
                            (None, true, count)
                        }
                    }
                } else {
                    (None, false, 0)
                };
                if receipt.is_some() && (!attempted || refused.is_some()) {
                    return Err(GROUP_UNAVAILABLE);
                }
                result.revision += event_revision;
                result.packets.push(PrintGroupPacket {
                    part_number: plan.packet.part_number,
                    qty: plan.packet.qty,
                    has_drawing: plan.packet.has_drawing,
                    book_sections: plan.packet.book_sections,
                    request: expected,
                    attempted,
                    receipt,
                    journal_unavailable,
                    refused,
                });
            }
            if !journal_ids.is_empty() {
                return Err(GROUP_UNAVAILABLE);
            }
            for entry in
                fs::read_dir(self.root.join(&request.group_id)).map_err(|_| GROUP_UNAVAILABLE)?
            {
                let name = entry
                    .map_err(|_| GROUP_UNAVAILABLE)?
                    .file_name()
                    .into_string()
                    .map_err(|_| GROUP_UNAVAILABLE)?;
                if !allowed.contains(&name) && !unpublished(&name) {
                    return Err(GROUP_UNAVAILABLE);
                }
            }
        }
        Ok(result)
    }
    fn all(&self, device: Uuid) -> Result<Vec<Admission>, &'static str> {
        let mut values = self
            .ids()?
            .iter()
            .map(|id| self.admission(id, device))
            .collect::<Result<Vec<_>, _>>()?;
        values.sort_by_key(|value| value.ordinal);
        for (index, value) in values.iter().enumerate() {
            if value.ordinal != index as u32 + 1 {
                return Err(GROUP_UNAVAILABLE);
            }
            // Also fail closed on any changed/foreign retained group.
            self.status_with(value, device)?;
        }
        Ok(values)
    }
    fn admit(
        &self,
        request: &PrintGroupRequest,
        group: &IndividualOriginalGroup,
        device: Uuid,
    ) -> Result<bool, &'static str> {
        request.validate(self.instance)?;
        group.validate(self.instance)?;
        if request.device_id != device.to_string() || request.selection != group.selection {
            return Err(INVALID);
        }
        let all = self.all(device)?;
        if let Some(old) = all
            .iter()
            .find(|value| value.request.group_id == request.group_id)
        {
            if old.request != *request {
                return Err(INVALID);
            }
            return Ok(false);
        }
        if all.len() >= GROUPS {
            return Err("Work Order print history is full; evidence is preserved");
        }
        let latest = all
            .iter()
            .rev()
            .find(|value| value.request.selection == request.selection);
        let parent = match (latest, request.replaces.as_ref()) {
            (None, None) => None,
            (Some(value), Some(id)) if value.request.group_id == *id => {
                let status = self.status_with(value, device)?;
                if !status.admitted
                    || Some(status.revision) != request.replaces_revision
                    || !request.duplicate_risk_confirmed
                {
                    return Err("Print history changed; review the latest group and confirm duplicate risk again");
                }
                Some(status)
            }
            _ => {
                return Err("Review the latest print group before creating a retained-PDF reprint")
            }
        };
        let admission = Admission {
            version: 1,
            ordinal: all.len() as u32 + 1,
            request: request.clone(),
        };
        if fs::read_dir(&self.root)
            .map_err(|_| GROUP_UNAVAILABLE)?
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| name.starts_with(".admitting-"))
            })
            .take(GROUPS)
            .count()
            >= GROUPS
        {
            return Err("Unfinished print admissions are full; evidence is preserved");
        }
        // Publish the initial admission by directory rename only after its
        // bounded sealed record is durable. A torn unpublished stage cannot
        // poison canonical history or be mistaken for a print-eligible group.
        let stage = self.root.join(format!(".admitting-{}", Uuid::new_v4()));
        fs::create_dir(&stage).map_err(|_| GROUP_UNAVAILABLE)?;
        let held_stage = directory(&stage)?;
        write_new(
            &stage.join("admission.bin"),
            &seal(&admission, device, &request.group_id, "group-admission")?,
        )?;
        drop(held_stage);
        move_new(&stage, &self.root.join(&request.group_id))?;
        self.write_plan(&admission, group, parent.as_ref(), device)?;
        Ok(true)
    }
    fn write_plan(
        &self,
        admission: &Admission,
        group: &IndividualOriginalGroup,
        parent: Option<&PrintGroupStatus>,
        device: Uuid,
    ) -> Result<(), &'static str> {
        let request = &admission.request;
        let folder = self.root.join(&request.group_id);
        let _held = directory(&folder)?;
        if parent.is_some_and(|value| value.packets.len() != group.packets.len()) {
            return Err(GROUP_UNAVAILABLE);
        }
        let mut hashes = Vec::new();
        for (index, packet) in group.packets.iter().enumerate() {
            let previous = parent.and_then(|value| value.packets.get(index));
            if previous.is_some_and(|row| row.request.selection != group.packet_selection(packet)) {
                return Err(GROUP_UNAVAILABLE);
            }
            let path = Self::packet_path(&folder, index);
            let replaces = previous
                .and_then(|row| row.receipt.as_ref())
                .map(|receipt| receipt.request.submission_id.clone());
            let bytes = if path.try_exists().map_err(|_| GROUP_UNAVAILABLE)? {
                // Explicit recovery preserves already allocated UUIDs and bytes.
                let old: PacketPlan =
                    unseal(&path, device, &request.group_id, &Self::packet_kind(index))?;
                if old.packet != *packet || old.replaces != replaces || !uuid(&old.submission_id) {
                    return Err(GROUP_UNAVAILABLE);
                }
                read(&path, 128 * 1024)?.1
            } else {
                let plan = PacketPlan {
                    packet: packet.clone(),
                    submission_id: Uuid::new_v4().to_string(),
                    replaces,
                };
                let bytes = seal(&plan, device, &request.group_id, &Self::packet_kind(index))?;
                if bytes.len() > 128 * 1024 {
                    return Err(GROUP_UNAVAILABLE);
                }
                publish(&folder, &format!("packet-{index:03}.bin"), &bytes)?;
                bytes
            };
            if bytes.len() > 128 * 1024 {
                return Err(GROUP_UNAVAILABLE);
            }
            hashes.push(format!("{:x}", Sha256::digest(bytes)));
        }
        // Last durable admission write, before original verification or Windows.
        let header = Header {
            version: 1,
            packet_hashes: hashes,
        };
        publish(
            &folder,
            "header.bin",
            &seal(&header, device, &request.group_id, "group-header")?,
        )?;
        Ok(())
    }

    fn matching_status(
        &self,
        request: &PrintGroupRequest,
        group: &IndividualOriginalGroup,
        device: Uuid,
    ) -> Result<PrintGroupStatus, &'static str> {
        group.validate(self.instance)?;
        if request.selection != group.selection || request.device_id != device.to_string() {
            return Err(INVALID);
        }
        let admission = self.admission(&request.group_id, device)?;
        if admission.request != *request {
            return Err(INVALID);
        }
        let status = self.status_with(&admission, device)?;
        if status.admitted
            && (status.packets.len() != group.packets.len()
                || status
                    .packets
                    .iter()
                    .zip(&group.packets)
                    .any(|(saved, packet)| {
                        saved.part_number != packet.part_number
                            || saved.qty != packet.qty
                            || saved.has_drawing != packet.has_drawing
                            || saved.book_sections != packet.book_sections
                            || saved.request.staple
                                != if packet.book_staple == Some(false) {
                                    Staple::None
                                } else {
                                    request.staple.clone()
                                }
                            || saved.request.selection != group.packet_selection(packet)
                    }))
        {
            return Err(GROUP_UNAVAILABLE);
        }
        Ok(status)
    }
    fn cancelled(
        &self,
        folder: &Path,
        id: &str,
        device: Uuid,
        phase: u32,
    ) -> Result<bool, &'static str> {
        let name = format!("cancel-{phase:03}.bin");
        let path = folder.join(&name);
        if !path.try_exists().map_err(|_| GROUP_UNAVAILABLE)? {
            return Ok(false);
        }
        let record: Phase = unseal(&path, device, id, &name)?;
        if record.revision != phase || phase == 0 {
            return Err(GROUP_UNAVAILABLE);
        }
        Ok(true)
    }

    fn dispatch_lock(folder: &Path) -> Result<File, &'static str> {
        let file = options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(folder.join("dispatch.lock"))
            .map_err(|_| "Print dispatch is updating. Check its status and try again.")?;
        information(&file, false)?;
        Ok(file)
    }

    pub fn cancel_remaining(
        &self,
        client: &Client,
        originals: &ReportStore,
        selection: &ReportSelection,
        group_id: &str,
    ) -> Result<bool, &'static str> {
        if !self.book || !uuid(group_id) {
            return Err(INVALID);
        }
        originals.print_group(client, selection, true)?;
        let device = self.device()?;
        let admission = self.admission(group_id, device)?;
        if admission.request.selection != *selection || self.plan(&admission, device)?.is_none() {
            return Err(INVALID);
        }
        self.mark_cancelled(group_id, device)
    }

    fn mark_cancelled(&self, group_id: &str, device: Uuid) -> Result<bool, &'static str> {
        let folder = self.root.join(group_id);
        let _held = directory(&folder)?;
        let _dispatch = Self::dispatch_lock(&folder)?;
        let phase = self.phase(group_id, device)?;
        if phase == 0 {
            return Err("Print dispatch has not started. Check its status and try again.");
        }
        if !self.cancelled(&folder, group_id, device, phase)? {
            let name = format!("cancel-{phase:03}.bin");
            publish(
                &folder,
                &name,
                &seal(&Phase { revision: phase }, device, group_id, &name)?,
            )?;
        }
        Ok(true)
    }

    fn run_with(
        &self,
        request: &PrintGroupRequest,
        group: &IndividualOriginalGroup,
        device: Uuid,
        resume: Option<(u32, bool)>,
        mut retain: impl FnMut(&ReportSelection) -> Result<(), &'static str>,
        mut submit: impl FnMut(
            &PrintStore,
            &PrintRequest,
            Option<&PrintStore>,
        ) -> Result<PrintOutcome, &'static str>,
    ) -> Result<PrintGroupStatus, &'static str> {
        let folder = self.root.join(&request.group_id);
        let _directory = directory(&folder)?;
        let dispatch = self
            .book
            .then(|| Self::dispatch_lock(&folder))
            .transpose()?;
        if let Some((revision, confirmed)) = resume {
            self.resume_with(request, group, device, revision, confirmed)?;
        }
        let status = self.matching_status(request, group, device)?;
        if !status.admitted {
            return Err("Group admission is incomplete; explicitly resume it before printing");
        }
        if status.packets.iter().all(|row| row.attempted) {
            return Ok(status);
        }
        let phase = self.phase(&request.group_id, device)?;
        if phase >= PHASES {
            return Err("Group recovery history is full; evidence is preserved");
        }
        publish(
            &folder,
            &format!("phase-{:03}.bin", phase + 1),
            &seal(
                &Phase {
                    revision: phase + 1,
                },
                device,
                &request.group_id,
                "group-phase",
            )?,
        )?;
        drop(dispatch);
        // No Windows operation until the whole ordered packet set is retained.
        for packet in &status.packets {
            retain(&packet.request.selection)?;
        }
        let store = PrintStore::in_document_group(
            &self.app_data,
            self.instance,
            Uuid::parse_str(&request.group_id).map_err(|_| INVALID)?,
            self.book,
        )?;
        let parent = request
            .replaces
            .as_ref()
            .map(|id| {
                PrintStore::in_document_group(
                    &self.app_data,
                    self.instance,
                    Uuid::parse_str(id).map_err(|_| INVALID)?,
                    self.book,
                )
            })
            .transpose()?;
        for (index, packet) in status
            .packets
            .iter()
            .enumerate()
            .filter(|(_, row)| !row.attempted)
        {
            let dispatch = self
                .book
                .then(|| Self::dispatch_lock(&folder))
                .transpose()?;
            if self.book && self.cancelled(&folder, &request.group_id, device, phase + 1)? {
                break;
            }
            let name = format!("attempt-{index:03}.bin");
            // An interrupted/refused attempt is never retried by Resume, even
            // if no per-original receipt was returned to this coordinator.
            publish(
                &folder,
                &name,
                &seal(
                    &packet.request.submission_id,
                    device,
                    &request.group_id,
                    &name,
                )?,
            )?;
            drop(dispatch);
            let previous = if packet.request.replaces.is_some() {
                parent.as_ref()
            } else {
                None
            };
            match submit(&store, &packet.request, previous)? {
                PrintOutcome::Receipt(receipt) => {
                    if receipt.request != packet.request {
                        return Err(GROUP_UNAVAILABLE);
                    }
                    if receipt.state != SubmissionState::Submitted || receipt.cleanup_failed {
                        break;
                    }
                }
                PrintOutcome::Refused(refusal) => {
                    if refusal.request != packet.request || !refusal.not_submitted {
                        return Err(GROUP_UNAVAILABLE);
                    }
                    let name = format!("refused-{index:03}.bin");
                    publish(
                        &folder,
                        &name,
                        &seal(&refusal.reason, device, &request.group_id, &name)?,
                    )?;
                    break;
                }
            }
        }
        self.matching_status(request, group, device)
    }
    fn native_submit(
        client: &Client,
        originals: &ReportStore,
        store: &PrintStore,
        request: &PrintRequest,
        parent: Option<&PrintStore>,
    ) -> Result<PrintOutcome, &'static str> {
        match parent {
            Some(parent) => store.submit_linked_with(
                request,
                || originals.authorize_print(client, &request.selection),
                || originals.print_bytes(&request.selection),
                &mut NativeSpooler::default(),
                parent,
            ),
            None => store.submit(client, originals, request),
        }
    }
    pub fn submit(
        &self,
        client: &Client,
        originals: &ReportStore,
        request: &PrintGroupRequest,
    ) -> Result<PrintGroupStatus, &'static str> {
        request.validate(self.instance)?;
        let group = originals.print_group(client, &request.selection, self.book)?;
        let _held = self.lock()?;
        let device = self.device()?;
        if self.book && (request.device_id != device.to_string() || request.replaces.is_some()) {
            return Err(INVALID);
        }
        if !self.admit(request, &group, device)? {
            return self.matching_status(request, &group, device);
        }
        if self.book {
            // The exact local intent exists before requesting shared ownership.
            // Losing that acknowledgement must not orphan the backend claim.
            originals.claim_book_print(
                client,
                &request.selection,
                device,
                Uuid::parse_str(&request.group_id).map_err(|_| INVALID)?,
            )?;
        }
        self.run_with(
            request,
            &group,
            device,
            None,
            |selection| {
                originals.retain(client, selection)?;
                originals.print_bytes(selection).map(|_| ())
            },
            |store, packet, parent| Self::native_submit(client, originals, store, packet, parent),
        )
    }
    fn resume_with(
        &self,
        request: &PrintGroupRequest,
        group: &IndividualOriginalGroup,
        device: Uuid,
        expected_revision: u32,
        remaining_risk_confirmed: bool,
    ) -> Result<(), &'static str> {
        let status = self.matching_status(request, group, device)?;
        let all = self.all(device)?;
        if all
            .iter()
            .rev()
            .find(|value| value.request.selection == request.selection)
            .is_none_or(|value| value.request != *request)
            || status.revision != expected_revision
        {
            return Err("Print history changed; read the latest group before resuming");
        }
        if status.packets.iter().any(|row| {
            row.attempted
                && row.receipt.as_ref().is_none_or(|receipt| {
                    receipt.state != SubmissionState::Submitted || receipt.cleanup_failed
                })
        }) && !remaining_risk_confirmed
        {
            return Err("Review uncertain or refused packets before continuing only the unattempted remainder");
        }
        if !status.admitted {
            let admission = self.admission(&request.group_id, device)?;
            let parent = request
                .replaces
                .as_ref()
                .map(|id| self.status_with(&self.admission(id, device)?, device))
                .transpose()?;
            if parent
                .as_ref()
                .is_some_and(|value| Some(value.revision) != request.replaces_revision)
            {
                return Err(
                    "Parent print history changed; preserve this admission and review a new group",
                );
            }
            self.write_plan(&admission, group, parent.as_ref(), device)?;
        }
        Ok(())
    }
    pub fn resume(
        &self,
        client: &Client,
        originals: &ReportStore,
        request: &PrintGroupRequest,
        expected_revision: u32,
        remaining_risk_confirmed: bool,
    ) -> Result<PrintGroupStatus, &'static str> {
        request.validate(self.instance)?;
        let group = originals.print_group(client, &request.selection, self.book)?;
        let _held = self.lock()?;
        let device = self.device()?;
        if self.book {
            // Do not acquire a new claim from an arbitrary resume request.
            if self.admission(&request.group_id, device)?.request != *request {
                return Err(INVALID);
            }
            originals.claim_book_print(
                client,
                &request.selection,
                device,
                Uuid::parse_str(&request.group_id).map_err(|_| INVALID)?,
            )?;
        }
        self.run_with(
            request,
            &group,
            device,
            Some((expected_revision, remaining_risk_confirmed)),
            |selection| {
                originals.retain(client, selection)?;
                originals.print_bytes(selection).map(|_| ())
            },
            |store, packet, parent| Self::native_submit(client, originals, store, packet, parent),
        )
    }

    pub fn history(
        &self,
        client: &Client,
        originals: &ReportStore,
        selection: &ReportSelection,
    ) -> Result<PrintGroupHistory, &'static str> {
        originals.print_group(client, selection, self.book)?;
        let _held = self.lock()?;
        let device = self.device()?;
        let mut groups = Vec::new();
        for admission in self
            .all(device)?
            .iter()
            .filter(|value| value.request.selection == *selection)
        {
            let status = self.status_with(admission, device)?;
            groups.push(PrintGroupHead {
                group_id: admission.request.group_id.clone(),
                ordinal: admission.ordinal,
                revision: status.revision,
                admitted: status.admitted,
                packet_count: status.packets.len(),
                attempted: status.packets.iter().filter(|row| row.attempted).count(),
                submitted: status
                    .packets
                    .iter()
                    .filter(|row| {
                        row.receipt
                            .as_ref()
                            .is_some_and(|r| r.state == SubmissionState::Submitted)
                    })
                    .count(),
                uncertain: status
                    .packets
                    .iter()
                    .filter(|row| {
                        row.attempted
                            && ((row.receipt.is_none() && row.refused.is_none())
                                || row
                                    .receipt
                                    .as_ref()
                                    .is_some_and(|r| r.state == SubmissionState::Uncertain))
                    })
                    .count(),
            });
        }
        Ok(PrintGroupHistory {
            version: 1,
            device_id: device.to_string(),
            selection: selection.clone(),
            groups,
        })
    }
    pub fn status(
        &self,
        client: &Client,
        originals: &ReportStore,
        selection: &ReportSelection,
        group_id: &str,
    ) -> Result<PrintGroupStatus, &'static str> {
        if !uuid(group_id) {
            return Err(INVALID);
        }
        let group = originals.print_group(client, selection, self.book)?;
        let _held = self.lock()?;
        let device = self.device()?;
        let admission = self.admission(group_id, device)?;
        if admission.request.selection != *selection {
            return Err(INVALID);
        }
        self.matching_status(&admission.request, &group, device)
    }
}

#[cfg(test)]
mod tests;
