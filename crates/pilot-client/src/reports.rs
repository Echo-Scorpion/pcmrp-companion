//! Verified Report and Individual originals; no caller-selected filesystem paths.
use crate::{
    device_files::{directory, information, options, read, resolved_path, write_new},
    viewer, Client, Reply, Request, ServiceContext,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use uuid::Uuid;

const CHUNK: u64 = 2 * 1024 * 1024;
const LIMIT: u64 = 64 * 1024 * 1024;
const RESPONSE_LIMIT: usize = 3 * 1024 * 1024;
const INVALID: &str = "PDF content does not match the selected original";
const UNAVAILABLE: &str = "Device PDF original is unavailable or changed";

#[derive(Clone, Copy, PartialEq)]
enum DocumentKind {
    Report,
    Individual,
    Book,
}
impl DocumentKind {
    fn directory(self) -> &'static str {
        match self {
            Self::Report => "reports",
            Self::Individual => "work-orders",
            Self::Book => "books",
        }
    }
    fn content_path(self) -> &'static str {
        match self {
            Self::Report => "/reports/pdf-content",
            Self::Individual => "/work-orders/pdf-content",
            Self::Book => "/books/pdf-content",
        }
    }
    fn status_path(self) -> &'static str {
        match self {
            Self::Report => "/reports/job-status",
            Self::Individual => "/work-orders/job-status",
            Self::Book => "/books/job-status",
        }
    }
    fn cache_entries(self) -> usize {
        match self {
            Self::Report => 64,
            // One complete 500-packet group, its merged original and bounded
            // partial headroom. Existing originals/partials are never evicted.
            Self::Individual => 512,
            Self::Book => 2048,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ReportOriginal {
    pub version: u8,
    pub artifact_id: String,
    pub sha256: String,
    pub byte_length: u64,
    pub page_count: u32,
    pub page_sizes: Vec<[f64; 2]>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ReportSelection {
    pub context: ServiceContext,
    pub job_id: String,
    pub artifact: ReportOriginal,
}

fn identity(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| !id.is_nil() && id.simple().to_string() == value)
}

impl ReportSelection {
    pub(crate) fn validate(&self, instance: Uuid) -> Result<(), &'static str> {
        let original = &self.artifact;
        if original.version != 1
            || !self.context.valid_for(instance)
            || !identity(&self.job_id)
            || !identity(&original.artifact_id)
            || original.sha256.len() != 64
            || !original
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || !(1..=LIMIT).contains(&original.byte_length)
            || !(1..=2000).contains(&original.page_count)
            || original.page_sizes.len() != original.page_count as usize
            || original
                .page_sizes
                .iter()
                .flatten()
                .any(|n| !n.is_finite() || *n <= 0.0)
        {
            return Err(INVALID);
        }
        Ok(())
    }

    fn key(&self) -> Result<String, &'static str> {
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(self).map_err(|_| INVALID)?)
        ))
    }

    fn request(&self, offset: u64, kind: DocumentKind) -> Request {
        Request {
            method: "POST".into(),
            path: kind.content_path().into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: json!({"job_id":self.job_id,"artifact_id":self.artifact.artifact_id,
                "sha256":self.artifact.sha256,"offset":offset})
            .to_string(),
        }
    }

    fn status_request(&self, kind: DocumentKind) -> Request {
        Request {
            method: "POST".into(),
            path: kind.status_path().into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: json!({"job_id":self.job_id}).to_string(),
        }
    }
}

// Read only the authenticated identity/outcome projection needed for a device
// original. Source/planning fields never become native file authority.
#[derive(Deserialize)]
struct CompletedJob {
    contract: String,
    context: ServiceContext,
    job_id: String,
    operation: String,
    state: String,
    error: Option<String>,
    pdf: Option<CompletedPdf>,
}

