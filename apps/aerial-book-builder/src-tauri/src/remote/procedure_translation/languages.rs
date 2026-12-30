//! Opt-in passive language data for the signed, bundled worker. Only a local
//! Known Folder and four pinned names are used. No path or URL crosses IPC.
mod disk;
mod http;
#[cfg(test)]
mod rehearsal;
#[cfg(test)]
mod tests;

use super::FAILED;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};

const INVALID: &str = "translation-pack-invalid";
const STORAGE: &str = "translation-pack-storage";
const DOWNLOAD: &str = "translation-pack-download";
type Result<T> = std::result::Result<T, &'static str>;
const REVISION: &str = "aa32bbdeba7880eff2096ec044cb155a340a9400";
const PACK: &str = "madlad400-aa32bbdeba7880eff2096ec044cb155a340a9400";
const PART: &str = "madlad400-aa32bbdeba7880eff2096ec044cb155a340a9400.partial";
const GUARD: &str = "madlad400-aa32bbdeba7880eff2096ec044cb155a340a9400.lock";
const CHUNK: usize = 128 * 1024;
static PROGRESS: AtomicU64 = AtomicU64::new(0);
static SUSPECT: AtomicBool = AtomicBool::new(false);

struct Pin {
    name: &'static str,
    size: u64,
    sha256: &'static str,
    // Hugging Face Xet object names are distinct from the SHA-256 of file bytes.
    xet: Option<&'static str>,
}

const PINS: [Pin; 4] = [
    Pin {
        name: "config.json",
        size: 224,
        sha256: "90fb54962455a4e0a0bc7235c0f063d7e46d9c1a1ae003af8059809abd6aeece",
        xet: None,
    },
    Pin {
        name: "shared_vocabulary.json",
        size: 5_477_099,
        sha256: "c327551ce3ca6efc7b437e11a267f79979893332dda8a1d146e2c950815193f8",
        xet: None,
    },
    Pin {
        name: "spiece.model",
        size: 4_427_844,
        sha256: "ef11ac9a22c7503492f56d48dce53be20e339b63605983e9f27d2cd0e0f3922c",
        xet: Some("cf03f452d414001e4c29508dae64ca0e338da1129a8b2b45e3ba527a53319e71"),
    },
    Pin {
        name: "model.bin",
        size: 2_950_208_329,
        sha256: "77b9fd9ab97c1259d07089b5f854393dad81bc5fb5647d3f9a5d101c94f40daa",
        xet: Some("d76dc623de135eed1dd09d0af8932a21e09dbe6378958619361ce8d6205f468b"),
    },
];
pub(super) const BYTES: u64 = PINS[0].size + PINS[1].size + PINS[2].size + PINS[3].size;

pub(super) struct Pack {
    pub(super) root: PathBuf,
    // Keep the complete path and the four verified files open until worker exit.
    _locks: Vec<File>,
}

fn running(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        Err(FAILED)
    } else {
        Ok(())
    }
}

fn intact(file: &mut File, pin: &Pin, stop: &AtomicBool) -> Result<bool> {
    if file.metadata().map_err(|_| STORAGE)?.len() != pin.size {
        return Ok(false);
    }
    let mut buffer = vec![0u8; CHUNK];
    let mut hash = Sha256::new();
    let mut total = 0;
    loop {
        running(stop)?;
        let count = file.read(&mut buffer).map_err(|_| STORAGE)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > pin.size {
            return Ok(false);
        }
        hash.update(&buffer[..count]);
    }
    Ok(total == pin.size && format!("{:x}", hash.finalize()) == pin.sha256)
}

fn checked(root: &Path, pins: &[Pin], stop: Option<&AtomicBool>) -> Result<Pack> {
    let mut locks = disk::hold_path(root)?;
    if disk::names(root, pins)? != pins.len() {
        return Err(INVALID);
    }
    for pin in pins {
        let mut file = disk::read(&root.join(pin.name))?;
        let ok = match stop {
            None => file.metadata().map_err(|_| STORAGE)?.len() == pin.size,
            Some(stop) => intact(&mut file, pin, stop)?,
        };
        if !ok {
            return Err(INVALID);
        }
        locks.push(file);
    }
    Ok(Pack {
        root: root.to_owned(),
        _locks: locks,
    })
}

