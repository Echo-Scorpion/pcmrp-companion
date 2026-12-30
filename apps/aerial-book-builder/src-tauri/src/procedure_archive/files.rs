//! The working file is private and deleted by Windows on close. A native save copies
//! the finished archive to a new sibling, flushes it, and publishes without replacement.
use super::{Index, Result, LIMIT};
use serde::Serialize;
use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Seek, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, Prefix};
use uuid::Uuid;
use windows::core::HSTRING;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{
    FileDispositionInfo, MoveFileExW, SetFileInformationByHandle, DELETE,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_DELETE_ON_CLOSE,
    FILE_GENERIC_WRITE, MOVEFILE_WRITE_THROUGH,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const WRITE: &str = "Could not write the procedure ZIP. Check the available disk space.";
const DESTINATION: &str =
    "Choose a new .zip file in a writable folder. Existing files cannot be replaced.";
const MAX_BYTES: u64 = 64 * 1024 * 1024 * 1024;
const MAX_SOURCE: u64 = 24 * 1024 * 1024;

pub(super) fn ordinary_name(name: &str) -> bool {
    // Windows also reserves device names before extensions and superscript suffixes.
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])
        && !name.chars().any(char::is_control)
        && !matches!(
            stem.as_str(),
            "AUX" | "CON" | "PRN" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
        )
        && !stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|suffix| {
                matches!(
                    suffix,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
}

fn ordinary_path(path: &Path, local: bool) -> bool {
    if !path.is_absolute() {
        return false;
    }
    path.components().all(|component| match component {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) => true,
            Prefix::UNC(_, _) | Prefix::VerbatimUNC(_, _) => !local,
            _ => false,
        },
        Component::RootDir => true,
        Component::Normal(name) => name.to_str().is_some_and(ordinary_name),
        _ => false,
    })
}

pub(super) struct Archive {
    zip: ZipWriter<File>,
    size: u64,
}

impl Archive {
    pub(super) fn new(root: &Path) -> Result<Self> {
        if !ordinary_path(root, true) {
            return Err(WRITE);
        }
        let directory = fs::symlink_metadata(root).map_err(|_| WRITE)?;
        if !directory.is_dir() || directory.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        {
            return Err(WRITE);
        }
        let scratch = root.join(format!(".procedures-{}.part", Uuid::new_v4()));
        let file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE.0)
            .open(scratch)
            .map_err(|_| WRITE)?;
        Ok(Self {
            zip: ZipWriter::new(file),
            size: 0,
        })
    }

    fn start(&mut self, path: &str) -> Result<()> {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        self.zip.start_file(path, options).map_err(|_| WRITE)
    }

    pub(super) fn bytes(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
        self.size += bytes.len() as u64;
        if self.size > MAX_BYTES {
            return Err(LIMIT);
        }
        self.start(name)?;
        self.zip.write_all(bytes).map_err(|_| WRITE)
    }

    fn json(&mut self, name: &str, value: &impl Serialize, limit: u64) -> Result<()> {
        self.start(name)?;
        let capacity = limit.min(MAX_BYTES - self.size);
        let mut entry = JsonEntry {
            output: BufWriter::with_capacity(64 * 1024, &mut self.zip),
            remaining: capacity,
            exceeded: false,
        };
        serde_json::to_writer_pretty(&mut entry, value).map_err(|_| {
            if entry.exceeded {
                LIMIT
            } else {
                WRITE
            }
        })?;
        entry.flush().map_err(|_| WRITE)?;
        self.size += capacity - entry.remaining;
        Ok(())
    }

    pub(super) fn source(&mut self, path: &str, value: &Value) -> Result<()> {
        self.json(path, value, MAX_SOURCE)
    }

    pub(super) fn finish(mut self, index: &Index<'_>, destination: &Path) -> Result<()> {
        self.json("index.json", index, MAX_BYTES)?;
        let mut completed = self.zip.finish().map_err(|_| WRITE)?;
        let length = completed.metadata().map_err(|_| WRITE)?.len();
        if length > MAX_BYTES {
            return Err(LIMIT);
        }
        completed.rewind().map_err(|_| WRITE)?;
        publish(
            BufReader::with_capacity(256 * 1024, completed),
            length,
            destination,
            "zip",
        )
    }
}

// Stream the entire index without assembling another potentially large JSON buffer.
struct JsonEntry<'a> {
    output: BufWriter<&'a mut ZipWriter<File>>,
    remaining: u64,
    exceeded: bool,
}

impl Write for JsonEntry<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() as u64 > self.remaining {
            self.exceeded = true;
            return Err(io::Error::other(LIMIT));
        }
        let n = self.output.write(bytes)?;
        self.remaining -= n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

fn remove_on_close(file: &File, delete: bool) -> Result<()> {
    let info = FILE_DISPOSITION_INFO { DeleteFile: delete };
    // SAFETY: the exclusive handle remains open and Windows reads this fixed-size
    // disposition structure synchronously. Only our own create_new staging file is used.
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            std::ptr::from_ref(&info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    }
    .map_err(|_| DESTINATION)
}

/// Recorder packages never replace an existing ZIP.
pub(crate) fn publish_package(bytes: &[u8], destination: &Path) -> Result<()> {
    publish(bytes, bytes.len() as u64, destination, "zip")
}

/// The reviewed PDF must have exactly the same new-file and cleanup guarantees as a ZIP.
pub(crate) fn publish_pdf(bytes: &[u8], destination: &Path) -> Result<()> {
    publish(bytes, bytes.len() as u64, destination, "pdf").map_err(|error| {
        if error == WRITE {
            "Could not write the procedure PDF. Check the available disk space."
        } else {
            "Choose a new .pdf file in a writable folder. Existing files cannot be replaced."
        }
    })
}

fn publish(
    mut input: impl io::Read,
    length: u64,
    destination: &Path,
    extension: &str,
) -> Result<()> {
    if !ordinary_path(destination, false)
        || !destination
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        || destination.try_exists().map_err(|_| DESTINATION)?
    {
        return Err(DESTINATION);
    }
    let staging = destination.with_file_name(format!(".procedures-{}.part", Uuid::new_v4()));
    let mut output = OpenOptions::new()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .access_mode(FILE_GENERIC_WRITE.0 | DELETE.0)
        .open(&staging)
        .map_err(|_| DESTINATION)?;
    let result = (|| {
        remove_on_close(&output, true)?;
        if io::copy(&mut input, &mut output).map_err(|_| WRITE)? != length {
            return Err(WRITE);
        }
        output.sync_all().map_err(|_| WRITE)?;
        remove_on_close(&output, false)
    })();
    drop(output);
    if let Err(error) = result {
        let _ = fs::remove_file(&staging);
        return Err(error);
    }
    let from = HSTRING::from(staging.as_os_str());
    let to = HSTRING::from(destination.as_os_str());
    // SAFETY: the strings live through this call. Both paths have the same parent.
    // No REPLACE_EXISTING or COPY_ALLOWED flag, including if another save won a race.
    if unsafe { MoveFileExW(&from, &to, MOVEFILE_WRITE_THROUGH) }.is_err() {
        let _ = fs::remove_file(staging);
        return Err(DESTINATION);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn short_copy_discards_the_staged_destination() {
    let root = std::env::temp_dir().join(format!("save-test-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let path = root.join("fixture");
    fs::write(&path, b"partial").unwrap();
    let short = File::open(&path).unwrap();
    assert_eq!(
        publish(short, 100, &root.join("result.zip"), "zip"),
        Err(WRITE)
    );
    fs::remove_file(path).unwrap();
    fs::remove_dir(root).unwrap();
}
