//! Retained, immutable PDFs beneath the enrolled instance's device directory.
//! Webviews supply Report identities, never paths, file contents or shell verbs.
use crate::{
    client::verify_artifact,
    device_files::{directory, information, options, read, resolved_path, write_new},
    viewer, Reply,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const LIMIT: u64 = 1_048_576;
const UNAVAILABLE: &str = "Retained PDF storage is unavailable or changed";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ArtifactInfo {
    pub report_id: Uuid,
    pub sha256: String,
    pub pages: u8,
    pub length: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    version: u8,
    instance_id: Uuid,
    artifact: ArtifactInfo,
}

pub struct ArtifactStore {
    instance: Uuid,
    root: PathBuf,
    // Deny rename/delete of the owned path components while this store lives.
    _directories: Vec<File>,
}

struct Verified {
    info: ArtifactInfo,
    bytes: Vec<u8>,
    _directory: File,
    pdf: File,
}

impl ArtifactStore {
    pub fn new(app_data: &Path, instance: Uuid) -> Result<Self, &'static str> {
        let mut root = app_data.to_path_buf();
        let mut directories = vec![directory(&root)?];
        for part in ["pilot".to_owned(), "artifacts".into(), instance.to_string()] {
            root.push(part);
            match fs::create_dir(&root) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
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
            .map_err(|_| "PDF storage is busy or unavailable")?;
        information(&file, false)?;
        Ok(file)
    }

    /// Called only for a successful authenticated artifact response. A failed
    /// publish retains evidence; no overwrite or recursive cleanup is attempted.
    pub fn retain(&self, report: Uuid, reply: &Reply) -> Result<ArtifactInfo, &'static str> {
        if reply.status != 200 || reply.body_base64.len() > 1_398_104 {
            return Err("Invalid PDF response");
        }
        let bytes = STANDARD
            .decode(&reply.body_base64)
            .map_err(|_| "Invalid PDF bytes")?;
        verify_artifact(&reply.headers, &bytes)?;
        let info = ArtifactInfo {
            report_id: report,
            sha256: reply.headers["X-PCMRP-Artifact-Sha256"].clone(),
            pages: reply.headers["X-PCMRP-Artifact-Pages"]
                .parse()
                .map_err(|_| "Invalid PDF pages")?,
            length: bytes.len() as u64,
        };
        let _lock = self.lock()?;
        if let Some(existing) = self.load(report)? {
            return if existing.info == info {
                Ok(info)
            } else {
                Err("Retained Report PDF changed")
            };
        }
        // Includes partial publications, so repeated failures cannot fill disk.
        if fs::read_dir(&self.root)
            .map_err(|_| UNAVAILABLE)?
            .take(65)
            .count()
            >= 65
        {
            return Err("Device PDF history is full; retained files are preserved");
        }
        let stage = self.root.join(format!("pending-{}", Uuid::new_v4()));
        fs::create_dir(&stage).map_err(|_| UNAVAILABLE)?;
        let guard = directory(&stage)?;
        write_new(&stage.join("report.pdf"), &bytes)?;
        let metadata = serde_json::to_vec(&Manifest {
            version: 1,
            instance_id: self.instance,
            artifact: info.clone(),
        })
        .map_err(|_| UNAVAILABLE)?;
        write_new(&stage.join("manifest.json"), &metadata)?;
        drop(guard);
        fs::rename(&stage, self.root.join(report.to_string())).map_err(|_| UNAVAILABLE)?;
        self.load(report)?
            .map(|value| value.info)
            .ok_or(UNAVAILABLE)
    }

    fn load(&self, report: Uuid) -> Result<Option<Verified>, &'static str> {
        let folder = self.root.join(report.to_string());
        match fs::symlink_metadata(&folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(UNAVAILABLE),
            Ok(_) => {}
        }
        let guard = directory(&folder)?;
        let (_manifest_file, metadata) = read(&folder.join("manifest.json"), 1024)?;
        let manifest: Manifest = serde_json::from_slice(&metadata).map_err(|_| UNAVAILABLE)?;
        if manifest.version != 1
            || manifest.instance_id != self.instance
            || manifest.artifact.report_id != report
        {
            return Err(UNAVAILABLE);
        }
        let path = folder.join("report.pdf");
        let (pdf, bytes) = read(&path, LIMIT)?;
        let headers = BTreeMap::from([
            (
                "Content-Length".into(),
                manifest.artifact.length.to_string(),
            ),
            (
                "X-PCMRP-Artifact-Pages".into(),
                manifest.artifact.pages.to_string(),
            ),
            (
                "X-PCMRP-Artifact-Sha256".into(),
                manifest.artifact.sha256.clone(),
            ),
        ]);
        verify_artifact(&headers, &bytes)?;
        Ok(Some(Verified {
            info: manifest.artifact,
            bytes,
            _directory: guard,
            pdf,
        }))
    }

    pub fn status(&self, report: Uuid) -> Result<Option<ArtifactInfo>, &'static str> {
        Ok(self.load(report)?.map(|value| value.info))
    }

    /// `destination` must come directly from the native Save dialog, not IPC.
    /// Existing files are never replaced, even if the dialog allowed selecting one.
    pub fn save(&self, report: Uuid, destination: &Path) -> Result<(), &'static str> {
        if !destination.is_absolute()
            || !destination
                .extension()
                .is_some_and(|value| value.eq_ignore_ascii_case("pdf"))
        {
            return Err("Choose a new PDF filename");
        }
        let verified = self.load(report)?.ok_or("Download this PDF first")?;
        write_new(destination, &verified.bytes)
    }

    pub fn open(&self, report: Uuid) -> Result<(), &'static str> {
        self.open_with(report, viewer::open)
    }

    fn open_with(
        &self,
        report: Uuid,
        launch: impl FnOnce(&Path) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        let verified = self.load(report)?.ok_or("Download this PDF first")?;
        // The PDF and directory remain locked against modification throughout
        // handoff to the local association. The viewer keeps its own lifetime.
        launch(&resolved_path(&verified.pdf)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    struct Fixture {
        root: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("pcmrp-pdf-test-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self { root }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            // The freshly generated root is an immediate child of temp, never
            // a caller path. Refuse recursive cleanup if that relation changes.
            assert_eq!(self.root.parent(), Some(std::env::temp_dir().as_path()));
            assert!(self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("pcmrp-pdf-test-"));
            fs::remove_dir_all(&self.root).unwrap();
        }
    }
    fn reply(bytes: &[u8]) -> Reply {
        Reply {
            status: 200,
            headers: BTreeMap::from([
                ("Content-Length".into(), bytes.len().to_string()),
                ("X-PCMRP-Artifact-Pages".into(), "1".into()),
                (
                    "X-PCMRP-Artifact-Sha256".into(),
                    format!("{:x}", Sha256::digest(bytes)),
                ),
            ]),
            body_base64: STANDARD.encode(bytes),
        }
    }

    #[test]
    fn retained_pdf_survives_restart_and_exports_identical_bytes_without_overwrite() {
        let fixture = Fixture::new();
        let instance = Uuid::new_v4();
        let report = Uuid::new_v4();
        let bytes = b"%PDF-synthetic checksum fixture";
        let original = ArtifactStore::new(&fixture.root, instance)
            .unwrap()
            .retain(report, &reply(bytes))
            .unwrap();
        let store = ArtifactStore::new(&fixture.root, instance).unwrap();
        assert_eq!(store.status(report).unwrap(), Some(original.clone()));
        assert_eq!(store.retain(report, &reply(bytes)).unwrap(), original);
        let destination = fixture.root.join("saved.pdf");
        store.save(report, &destination).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), bytes);
        assert!(store.save(report, &destination).is_err());
        assert!(store.save(report, &fixture.root.join("wrong.exe")).is_err());
        assert!(store.retain(report, &reply(b"%PDF-different")).is_err());
        assert!(ArtifactStore::new(&fixture.root, Uuid::new_v4())
            .unwrap()
            .status(report)
            .unwrap()
            .is_none());
    }

    #[test]
    fn corrupt_bytes_metadata_and_hard_links_cannot_reach_export() {
        let fixture = Fixture::new();
        let store = ArtifactStore::new(&fixture.root, Uuid::new_v4()).unwrap();
        let report = Uuid::new_v4();
        let bytes = b"%PDF-synthetic checksum fixture";
        let mut invalid = reply(bytes);
        invalid
            .headers
            .insert("X-PCMRP-Artifact-Sha256".into(), "0".repeat(64));
        assert!(store.retain(report, &invalid).is_err());
        assert!(store.status(report).unwrap().is_none());
        store.retain(report, &reply(bytes)).unwrap();
        let pdf = store.root.join(report.to_string()).join("report.pdf");
        fs::write(&pdf, b"%PDF-modified").unwrap();
        assert!(store
            .open_with(report, |_| panic!(
                "A changed PDF must never reach the viewer"
            ))
            .is_err());
        assert!(store.save(report, &fixture.root.join("bad.pdf")).is_err());
        assert!(!fixture.root.join("bad.pdf").exists());
        fs::write(&pdf, bytes).unwrap();
        fs::hard_link(&pdf, fixture.root.join("alias.pdf")).unwrap();
        assert!(store.status(report).is_err());
        fs::remove_file(fixture.root.join("alias.pdf")).unwrap();
        let metadata = store.root.join(report.to_string()).join("manifest.json");
        fs::write(metadata, b"{}").unwrap();
        assert!(store.status(report).is_err());
    }

    #[test]
    fn publication_is_bounded_and_held_files_cannot_be_changed() {
        let fixture = Fixture::new();
        let instance = Uuid::new_v4();
        let store = ArtifactStore::new(&fixture.root, instance).unwrap();
        let second = ArtifactStore::new(&fixture.root, instance).unwrap();
        let report = Uuid::new_v4();
        let response = reply(b"%PDF-synthetic checksum fixture");
        let lock = store.lock().unwrap();
        assert!(second.retain(report, &response).is_err());
        drop(lock);
        store.retain(report, &response).unwrap();
        store
            .open_with(report, |path| {
                assert_eq!(
                    path,
                    fs::canonicalize(store.root.join(report.to_string()).join("report.pdf"))
                        .unwrap()
                );
                assert!(fs::write(path, b"changed during handoff").is_err());
                Ok(())
            })
            .unwrap();
        let verified = store.load(report).unwrap().unwrap();
        let path = resolved_path(&verified.pdf).unwrap();
        assert!(fs::write(&path, b"changed").is_err());
        assert!(fs::remove_file(&path).is_err());
        drop(verified);
        for number in 0..63 {
            fs::create_dir(store.root.join(format!("pending-{number}"))).unwrap();
        }
        assert!(store.retain(Uuid::new_v4(), &response).is_err());
        assert!(store.status(report).unwrap().is_some());
    }
}
