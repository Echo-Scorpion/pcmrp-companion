//! Per-user storage only. Inspect each ancestor before touching a child; keep
//! directory handles without delete sharing and data handles read-shared only.
use super::{Pin, Result, INVALID, STORAGE};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_FLAG_SEQUENTIAL_SCAN, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
    System::Com::CoTaskMemFree,
    UI::Shell::{FOLDERID_LocalAppData, SHGetKnownFolderPath, KF_FLAG_DONT_VERIFY},
};

fn local_data() -> Result<PathBuf> {
    let mut ptr = null_mut();
    // SAFETY: request the current user's local application data path into one
    // Windows-allocated NUL-terminated string. Do not create or probe the path.
    let hr = unsafe {
        SHGetKnownFolderPath(
            &FOLDERID_LocalAppData,
            KF_FLAG_DONT_VERIFY as u32,
            null_mut(),
            &mut ptr,
        )
    };
    if ptr.is_null() {
        return Err(STORAGE);
    }
    let path = if hr >= 0 {
        // SAFETY: a successful SHGetKnownFolderPath returns a terminated string.
        // Copy it before releasing the task allocator's buffer.
        unsafe {
            let mut len = 0;
            while *ptr.add(len) != 0 {
                len += 1;
            }
            PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(ptr, len)))
        }
    } else {
        PathBuf::new()
    };
    // SAFETY: this is the buffer returned by the shell above, including on failure.
    unsafe {
        CoTaskMemFree(ptr.cast());
    }
    if path.as_os_str().is_empty() {
        return Err(STORAGE);
    }
    Ok(path)
}

pub(super) fn base() -> Result<PathBuf> {
    Ok(local_data()?.join("PCMRPCompanion").join("Translation"))
}

fn existing(error: std::io::Error) -> &'static str {
    if error.kind() == ErrorKind::NotFound {
        INVALID
    } else {
        STORAGE
    }
}

fn directory(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path)
        .map_err(existing)?;
    let meta = file.metadata().map_err(|_| STORAGE)?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(STORAGE);
    }
    Ok(file)
}

pub(super) fn hold_path(path: &Path) -> Result<Vec<File>> {
    let windows = super::super::windows_root().map_err(|_| STORAGE)?;
    let drive = windows
        .to_str()
        .and_then(|root| root.get(..2))
        .ok_or(STORAGE)?;
    if !super::super::bundle::system_path(path, drive)
        || path.components().any(|part| match part {
            Component::CurDir | Component::ParentDir => true,
            Component::Normal(name) => name
                .to_str()
                .map_or(true, |s| s.contains(':') || s.ends_with(['.', ' '])),
            _ => false,
        })
    {
        return Err(STORAGE);
    }
    path.ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(directory)
        .collect()
}

pub(super) fn subdir(path: &Path) -> Result<File> {
    match fs::create_dir(path) {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::AlreadyExists => {}
        _ => return Err(STORAGE),
    }
    directory(path)
}

pub(super) fn prepare() -> Result<(PathBuf, Vec<File>)> {
    let mut path = local_data()?;
    let mut handles = hold_path(&path)?;
    for name in ["PCMRPCompanion", "Translation"] {
        path.push(name);
        handles.push(subdir(&path)?);
    }
    Ok((path, handles))
}

pub(super) fn names(root: &Path, pins: &[Pin]) -> Result<usize> {
    let mut count = 0;
    for item in fs::read_dir(root).map_err(|_| STORAGE)? {
        let item = item.map_err(|_| STORAGE)?;
        let name = item.file_name();
        if !pins.iter().any(|p| name == p.name) {
            return Err(INVALID);
        }
        count += 1;
    }
    Ok(count)
}

fn single(file: File) -> Result<File> {
    let meta = file.metadata().map_err(|_| STORAGE)?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(STORAGE);
    }
    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // SAFETY: the handle remains live, and the output is initialized only on success.
    let rc = unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) };
    if rc == 0 {
        return Err(STORAGE);
    }
    // SAFETY: GetFileInformationByHandle just initialized the structure.
    if unsafe { info.assume_init() }.nNumberOfLinks != 1 {
        return Err(STORAGE);
    }
    Ok(file)
}

pub(super) fn read(path: &Path) -> Result<File> {
    single(
        OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN)
            .open(path)
            .map_err(existing)?,
    )
}

pub(super) fn new_file(path: &Path) -> Result<File> {
    single(
        OpenOptions::new()
            .create_new(true)
            .write(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| STORAGE)?,
    )
}

pub(super) fn exclusive(path: &Path) -> Result<File> {
    let file = single(
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .read(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| STORAGE)?,
    )?;
    if file.metadata().map_err(|_| STORAGE)?.len() != 0 {
        return Err(STORAGE);
    }
    Ok(file)
}

pub(super) fn present(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta)
            if meta.is_file() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 =>
        {
            Ok(true)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        _ => Err(STORAGE),
    }
}

pub(super) fn discard_partial(path: &Path) -> Result<()> {
    if present(path)? {
        drop(read(path)?);
        fs::remove_file(path).map_err(|_| STORAGE)?;
    }
    Ok(())
}

pub(super) fn space(base: &Path, need: u64) -> Result<()> {
    let wide = base
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut bytes = 0u64;
    // SAFETY: NUL-terminated directory and a writable caller-quota result.
    let rc = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut bytes, null_mut(), null_mut()) };
    if rc == 0 || bytes < need + 128 * 1024 * 1024 {
        return Err(STORAGE);
    }
    Ok(())
}