#[derive(Deserialize)]
struct CompletedPdf {
    preparation_id: String,
    artifact: ReportOriginal,
    #[serde(default)]
    packets: Option<Vec<IndividualPacket>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BookPrintClaim {
    contract: String,
    context: ServiceContext,
    job_id: String,
    device_id: Uuid,
    group_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct IndividualPacket {
    pub(crate) part_number: String,
    pub(crate) qty: u64,
    pub(crate) has_drawing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) book_sections: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) book_staple: Option<bool>,
    pub(crate) artifact: ReportOriginal,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct IndividualOriginalGroup {
    pub(crate) selection: ReportSelection,
    pub(crate) packets: Vec<IndividualPacket>,
}
impl IndividualOriginalGroup {
    pub(crate) fn validate(&self, instance: Uuid) -> Result<(), &'static str> {
        self.selection.validate(instance)?;
        if self.packets.is_empty() || self.packets.len() > 500 {
            return Err(INVALID);
        }
        if self
            .packets
            .iter()
            .any(|packet| packet.book_sections.is_some() || packet.book_staple.is_some())
        {
            return self.validate_book(instance);
        }
        let mut ids = HashSet::from([self.selection.artifact.artifact_id.as_str()]);
        let mut parts = HashSet::new();
        let mut bytes = self.selection.artifact.byte_length;
        let mut pages = 0u32;
        for packet in &self.packets {
            if packet.part_number.is_empty()
                || packet.part_number.trim() != packet.part_number
                || packet.part_number.to_uppercase() != packet.part_number
                || packet.part_number.chars().take(257).count() > 256
                || packet.part_number.chars().any(|value| value < ' ')
                || packet.qty == 0
                || packet.qty > 9_007_199_254_740_991
                || !ids.insert(packet.artifact.artifact_id.as_str())
                || !parts.insert(packet.part_number.as_str())
                || (packet.has_drawing && packet.artifact.page_count < 2)
            {
                return Err(INVALID);
            }
            self.packet_selection(packet).validate(instance)?;
            bytes = bytes
                .checked_add(packet.artifact.byte_length)
                .ok_or(INVALID)?;
            pages = pages
                .checked_add(packet.artifact.page_count)
                .ok_or(INVALID)?;
        }
        if bytes > 2 * LIMIT
            || pages != self.selection.artifact.page_count
            || !self
                .packets
                .iter()
                .flat_map(|row| &row.artifact.page_sizes)
                .eq(&self.selection.artifact.page_sizes)
        {
            return Err(INVALID);
        }
        Ok(())
    }
    fn validate_book(&self, instance: Uuid) -> Result<(), &'static str> {
        if self
            .packets
            .first()
            .is_none_or(|row| row.artifact != self.selection.artifact)
        {
            return Err(INVALID);
        }
        let mut ids = HashSet::new();
        let mut bytes = 0;
        let mut pages = 0;
        for (index, packet) in self.packets.iter().enumerate() {
            if packet.part_number != format!("BOOK GROUP {}", index + 1)
                || packet.qty != 1
                || packet.has_drawing
                || packet.book_staple.is_none()
                || packet
                    .book_sections
                    .as_ref()
                    .is_none_or(|names| !valid_book_sections(names))
                || !ids.insert(&packet.artifact.artifact_id)
            {
                return Err(INVALID);
            }
            self.packet_selection(packet).validate(instance)?;
            bytes += packet.artifact.byte_length;
            pages += packet.artifact.page_count;
        }
        if bytes > LIMIT || pages > 2000 {
            return Err(INVALID);
        }
        Ok(())
    }

    pub(crate) fn packet_selection(&self, packet: &IndividualPacket) -> ReportSelection {
        ReportSelection {
            context: self.selection.context.clone(),
            job_id: self.selection.job_id.clone(),
            artifact: packet.artifact.clone(),
        }
    }
}

