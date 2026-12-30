//! Employee-selected SharePoint libraries synced through the Windows OneDrive client.
//! No URLs, tokens, arbitrary webview paths or replicated Office originals.

use crate::{
    device_files,
    protected_bytes::{transform, Scope},
    ServiceContext,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
};

mod local;
mod search;
#[cfg(test)]
mod tests;

const UNAVAILABLE: &str = "library-unavailable";
const INVALID: &str = "library-invalid";
const STALE: &str = "library-changed";
const MAX_PREVIEW: u64 = 16 * 1024 * 1024;
const MAX_FOLDERS: usize = 32;
const MAX_ENTRIES: usize = 5_000;
const MAX_DEPTH: usize = 64;

/// Each link is a grant made with the native folder chooser, bound to the
/// Windows user and the signed-in Companion employee and instance.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    context: ServiceContext,
    id: Uuid,
    path: PathBuf,
    identity: local::Identity,
}

#[derive(Serialize)]
pub struct Link {
    pub id: Uuid,
    pub name: String,
    pub parent: String,
}
impl Grant {
    fn display(&self) -> Result<Link, &'static str> {
        let name = self
            .path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(INVALID)?;
        let parent = self
            .path
            .parent()
            .and_then(Path::file_name)
            .and_then(|p| p.to_str())
            .unwrap_or("");
        Ok(Link {
            id: self.id,
            name: name.to_owned(),
            parent: parent.to_owned(),
        })
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LinkedItem {
    pub name: String,
    pub folder: bool,
    pub bytes: u64,
    pub modified: u64,
    pub online_only: bool,
    pub version: String,
}
impl LinkedItem {
    pub fn extension(&self) -> Result<String, &'static str> {
        let extension = self
            .name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .ok_or("library-format")?;
        if !matches!(
            extension.as_str(),
            "docx" | "xlsx" | "pptx" | "pdf" | "png" | "jpg" | "jpeg" | "txt" | "csv"
        ) {
            return Err("library-format");
        }
        Ok(extension)
    }
    fn describe(name: String, metadata: &fs::Metadata) -> Self {
        let attributes = metadata.file_attributes();
        let stamp = metadata.last_write_time();
        let bytes = metadata.file_size();
        Self {
            name,
            folder: metadata.is_dir(),
            bytes,
            modified: stamp.saturating_sub(116_444_736_000_000_000) / 10_000,
            online_only: attributes
                & (FILE_ATTRIBUTE_OFFLINE
                    | FILE_ATTRIBUTE_RECALL_ON_OPEN
                    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
                != 0,
            version: format!("{stamp}-{bytes}"),
        }
    }
}

#[derive(Serialize)]
pub struct Contents {
    pub items: Vec<LinkedItem>,
    pub limited: bool,
    pub skipped: usize,
}

pub struct LinkedFolders {
    context: ServiceContext,
    prefs: PathBuf,
    _held: Vec<File>,
}

impl LinkedFolders {
    pub fn new(root: &Path, context: ServiceContext) -> Result<Self, &'static str> {
        let instance = Uuid::parse_str(&context.instance_id).map_err(|_| INVALID)?;
        if instance.is_nil() || !context.valid_for(instance) {
            return Err(INVALID);
        }
        let mut prefs = root.to_owned();
        let mut held = vec![device_files::directory(root).map_err(|_| UNAVAILABLE)?];
        for part in ["linked-folders", &context.instance_id, &context.actor_sid] {
            prefs.push(part);
            match fs::create_dir(&prefs) {
                Err(err) if err.kind() != std::io::ErrorKind::AlreadyExists => {
                    return Err(UNAVAILABLE)
                }
                _ => {}
            }
            held.push(device_files::directory(&prefs).map_err(|_| UNAVAILABLE)?);
        }
        Ok(Self {
            context,
            prefs,
            _held: held,
        })
    }

    fn prefs_file(&self, id: Uuid) -> PathBuf {
        self.prefs.join(format!("{id}.bin"))
    }

