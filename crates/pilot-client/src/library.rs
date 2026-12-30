//! A device copy is usable only after all authenticated, pinned chunks and the
//! complete original digest agree. No server or webview path reaches the disk.
use crate::{
    device_files::{directory, information, options, read, resolved_path, write_new},
    viewer, Client, Reply, Request,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const CHUNK: u64 = 8 * 1024 * 1024;
const LIMIT: u64 = 64 * 1024 * 1024;
const RESPONSE_LIMIT: usize = 17 * 1024 * 1024;
const INVALID: &str = "Drawing content does not match the selected original";
const UNAVAILABLE: &str = "Device drawing copy is unavailable or changed";

pub type DrawingContext = crate::ServiceContext;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct DrawingSelection {
    pub context: DrawingContext,
    pub resource_id: String,
    pub generation_id: String,
    pub item_id: String,
    pub sha256: String,
    pub byte_length: u64,
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl DrawingSelection {
    fn validate(&self, instance: Uuid) -> Result<(), &'static str> {
        if !self.context.valid_for(instance)
            || !Uuid::parse_str(&self.resource_id)
                .is_ok_and(|id| !id.is_nil() && id.to_string() == self.resource_id)
            || !digest(&self.generation_id)
            || !digest(&self.sha256)
            || self.item_id.is_empty()
            || self.item_id.chars().count() > 512
            || self.item_id.chars().any(|c| (c as u32) < 32)
            || self.byte_length == 0
            || self.byte_length > LIMIT
        {
            return Err(INVALID);
        }
        Ok(())
    }

    fn key(&self) -> Result<String, &'static str> {
        let bytes = serde_json::to_vec(self).map_err(|_| INVALID)?;
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }

    fn request(&self, offset: u64) -> Request {
        Request {
            method: "POST".into(),
            path: "/library/content".into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: json!({"resource_id":self.resource_id,"generation_id":self.generation_id,
                "item_id":self.item_id,"sha256":self.sha256,"offset":offset})
            .to_string(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    contract: String,
    context: DrawingContext,
    resource_id: String,
    generation_id: String,
    item_id: String,
    sha256: String,
    byte_length: u64,
    offset: u64,
    #[serde(deserialize_with = "Option::<u64>::deserialize")]
    next_offset: Option<u64>,
    data_base64: String,
}

fn chunk(reply: Reply, selected: &DrawingSelection, offset: u64) -> Result<Vec<u8>, &'static str> {
    if matches!(reply.status, 401 | 403 | 426) {
        return Err("Shared drawing access unavailable");
    }
    if reply.status != 200 {
        return Err("Drawing download was refused or is unavailable; no automatic retry");
    }
    if reply.body_base64.len() > RESPONSE_LIMIT.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let encoded = STANDARD.decode(reply.body_base64).map_err(|_| INVALID)?;
    if encoded.len() > RESPONSE_LIMIT {
        return Err(INVALID);
    }
    let value: Content = serde_json::from_slice(&encoded).map_err(|_| INVALID)?;
    let length = CHUNK.min(selected.byte_length - offset);
    let next = (offset + length < selected.byte_length).then_some(offset + length);
    if value.contract != "companion-v1"
        || value.context != selected.context
        || value.resource_id != selected.resource_id
        || value.generation_id != selected.generation_id
        || value.item_id != selected.item_id
        || value.sha256 != selected.sha256
        || value.byte_length != selected.byte_length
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
    selection: DrawingSelection,
}

#[derive(Deserialize)]
struct LibraryStatus {
    contract: String,
    context: DrawingContext,
    configured: bool,
    resource_id: Option<String>,
    generation_id: Option<String>,
}

pub struct DrawingStore {
    instance: Uuid,
    root: PathBuf,
    _directories: Vec<File>,
}

struct Verified {
    directory: File,
    pdf: File,
    bytes: Vec<u8>,
}

impl DrawingStore {
    pub fn new(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        let mut root = app_data.to_path_buf();
        let mut directories = vec![directory(&root)?];
        for part in [
            "service".to_owned(),
            "drawings".into(),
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
            .map_err(|_| "Device drawing storage is busy or unavailable")?;
        information(&file, false)?;
        Ok(file)
    }

    /// List the signed-in person's retained references for a connected review.
    /// This reads only bounded manifests. A status or preview must separately
    /// verify the PDF before treating a reference as a usable device copy.
    pub fn copies(
        &self,
        client: &Client,
        context: &DrawingContext,
    ) -> Result<Vec<DrawingSelection>, &'static str> {
        if client.instance_id() != self.instance {
            return Err(INVALID);
        }
        self.copies_with(context, |request| client.http(request))
    }

    fn copies_with(
        &self,
        context: &DrawingContext,
        fetch: impl FnOnce(Request) -> Result<Reply, &'static str>,
    ) -> Result<Vec<DrawingSelection>, &'static str> {
        if !context.valid_for(self.instance) {
            return Err(INVALID);
        }
        let reply = fetch(Request {
            method: "POST".into(),
            path: "/library/status".into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: "{}".into(),
        })?;
        if matches!(reply.status, 401 | 403 | 426) {
            return Err("Shared drawing access unavailable");
        }
        if reply.status != 200 || reply.body_base64.len() > 8192 {
            return Err(UNAVAILABLE);
        }
        let data = STANDARD.decode(reply.body_base64).map_err(|_| INVALID)?;
        let status: LibraryStatus = serde_json::from_slice(&data).map_err(|_| INVALID)?;
        if status.contract != "companion-v1" || status.context != *context {
            return Err("Shared drawing access unavailable");
        }
        let resource = status.resource_id.ok_or(UNAVAILABLE)?;
        if !status.configured
            || !status.generation_id.as_deref().is_some_and(digest)
            || !Uuid::parse_str(&resource)
                .is_ok_and(|id| !id.is_nil() && id.to_string() == resource)
        {
            return Err(UNAVAILABLE);
        }
        let _lock = self.lock()?;
        let mut copies = Vec::new();
        for (index, entry) in fs::read_dir(&self.root)
            .map_err(|_| UNAVAILABLE)?
            .enumerate()
        {
            // At most 64 originals or interrupted attempts, plus the lock file.
            if index >= 65 {
                return Err(UNAVAILABLE);
            }
            let entry = entry.map_err(|_| UNAVAILABLE)?;
            let key = entry.file_name().into_string().map_err(|_| UNAVAILABLE)?;
            if !digest(&key) {
                continue;
            }
            let folder = self.root.join(&key);
            let _guard = directory(&folder)?;
            let (_manifest, bytes) = read(&folder.join("manifest.json"), 8192)?;
            let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
            let selected = manifest.selection;
            if selected.context != *context || selected.resource_id != resource {
                continue;
            }
            selected.validate(self.instance)?;
            if manifest.version != 1 || selected.key()? != key {
                return Err(UNAVAILABLE);
            }
            copies.push(selected);
        }
        copies.sort_by(|a, b| {
            (&a.item_id, &a.generation_id, &a.sha256).cmp(&(
                &b.item_id,
                &b.generation_id,
                &b.sha256,
            ))
        });
        Ok(copies)
    }

    /// Existing verified copies are explicitly reusable offline. This is a
    /// device replica, not a new authorization or claim about current resources.
    pub fn retain(&self, client: &Client, selected: &DrawingSelection) -> Result<(), &'static str> {
        if client.instance_id() != self.instance {
            return Err(INVALID);
        }
        self.retain_with(selected, |request| client.http(request))
    }

    fn retain_with(
        &self,
        selected: &DrawingSelection,
        mut fetch: impl FnMut(Request) -> Result<Reply, &'static str>,
    ) -> Result<(), &'static str> {
        selected.validate(self.instance)?;
        let _lock = self.lock()?;
        if self.load(selected)?.is_some() {
            return Ok(());
        }
        // At most 64 copies/partial attempts (4 GiB original bytes), including
        // interrupted evidence. Never evict an original or retry a partial copy.
        if fs::read_dir(&self.root)
            .map_err(|_| UNAVAILABLE)?
            .take(65)
            .count()
            >= 65
        {
            return Err("Device drawing history is full; retained copies are preserved");
        }
        let stage = self.root.join(format!("pending-{}", Uuid::new_v4()));
        fs::create_dir(&stage).map_err(|_| UNAVAILABLE)?;
        let guard = directory(&stage)?;
        let mut pdf = options()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .open(stage.join("drawing.pdf"))
            .map_err(|_| UNAVAILABLE)?;
        information(&pdf, false)?;
        Self::copy_original(selected, &mut pdf, &mut fetch)?;
        pdf.sync_all().map_err(|_| UNAVAILABLE)?;
        drop(pdf);
        let metadata = serde_json::to_vec(&Manifest {
            version: 1,
            selection: selected.clone(),
        })
        .map_err(|_| UNAVAILABLE)?;
        write_new(&stage.join("manifest.json"), &metadata)?;
        drop(guard);
        fs::rename(stage, self.root.join(selected.key()?)).map_err(|_| UNAVAILABLE)?;
        self.load(selected)?.ok_or(UNAVAILABLE)?;
        Ok(())
    }

    fn load(&self, selected: &DrawingSelection) -> Result<Option<Verified>, &'static str> {
        selected.validate(self.instance)?;
        let folder = self.root.join(selected.key()?);
        match fs::symlink_metadata(&folder) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(UNAVAILABLE),
            Ok(_) => {}
        }
        let guard = directory(&folder)?;
        let (_manifest, metadata) = read(&folder.join("manifest.json"), 8192)?;
        let manifest: Manifest = serde_json::from_slice(&metadata).map_err(|_| UNAVAILABLE)?;
        if manifest.version != 1 || manifest.selection != *selected {
            return Err(UNAVAILABLE);
        }
        let path = folder.join("drawing.pdf");
        let (pdf, bytes) = read(&path, selected.byte_length)?;
        if bytes.len() as u64 != selected.byte_length
            || format!("{:x}", Sha256::digest(&bytes)) != selected.sha256
        {
            return Err(UNAVAILABLE);
        }
        Ok(Some(Verified {
            directory: guard,
            pdf,
            bytes,
        }))
    }

    fn copy_original(
        selected: &DrawingSelection,
        output: &mut impl Write,
        mut fetch: impl FnMut(Request) -> Result<Reply, &'static str>,
    ) -> Result<(), &'static str> {
        let mut hash = Sha256::new();
        let mut offset = 0;
        while offset < selected.byte_length {
            let bytes = chunk(fetch(selected.request(offset))?, selected, offset)?;
            output.write_all(&bytes).map_err(|_| UNAVAILABLE)?;
            hash.update(&bytes);
            offset += bytes.len() as u64;
        }
        if format!("{:x}", hash.finalize()) != selected.sha256 {
            return Err(INVALID);
        }
        Ok(())
    }

    /// Browsing does not consume a slot in the operator's offline drawing collection.
    pub fn preview(
        &self,
        client: &Client,
        selected: &DrawingSelection,
        online: bool,
    ) -> Result<(String, bool), &'static str> {
        if client.instance_id() != self.instance {
            return Err(INVALID);
        }
        self.preview_with(selected, online, |request| client.http(request))
    }

    fn preview_with(
        &self,
        selected: &DrawingSelection,
        online: bool,
        fetch: impl FnMut(Request) -> Result<Reply, &'static str>,
    ) -> Result<(String, bool), &'static str> {
        if let Some(copy) = self.load(selected)? {
            return Ok((STANDARD.encode(copy.bytes), true));
        }
        if !online {
            return Err("Reconnect to view this drawing, or choose a copy saved on this device.");
        }
        let mut bytes = Vec::with_capacity(selected.byte_length as usize);
        Self::copy_original(selected, &mut bytes, fetch)?;
        Ok((STANDARD.encode(bytes), false))
    }

    pub fn available(&self, selected: &DrawingSelection) -> Result<bool, &'static str> {
        Ok(self.load(selected)?.is_some())
    }

    pub fn open(&self, selected: &DrawingSelection, folder: bool) -> Result<(), &'static str> {
        self.open_with(selected, folder, viewer::open)
    }

    fn open_with(
        &self,
        selected: &DrawingSelection,
        folder: bool,
        launch: impl FnOnce(&Path) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        let verified = self.load(selected)?.ok_or("Download this drawing first")?;
        // Hold both verified original and directory through the shell handoff.
        let path = if folder {
            resolved_path(&verified.directory)?
        } else {
            resolved_path(&verified.pdf)?
        };
        launch(&path)
    }
}

#[cfg(test)]
mod tests;