#[derive(Deserialize)]
struct BookJob {
    contract: String,
    context: ServiceContext,
    job_id: String,
    operation: String,
    state: String,
    error: Option<String>,
    delivery: BookDelivery,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BookDelivery {
    preparation_id: String,
    source: serde_json::Value,
    delivery_mode: String,
    originals: Vec<BookOriginal>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BookOriginal {
    pub(crate) artifact: ReportOriginal,
    pub(crate) section_names: Vec<String>,
    pub(crate) staple: bool,
}

fn valid_book_sections(names: &[String]) -> bool {
    !names.is_empty()
        && names.len() <= 2000
        && names.iter().all(|name| {
            !name.trim().is_empty()
                && name.chars().count() <= 256
                && !name.chars().any(char::is_control)
        })
}

fn completed_book(reply: Reply, selected: &ReportSelection) -> Result<BookDelivery, &'static str> {
    let job: BookJob = response(reply)?;
    let delivery = job.delivery;
    if job.contract != "companion-v1"
        || job.context != selected.context
        || job.job_id != selected.job_id
        || job.operation != "generate"
        || job.state != "completed"
        || job.error.is_some()
        || !identity(&delivery.preparation_id)
        || !delivery.source.is_object()
        || !matches!(delivery.delivery_mode.as_str(), "pdf" | "print")
        || delivery.originals.is_empty()
        || delivery.originals.len() > 500
        || (delivery.delivery_mode == "pdf"
            && (delivery.originals.len() != 1 || delivery.originals[0].staple))
    {
        return Err(INVALID);
    }
    let instance = Uuid::parse_str(&job.context.instance_id).map_err(|_| INVALID)?;
    let mut identities = HashSet::new();
    let mut bytes = 0;
    let mut pages = 0;
    for original in &delivery.originals {
        ReportSelection {
            artifact: original.artifact.clone(),
            ..selected.clone()
        }
        .validate(instance)?;
        if !identities.insert(&original.artifact.artifact_id)
            || !valid_book_sections(&original.section_names)
        {
            return Err(INVALID);
        }
        bytes += original.artifact.byte_length;
        pages += original.artifact.page_count;
    }
    if bytes > LIMIT
        || pages > 2000
        || !delivery
            .originals
            .iter()
            .any(|row| row.artifact == selected.artifact)
    {
        return Err(INVALID);
    }
    Ok(delivery)
}

fn verify_job(
    reply: Reply,
    selected: &ReportSelection,
    kind: DocumentKind,
) -> Result<(), &'static str> {
    if kind == DocumentKind::Book {
        return completed_book(reply, selected).map(|_| ());
    }
    completed_job(reply, selected, kind).map(|_| ())
}

fn completed_job(
    reply: Reply,
    selected: &ReportSelection,
    kind: DocumentKind,
) -> Result<CompletedPdf, &'static str> {
    let value: serde_json::Value = response(reply)?;
    if kind == DocumentKind::Individual
        && (!value.get("bom").is_some_and(serde_json::Value::is_null)
            || !value
                .get("reviewed")
                .is_some_and(serde_json::Value::is_null)
            || value.get("table").is_some())
    {
        return Err(INVALID);
    }
    let job: CompletedJob = serde_json::from_value(value).map_err(|_| INVALID)?;
    let pdf = job.pdf.ok_or(INVALID)?;
    if job.contract != "companion-v1"
        || job.context != selected.context
        || job.job_id != selected.job_id
        || job.operation != "generate"
        || job.state != "completed"
        || job.error.is_some()
        || !identity(&pdf.preparation_id)
    {
        return Err(INVALID);
    }
    if kind == DocumentKind::Report {
        return if pdf.artifact == selected.artifact {
            Ok(pdf)
        } else {
            Err(INVALID)
        };
    }
    let group = IndividualOriginalGroup {
        selection: ReportSelection {
            artifact: pdf.artifact.clone(),
            ..selected.clone()
        },
        packets: pdf.packets.clone().ok_or(INVALID)?,
    };
    if group
        .packets
        .iter()
        .any(|row| row.book_sections.is_some() || row.book_staple.is_some())
    {
        return Err(INVALID);
    }
    group.validate(Uuid::parse_str(&selected.context.instance_id).map_err(|_| INVALID)?)?;
    let member = pdf.artifact == selected.artifact
        || group
            .packets
            .iter()
            .any(|row| row.artifact == selected.artifact);
    if member {
        Ok(pdf)
    } else {
        Err(INVALID)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    contract: String,
    context: ServiceContext,
    job_id: String,
    artifact_id: String,
    sha256: String,
    byte_length: u64,
    offset: u64,
    #[serde(deserialize_with = "Option::<u64>::deserialize")]
    next_offset: Option<u64>,
    data_base64: String,
}