    fn get(&self, id: Uuid) -> Result<Grant, &'static str> {
        let (_, bytes) =
            device_files::read(&self.prefs_file(id), 64 * 1024).map_err(|_| UNAVAILABLE)?;
        let plain = transform(&bytes, true, Scope::User).map_err(|_| UNAVAILABLE)?;
        let entry: Grant = serde_json::from_slice(&plain).map_err(|_| UNAVAILABLE)?;
        if entry.context != self.context || entry.id != id {
            return Err(UNAVAILABLE);
        }
        Ok(entry)
    }

    fn grants(&self) -> Result<Vec<Grant>, &'static str> {
        let mut entries = Vec::new();
        for file in fs::read_dir(&self.prefs).map_err(|_| UNAVAILABLE)? {
            let name = file.map_err(|_| UNAVAILABLE)?.file_name();
            let Some(stem) = name.to_str().and_then(|v| v.strip_suffix(".bin")) else {
                continue;
            };
            let Ok(id) = Uuid::parse_str(stem) else {
                continue;
            };
            if entries.len() >= MAX_FOLDERS {
                return Err("library-limit");
            }
            entries.push(self.get(id)?);
        }
        Ok(entries)
    }

    pub fn links(&self) -> Result<Vec<Link>, &'static str> {
        let mut links = self
            .grants()?
            .into_iter()
            .map(|g| g.display())
            .collect::<Result<Vec<_>, _>>()?;
        links.sort_by_cached_key(|row| row.name.to_lowercase());
        Ok(links)
    }

    /// The desktop alone obtains the path from the native chooser.
    pub fn link(&self, path: &Path) -> Result<Link, &'static str> {
        let identity = local::Folder::selected(path)?.identity;
        let existing = self.grants()?;
        if let Some(same) = existing
            .iter()
            .find(|g| g.identity == identity && g.path == path)
        {
            return same.display();
        }
        if existing.len() >= MAX_FOLDERS {
            return Err("library-limit");
        }
        let grant = Grant {
            context: self.context.clone(),
            id: Uuid::new_v4(),
            path: path.to_owned(),
            identity,
        };
        let display = grant.display()?;
        let bytes = serde_json::to_vec(&grant).map_err(|_| INVALID)?;
        let sealed = transform(&bytes, false, Scope::User).map_err(|_| UNAVAILABLE)?;
        if sealed.len() > 64 * 1024 {
            return Err(INVALID);
        }
        device_files::write_new(&self.prefs_file(grant.id), &sealed).map_err(|_| UNAVAILABLE)?;
        Ok(display)
    }

    pub fn unlink(&self, id: Uuid) -> Result<(), &'static str> {
        self.get(id)?;
        fs::remove_file(self.prefs_file(id)).map_err(|_| UNAVAILABLE)
    }

    fn folder(&self, id: Uuid, parts: &[String]) -> Result<local::Folder, &'static str> {
        let grant = self.get(id)?;
        let mut root = local::Folder::selected(&grant.path)?;
        if root.identity != grant.identity {
            return Err(STALE);
        }
        if parts.len() > MAX_DEPTH {
            return Err(INVALID);
        }
        for part in parts {
            root.descend_visible(part)?;
        }
        Ok(root)
    }

    pub fn browse(&self, id: Uuid, parts: &[String]) -> Result<Contents, &'static str> {
        let directory = self.folder(id, parts)?;
        let mut result = Contents {
            items: vec![],
            limited: false,
            skipped: 0,
        };
        for entry in fs::read_dir(&directory.path).map_err(|_| UNAVAILABLE)? {
            if result.items.len() >= MAX_ENTRIES {
                result.limited = true;
                break;
            }
            let (name, meta) = match entry.and_then(|e| Ok((e.file_name(), e.metadata()?))) {
                Ok(value) => value,
                Err(_) => {
                    result.skipped += 1;
                    continue;
                }
            };
            if !local::visible(meta.file_attributes()) {
                continue;
            }
            let Ok(name) = name.into_string() else {
                result.skipped += 1;
                continue;
            };
            if name.starts_with("~$") {
                continue;
            }
            if !local::safe_name(&name) || meta.file_type().is_symlink() {
                result.skipped += 1;
                continue;
            }
            result.items.push(LinkedItem::describe(name, &meta));
        }
        result
            .items
            .sort_by_cached_key(|entry| (!entry.folder, entry.name.to_lowercase()));
        Ok(result)
    }

    pub fn read(
        &self,
        id: Uuid,
        parts: &[String],
        item: &LinkedItem,
    ) -> Result<Vec<u8>, &'static str> {
        item.extension()?;
        if item.bytes > MAX_PREVIEW {
            return Err("library-large");
        }
        let parent = self.folder(id, parts)?;
        let mut file = parent.file(item)?;
        let mut data = Vec::new();
        (&mut file)
            .take(MAX_PREVIEW + 1)
            .read_to_end(&mut data)
            .map_err(|_| UNAVAILABLE)?;
        if data.len() as u64 != item.bytes {
            return Err(STALE);
        }
        local::same_file(&file, item)?;
        Ok(data)
    }

    pub fn open(&self, id: Uuid, parts: &[String], item: &LinkedItem) -> Result<(), &'static str> {
        self.open_with(id, parts, item, crate::viewer::open_document)
    }

    fn open_with(
        &self,
        id: Uuid,
        parts: &[String],
        item: &LinkedItem,
        launch: impl FnOnce(&Path) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        item.extension()?;
        let parent = self.folder(id, parts)?;
        let file = parent.file(item)?;
        let resolved = device_files::resolved_path(&file).map_err(|_| UNAVAILABLE)?;
        if resolved != parent.resolved()?.join(&item.name) {
            return Err(STALE);
        }
        // The chooser may return an 8.3 alias. Hand the desktop the same long
        // name on disk as the verified handle, without the internal NT prefix.
        let path = resolved
            .to_str()
            .and_then(|name| name.strip_prefix(r"\\?\"))
            .map(Path::new)
            .ok_or(INVALID)?;
        launch(path).map_err(|_| "library-editor")
    }
}