fn verified(root: &Path, pins: &[Pin], stop: &AtomicBool) -> Result<Pack> {
    running(stop)?;
    let pack = checked(root, pins, Some(stop))?;
    running(stop)?;
    Ok(pack)
}

pub(super) fn available() -> bool {
    !SUSPECT.load(Ordering::Acquire)
        && disk::base()
            .and_then(|base| checked(&base.join(PACK), &PINS, None))
            .is_ok()
}

pub(super) fn progress() -> u64 {
    PROGRESS.load(Ordering::Acquire)
}

pub(super) fn verify(stop: &AtomicBool) -> Result<Pack> {
    let result = verified(&disk::base()?.join(PACK), &PINS, stop);
    if !stop.load(Ordering::Acquire) {
        SUSPECT.store(result.is_err(), Ordering::Release);
    }
    result
}

#[cfg(test)]
pub(super) fn verify_fixture(root: &Path, stop: &AtomicBool) -> Result<Pack> {
    verified(root, &PINS, stop)
}

type Emit<'a> = dyn FnMut(&[u8]) -> Result<()> + 'a;
type Fetch<'a> = dyn FnMut(&Pin, &mut Emit<'_>) -> Result<()> + 'a;

fn stage(
    path: &Path,
    pin: &Pin,
    stop: &AtomicBool,
    bytes: &AtomicU64,
    fetch: &mut Fetch<'_>,
) -> Result<()> {
    let mut output = disk::new_file(path)?;
    let mut hash = Sha256::new();
    let mut total = 0;
    fetch(pin, &mut |chunk| {
        running(stop)?;
        if chunk.len() as u64 > pin.size - total {
            return Err(INVALID);
        }
        output.write_all(chunk).map_err(|_| STORAGE)?;
        hash.update(chunk);
        total += chunk.len() as u64;
        bytes.fetch_add(chunk.len() as u64, Ordering::Release);
        Ok(())
    })?;
    running(stop)?;
    if total != pin.size || format!("{:x}", hash.finalize()) != pin.sha256 {
        return Err(INVALID);
    }
    output.sync_all().map_err(|_| STORAGE)?;
    running(stop)
}

fn install_to(
    base: &Path,
    pins: &[Pin],
    stop: &AtomicBool,
    bytes: &AtomicU64,
    mut fetch: impl FnMut(&Pin, &mut Emit<'_>) -> Result<()>,
) -> Result<()> {
    running(stop)?;
    let _base = disk::hold_path(base)?;
    let _exclusive = disk::exclusive(&base.join(GUARD))?;
    bytes.store(0, Ordering::Release);
    let root = base.join(PACK);
    let _folder = disk::subdir(&root)?;
    disk::names(&root, pins)?;
    let part = base.join(PART);
    disk::discard_partial(&part)?;
    for pin in pins {
        running(stop)?;
        let target = root.join(pin.name);
        if disk::present(&target)? && intact(&mut disk::read(&target)?, pin, stop)? {
            bytes.fetch_add(pin.size, Ordering::Release);
            continue;
        }
        // Never expose a partially downloaded file under an accepted model name.
        // Retain fully verified files across retries. A damaged copy is only
        // replaced after its replacement has passed both size and digest checks.
        disk::space(base, pin.size)?;
        let result = stage(&part, pin, stop, bytes, &mut fetch)
            .and_then(|()| fs::rename(&part, &target).map_err(|_| STORAGE));
        if result.is_err() {
            disk::discard_partial(&part)?;
            return result;
        }
    }
    verified(&root, pins, stop).map(drop)
}

pub(super) fn install(stop: &AtomicBool) -> Result<()> {
    running(stop)?;
    if cfg!(test) {
        return Err(FAILED);
    }
    let (base, _folders) = disk::prepare()?;
    let result = install_to(&base, &PINS, stop, &PROGRESS, |pin, emit| {
        http::download(pin, stop, emit)
    });
    SUSPECT.store(result.is_err(), Ordering::Release);
    result
}