fn response<T: DeserializeOwned>(reply: Reply) -> Result<T, &'static str> {
    if reply.status != 200 {
        return Err("PDF download was refused or is unavailable; no automatic retry");
    }
    if reply.body_base64.len() > RESPONSE_LIMIT.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let encoded = STANDARD.decode(reply.body_base64).map_err(|_| INVALID)?;
    if encoded.len() > RESPONSE_LIMIT {
        return Err(INVALID);
    }
    serde_json::from_slice(&encoded).map_err(|_| INVALID)
}

fn chunk(reply: Reply, selected: &ReportSelection, offset: u64) -> Result<Vec<u8>, &'static str> {
    let value: Content = response(reply)?;
    let length = CHUNK.min(selected.artifact.byte_length - offset);
    let next = (offset + length < selected.artifact.byte_length).then_some(offset + length);
    if value.contract != "companion-v1"
        || value.context != selected.context
        || value.job_id != selected.job_id
        || value.artifact_id != selected.artifact.artifact_id
        || value.sha256 != selected.artifact.sha256
        || value.byte_length != selected.artifact.byte_length
        || value.offset != offset
        || value.next_offset != next
        || value.data_base64.len() != length.div_ceil(3) as usize * 4
    {
        return Err(INVALID);
    }
    let bytes = STANDARD.decode(value.data_base64).map_err(|_| INVALID)?;
    if bytes.len() as u64 != length {
        return Err(INVALID);
    }
    Ok(bytes)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    selection: ReportSelection,
}

pub struct ReportStore {
    kind: DocumentKind,
    instance: Uuid,
    root: PathBuf,
    _directories: Vec<File>,
}

struct Verified {
    _directory: File,
    pdf: File,
    bytes: Vec<u8>,
}

impl ReportStore {
    pub fn new(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        Self::new_kind(app_data, instance, DocumentKind::Report)
    }

    /// Individual originals have a fixed service route and a separate device cache.
    pub fn new_individual(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        Self::new_kind(app_data, instance, DocumentKind::Individual)
    }

    pub fn new_book(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        Self::new_kind(app_data, instance, DocumentKind::Book)
    }

