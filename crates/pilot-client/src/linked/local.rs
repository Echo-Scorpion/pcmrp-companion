//! Use the folder the employee chose. Follow ordinary folders and Cloud Files
//! placeholders, but never traverse a link, mount point or network share.
use super::{LinkedItem, INVALID, STALE, UNAVAILABLE};
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::Storage::FileSystem::*;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
pub(super) struct Identity {
    volume: u32,
    file: u64,
}

pub(super) struct Folder {
    pub path: PathBuf,
    pub identity: Identity,
    // Keep each ancestor in place while handing the path to the Shell.
    parents: Vec<File>,
}

pub(super) fn safe_name(name: &str) -> bool {
    if name.is_empty() || name.len()>1020 || name.ends_with([' ','.']) ||
        name.chars().any(|ch|ch.is_control()||matches!(ch,'\\'|'/'|':'|'?'|'*'|'"'|'<'|'>'|'|'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) {return false}
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|p| {
        stem.strip_prefix(p).is_some_and(|s| {
            matches!(
                s,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

fn inspect(file: &File, folder: bool) -> Result<Identity, &'static str> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the handle for this synchronous call. info is writable.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(UNAVAILABLE);
    }
    let flags = info.dwFileAttributes;
    if (flags & FILE_ATTRIBUTE_DIRECTORY != 0) != folder || !folder && info.nNumberOfLinks != 1 {
        return Err(INVALID);
    }
    if flags & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
        // SAFETY: this handle is live and the buffer matches FileAttributeTagInfo.
        if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(),FileAttributeTagInfo,
            (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(), std::mem::size_of_val(&tag) as u32)}==0
        // IO_REPARSE_TAG_CLOUD and its 1..F provider variants.
        || tag.ReparseTag & !0xf000 != 0x9000_001a
        {
            return Err(INVALID);
        }
    }
    Ok(Identity {
        volume: info.dwVolumeSerialNumber,
        file: u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow),
    })
}

fn hold(path: &Path, folder: bool) -> Result<(File, Identity), &'static str> {
    let flags = FILE_FLAG_OPEN_REPARSE_POINT
        | FILE_FLAG_OPEN_NO_RECALL
        | if folder {
            FILE_FLAG_BACKUP_SEMANTICS
        } else {
            0
        };
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES | if folder { FILE_LIST_DIRECTORY } else { 0 })
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(flags)
        .security_qos_flags(SECURITY_IDENTIFICATION)
        .open(path)
        .map_err(|_| UNAVAILABLE)?;
    let identity = inspect(&file, folder)?;
    Ok((file, identity))
}

pub(super) fn visible(attributes: u32) -> bool {
    attributes & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_TEMPORARY) == 0
}

/// Open the entry itself for attributes only. Never follow a junction or
/// hydrate a document just to include its name in a search.
pub(super) fn search_entry(path: &Path, item: &mut LinkedItem) -> Result<File, &'static str> {
    let (held, _) = hold(path, item.folder)?;
    let meta = held.metadata().map_err(|_| UNAVAILABLE)?;
    let mut checked = LinkedItem::describe(item.name.clone(), &meta);
    // NTFS can cache a directory's older timestamp in its parent's index.
    // Use the held directory itself for descent. Files still have to match
    // the enumerated version and later the user's chosen version.
    if !visible(meta.file_attributes())
        || item.folder != checked.folder
        || (!item.folder && item.version != checked.version)
    {
        return Err(STALE);
    }
    checked.online_only |= item.online_only;
    *item = checked;
    Ok(held)
}

pub(super) fn same_file(file: &File, item: &LinkedItem) -> Result<(), &'static str> {
    let meta = file.metadata().map_err(|_| UNAVAILABLE)?;
    let current = LinkedItem::describe(item.name.clone(), &meta);
    if current.folder
        || !visible(meta.file_attributes())
        || (current.online_only && !item.online_only)
        || current.version != item.version
        || current.bytes != item.bytes
        || current.modified != item.modified
    {
        return Err(STALE);
    }
    Ok(())
}

impl Folder {
    pub fn selected(path: &Path) -> Result<Self, &'static str> {
        let mut parts = path.components();
        let Some(Component::Prefix(prefix)) = parts.next() else {
            return Err(INVALID);
        };
        let Prefix::Disk(drive) = prefix.kind() else {
            return Err(INVALID);
        };
        if !matches!(parts.next(), Some(Component::RootDir)) || !drive.is_ascii_alphabetic() {
            return Err(INVALID);
        }
        let root = [u16::from(drive), 58, 92, 0];
        // SAFETY: root is a complete, NUL-terminated drive root for the call.
        if unsafe { GetDriveTypeW(root.as_ptr()) } != 3 {
            return Err(INVALID);
        }
        let mut folder = Self {
            path: PathBuf::from(format!("{}:\\", char::from(drive))),
            identity: Identity { volume: 0, file: 0 },
            parents: vec![],
        };
        for part in parts {
            let Component::Normal(name) = part else {
                return Err(INVALID);
            };
            folder.descend(name.to_str().ok_or(INVALID)?)?;
        }
        if folder.parents.is_empty() {
            return Err(INVALID);
        }
        Ok(folder)
    }

    pub fn descend(&mut self, part: &str) -> Result<(), &'static str> {
        if !safe_name(part) {
            return Err(INVALID);
        }
        self.path.push(part);
        let (folder, identity) = hold(&self.path, true)?;
        self.parents.push(folder);
        self.identity = identity;
        Ok(())
    }

    pub fn descend_visible(&mut self, part: &str) -> Result<(), &'static str> {
        if part.starts_with("~$") {
            return Err(INVALID);
        }
        self.descend(part)?;
        if !visible(self.attributes()?) {
            return Err(INVALID);
        }
        Ok(())
    }

    pub fn attributes(&self) -> Result<u32, &'static str> {
        self.parents
            .last()
            .ok_or(INVALID)?
            .metadata()
            .map(|meta| meta.file_attributes())
            .map_err(|_| UNAVAILABLE)
    }

    pub fn resolved(&self) -> Result<PathBuf, &'static str> {
        crate::device_files::resolved_path(self.parents.last().ok_or(INVALID)?)
            .map_err(|_| UNAVAILABLE)
    }

    pub fn file(&self, item: &LinkedItem) -> Result<File, &'static str> {
        if !safe_name(&item.name) || item.name.starts_with("~$") || item.folder {
            return Err(INVALID);
        }
        let path = self.path.join(&item.name);
        let (held, identity) = hold(&path, false)?;
        same_file(&held, item)?;
        // A metadata-only handle does not participate in Windows share-mode
        // checks. Hold read access without FILE_SHARE_DELETE during handoff.
        // A real read may hydrate a OneDrive placeholder. Confirm the object
        // again after Windows opens it and only then read its content.
        let read = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(&path)
            .map_err(|_| UNAVAILABLE)?;
        if inspect(&read, false)? != identity {
            return Err(STALE);
        }
        same_file(&read, item)?;
        Ok(read)
    }
}
