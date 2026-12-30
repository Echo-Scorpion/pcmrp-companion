//! Handle-verified device files; reject reparse points and hard links.
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle};
use std::path::{Path, PathBuf};
use windows_sys::Win32::Storage::FileSystem::*;

const UNAVAILABLE: &str = "Retained PDF storage is unavailable or changed";

/// Resolve the object already held by the caller, including AppData redirection.
/// An external Shell process does not necessarily share our filesystem aliases.
pub(crate) fn resolved_path(file: &File) -> Result<PathBuf, &'static str> {
    let mut buffer = vec![0u16; 32768];
    // SAFETY: file owns a live handle; buffer is writable for its declared size.
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            0,
        )
    } as usize;
    if length == 0 || length >= buffer.len() {
        return Err(UNAVAILABLE);
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..length])))
}

pub(crate) fn options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .security_qos_flags(SECURITY_IDENTIFICATION);
    options
}

pub(crate) fn information(file: &File, directory: bool) -> Result<(), &'static str> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live Windows handle; info is writable for the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

pub(crate) fn directory(path: &Path) -> Result<File, &'static str> {
    let file = options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .map_err(|_| UNAVAILABLE)?;
    information(&file, true)?;
    Ok(file)
}

pub(crate) fn read(path: &Path, limit: u64) -> Result<(File, Vec<u8>), &'static str> {
    let file = options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .map_err(|_| UNAVAILABLE)?;
    information(&file, false)?;
    if file.metadata().map_err(|_| UNAVAILABLE)?.len() > limit {
        return Err(UNAVAILABLE);
    }
    let mut bytes = Vec::new();
    (&file)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > limit {
        return Err(UNAVAILABLE);
    }
    Ok((file, bytes))
}

pub(crate) fn write_new(path: &Path, bytes: &[u8]) -> Result<(), &'static str> {
    let mut file = options()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open(path)
        .map_err(|_| "Could not create a new PDF file; choose an unused filename")?;
    information(&file, false)?;
    file.write_all(bytes)
        .map_err(|_| "PDF write did not complete")?;
    file.sync_all().map_err(|_| "PDF write did not complete")
}