    fn new_kind(app_data: &Path, instance: Uuid, kind: DocumentKind) -> Result<Self, &'static str> {
        let mut root = app_data.to_path_buf();
        let mut directories = vec![directory(&root)?];
        for part in [
            "service".to_owned(),
            kind.directory().into(),
            instance.to_string(),
        ] {
            root.push(part);
            match fs::create_dir(&root) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(_) => return Err(UNAVAILABLE),
            }
            directories.push(directory(&root)?);
        }
        Ok(Self {
            kind,
            instance,
            root,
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
            .map_err(|_| "Device PDF storage is busy or unavailable")?;
        information(&file, false)?;
        Ok(file)
    }

    /// A retained verified copy is explicitly reusable, including offline.
    pub fn retain(&self, client: &Client, selected: &ReportSelection) -> Result<(), &'static str> {
        if client.instance_id() != self.instance {
            return Err(INVALID);
        }
        self.retain_with(selected, |request| client.http(request))
    }

    fn retain_with(
        &self,
        selected: &ReportSelection,
        mut fetch: impl FnMut(Request) -> Result<Reply, &'static str>,
    ) -> Result<(), &'static str> {
        selected.validate(self.instance)?;
        let _lock = self.lock()?;
        if self.load(selected)?.is_some() {
            return Ok(());
        }
        // Includes partials. Never evict an original or implicitly retry a stage.
        if fs::read_dir(&self.root)
            .map_err(|_| UNAVAILABLE)?
            .take(self.kind.cache_entries() + 1)
            .count()
            > self.kind.cache_entries()
        {
            return Err("Device PDF history is full; originals are preserved");
        }
        // Hash/length arrive in each content response, but page metadata does
        // not. Confirm the complete descriptor with the actual authenticated
        // job before allowing a caller-selected descriptor into the device store.
        verify_job(
            fetch(selected.status_request(self.kind))?,
            selected,
            self.kind,
        )?;
        let stage = self.root.join(format!("pending-{}", Uuid::new_v4()));
        fs::create_dir(&stage).map_err(|_| UNAVAILABLE)?;
        let guard = directory(&stage)?;
        let mut pdf = options()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .open(stage.join("report.pdf"))
            .map_err(|_| UNAVAILABLE)?;
        information(&pdf, false)?;
        let deadline = Instant::now() + Duration::from_secs(120);
        let (mut hash, mut offset) = (Sha256::new(), 0);
        while offset < selected.artifact.byte_length {
            // One native request has its own eight-second deadline. Never start
            // a new chunk after the overall budget; no queued or hidden retry.
            if Instant::now() >= deadline {
                return Err("PDF download deadline exceeded; partial remains unusable");
            }
            let bytes = chunk(
                fetch(selected.request(offset, self.kind))?,
                selected,
                offset,
            )?;
            pdf.write_all(&bytes).map_err(|_| UNAVAILABLE)?;
            hash.update(&bytes);
            offset += bytes.len() as u64;
        }
        if format!("{:x}", hash.finalize()) != selected.artifact.sha256 {
            return Err(INVALID);
        }
        pdf.sync_all().map_err(|_| UNAVAILABLE)?;
        drop(pdf);
        write_new(
            &stage.join("manifest.json"),
            &serde_json::to_vec(&Manifest {
                version: 1,
                selection: selected.clone(),
            })
            .map_err(|_| UNAVAILABLE)?,
        )?;
        drop(guard);
        fs::rename(stage, self.root.join(selected.key()?)).map_err(|_| UNAVAILABLE)?;
        self.load(selected)?.ok_or(UNAVAILABLE)?;
        Ok(())
    }

    pub(crate) fn print_group(
        &self,
        client: &Client,
        selected: &ReportSelection,
        book: bool,
    ) -> Result<IndividualOriginalGroup, &'static str> {
        if !book {
            return self.individual_group(client, selected);
        }
        if client.instance_id() != self.instance || self.kind != DocumentKind::Book {
            return Err(INVALID);
        }
        selected.validate(self.instance)?;
        let delivery = completed_book(client.http(selected.status_request(self.kind))?, selected)?;
        if delivery.delivery_mode != "print" {
            return Err(INVALID);
        }
        let group = IndividualOriginalGroup {
            selection: selected.clone(),
            packets: delivery
                .originals
                .into_iter()
                .enumerate()
                .map(|(index, row)| IndividualPacket {
                    part_number: format!("BOOK GROUP {}", index + 1),
                    qty: 1,
                    has_drawing: false,
                    book_sections: Some(row.section_names),
                    book_staple: Some(row.staple),
                    artifact: row.artifact,
                })
                .collect(),
        };
        group.validate(self.instance)?;
        Ok(group)
    }

    pub(crate) fn claim_book_print(
        &self,
        client: &Client,
        selected: &ReportSelection,
        device: Uuid,
        group: Uuid,
    ) -> Result<(), &'static str> {
        if self.kind != DocumentKind::Book || client.instance_id() != self.instance {
            return Err(INVALID);
        }
        selected.validate(self.instance)?;
        let reply = client.http(Request {
            path: "/books/print-claim".into(),
            command_id: group.to_string(),
            body: json!({
                "expected_context": selected.context,
                "job_id": selected.job_id,
                "artifact_id": selected.artifact.artifact_id,
                "sha256": selected.artifact.sha256,
                "device_id": device,
            })
            .to_string(),
            ..selected.status_request(self.kind)
        })?;
        if reply.status == 409 {
            return Err("This Book is already assigned to a different print dispatch. Reopen it on the original computer.");
        }
        if reply.status != 200 || reply.body_base64.len() > 4096 {
            return Err("The backend could not confirm ownership of this Book print dispatch.");
        }
        let claim: BookPrintClaim = response(reply)?;
        if claim.contract != "companion-v1"
            || claim.context != selected.context
            || claim.job_id != selected.job_id
            || claim.device_id != device
            || claim.group_id != group
        {
            return Err(INVALID);
        }
        Ok(())
    }

    pub(crate) fn individual_group(
        &self,
        client: &Client,
        selected: &ReportSelection,
    ) -> Result<IndividualOriginalGroup, &'static str> {
        if client.instance_id() != self.instance {
            return Err(INVALID);
        }
        self.individual_group_with(selected, |request| client.http(request))
    }
    fn individual_group_with(
        &self,
        selected: &ReportSelection,
        mut fetch: impl FnMut(Request) -> Result<Reply, &'static str>,
    ) -> Result<IndividualOriginalGroup, &'static str> {
        selected.validate(self.instance)?;
        if self.kind != DocumentKind::Individual {
            return Err(INVALID);
        }
        let pdf = completed_job(
            fetch(selected.status_request(self.kind))?,
            selected,
            self.kind,
        )?;
        if pdf.artifact != selected.artifact {
            return Err(INVALID);
        }
        Ok(IndividualOriginalGroup {
            selection: selected.clone(),
            packets: pdf.packets.ok_or(INVALID)?,
        })
    }

    fn load(&self, selected: &ReportSelection) -> Result<Option<Verified>, &'static str> {
        selected.validate(self.instance)?;
        let folder = self.root.join(selected.key()?);
        match fs::symlink_metadata(&folder) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(UNAVAILABLE),
            Ok(_) => {}
        }
        let guard = directory(&folder)?;
        let (_manifest, metadata) = read(&folder.join("manifest.json"), 128 * 1024)?;
        let manifest: Manifest = serde_json::from_slice(&metadata).map_err(|_| UNAVAILABLE)?;
        if manifest.version != 1 || manifest.selection != *selected {
            return Err(UNAVAILABLE);
        }
        let (pdf, bytes) = read(&folder.join("report.pdf"), selected.artifact.byte_length)?;
        if bytes.len() as u64 != selected.artifact.byte_length
            || format!("{:x}", Sha256::digest(&bytes)) != selected.artifact.sha256
        {
            return Err(UNAVAILABLE);
        }
        Ok(Some(Verified {
            _directory: guard,
            pdf,
            bytes,
        }))
    }

    pub fn available(&self, selected: &ReportSelection) -> Result<bool, &'static str> {
        Ok(self.load(selected)?.is_some())
    }

    /// A fresh authenticated receipt, independent of the local process logon.
    pub(crate) fn authorize_print(
        &self,
        client: &Client,
        selected: &ReportSelection,
    ) -> Result<(), &'static str> {
        selected.validate(self.instance)?;
        if client.instance_id() != self.instance {
            return Err(INVALID);
        }
        verify_job(
            client.http(selected.status_request(self.kind))?,
            selected,
            self.kind,
        )
    }

    pub(crate) fn print_bytes(&self, selected: &ReportSelection) -> Result<Vec<u8>, &'static str> {
        Ok(self.load(selected)?.ok_or("Download this PDF first")?.bytes)
    }

    pub fn open(&self, selected: &ReportSelection) -> Result<(), &'static str> {
        self.open_with(selected, viewer::open)
    }

    fn open_with(
        &self,
        selected: &ReportSelection,
        launch: impl FnOnce(&Path) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        let verified = self.load(selected)?.ok_or("Download this PDF first")?;
        launch(&resolved_path(&verified.pdf)?)
    }

    pub fn save(&self, selected: &ReportSelection, destination: &Path) -> Result<(), &'static str> {
        let verified = self.load(selected)?.ok_or("Download this PDF first")?;
        write_new(destination, &verified.bytes)
    }
}

#[cfg(test)]
mod tests;
