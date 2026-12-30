//! One bounded name listing for the current folder and its descendants.
//! The desktop applies the ordinary file-type and wildcard filters to it.
use super::{local, LinkedFolders, LinkedItem, MAX_DEPTH, MAX_ENTRIES, STALE, UNAVAILABLE};
use serde::Serialize;
use std::{
    fs::{self, ReadDir},
    os::windows::fs::MetadataExt,
    path::Path,
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
};

const MAX_DIRECTORIES: usize = 512;
const MAX_VISITS: usize = 12_000;
const NAME_BUDGET: usize = 2 * 1024 * 1024;
const MAX_TIME: Duration = Duration::from_secs(3);

#[derive(Serialize)]
pub struct Hit {
    pub folders: Vec<String>,
    #[serde(flatten)]
    pub item: LinkedItem,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Search {
    pub items: Vec<Hit>,
    pub limited: bool,
    pub skipped: usize,
    pub scanned_folders: usize,
}

struct Scan {
    started: Instant,
    visited: usize,
    names: usize,
    results: Search,
}

impl LinkedFolders {
    pub fn search(&self, id: Uuid, parts: &[String]) -> Result<Search, &'static str> {
        let mut scan = Scan {
            started: Instant::now(),
            visited: 0,
            names: 0,
            results: Search::default(),
        };
        let root = self.folder(id, parts)?;
        let flags = root.attributes()?;
        if !local::visible(flags) {
            return Err(UNAVAILABLE);
        }
        if flags & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) != 0 {
            return Err("library-online");
        }
        let entries = fs::read_dir(&root.path).map_err(|_| UNAVAILABLE)?;
        scan.visit(entries, &mut parts.to_vec());
        // A removed link or a replaced root must not return any of the collected names.
        if self.folder(id, parts)?.identity != root.identity {
            return Err(STALE);
        }
        Ok(scan.results)
    }
}

impl Scan {
    fn visit(&mut self, entries: ReadDir, folders: &mut Vec<String>) {
        self.results.scanned_folders += 1;
        let path_size: usize = folders.iter().map(|s| s.len() + 3).sum();
        for entry in entries {
            if self.results.limited
                || self.visited >= MAX_VISITS
                || self.results.items.len() >= MAX_ENTRIES
                || self.started.elapsed() >= MAX_TIME
            {
                self.results.limited = true;
                return;
            }
            self.visited += 1;
            let Ok((entry, meta)) = entry.and_then(|e| e.metadata().map(|meta| (e, meta))) else {
                self.results.skipped += 1;
                continue;
            };
            let flags = meta.file_attributes();
            if !local::visible(flags) {
                continue;
            }
            let Ok(name) = entry.file_name().into_string() else {
                self.results.skipped += 1;
                continue;
            };
            if name.starts_with("~$") {
                continue;
            }
            // Even an attribute open can recall a virtual entry. Do not touch it.
            if !local::safe_name(&name)
                || meta.file_type().is_symlink()
                || flags & FILE_ATTRIBUTE_RECALL_ON_OPEN != 0
            {
                self.results.skipped += 1;
                continue;
            }
            let mut item = LinkedItem::describe(name, &meta);
            if !item.folder && item.extension().is_err() {
                continue;
            }
            if item.folder && folders.len() >= MAX_DEPTH {
                self.results.limited = true;
                return;
            }
            let path = entry.path();
            // Retain every parent handle without delete sharing until its children finish.
            let Ok(_held) = local::search_entry(&path, &mut item) else {
                self.results.skipped += 1;
                continue;
            };
            self.names += path_size + item.name.len();
            if self.names > NAME_BUDGET {
                self.results.limited = true;
                return;
            }
            let child = item.folder.then(|| (item.name.clone(), item.online_only));
            self.results.items.push(Hit {
                folders: folders.clone(),
                item,
            });
            if let Some((name, online)) = child {
                if online {
                    // Enumerating a partially populated folder can trigger a remote fetch.
                    self.results.skipped += 1;
                } else {
                    self.descend(&path, folders, name);
                }
            }
        }
    }

    fn descend(&mut self, path: &Path, folders: &mut Vec<String>, name: String) {
        if self.results.scanned_folders >= MAX_DIRECTORIES || self.started.elapsed() >= MAX_TIME {
            self.results.limited = true;
            return;
        }
        let Ok(entries) = fs::read_dir(path) else {
            self.results.skipped += 1;
            return;
        };
        folders.push(name);
        self.visit(entries, folders);
        folders.pop();
    }
}
