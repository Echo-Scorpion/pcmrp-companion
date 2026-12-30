//! The release pins a complete, read-only application resource directory. No
//! interpreter lookup, user-selected executable, external model path or link.
use super::{Pair, FAILED};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::Read,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf, Prefix},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    files: BTreeMap<String, String>,
}

pub(super) struct Bundle {
    pub exe: PathBuf,
    // Deny write and delete sharing until the worker exits.
    _locks: Vec<File>,
}

pub(super) fn system_path(root: &Path, drive: &str) -> bool {
    let [letter, b':'] = drive.as_bytes() else {
        return false;
    };
    let Some(Component::Prefix(prefix)) = root.components().next() else {
        return false;
    };
    root.is_absolute()
        && letter.is_ascii_alphabetic()
        && matches!(prefix.kind(), Prefix::Disk(d) | Prefix::VerbatimDisk(d) if letter.eq_ignore_ascii_case(&d))
}

fn local(root: &Path) -> Result<(), &'static str> {
    let drive = std::env::var("SystemDrive").map_err(|_| FAILED)?;
    if !system_path(root, &drive) {
        return Err(FAILED);
    }
    // Check the drive first. Looking up a child of a redirected parent can
    // itself follow a network link, even with symlink_metadata.
    for ancestor in root.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let meta = fs::symlink_metadata(ancestor).map_err(|_| FAILED)?;
        if !meta.is_dir() || meta.file_attributes() & 0x0400 != 0 {
            return Err(FAILED);
        }
    }
    Ok(())
}

fn lock(path: &Path) -> Result<File, &'static str> {
    let meta = fs::symlink_metadata(path).map_err(|_| FAILED)?;
    if !meta.is_file() || meta.file_attributes() & 0x0400 != 0 {
        return Err(FAILED);
    }
    OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(path)
        .map_err(|_| FAILED)
}

#[derive(Clone, Copy)]
pub(super) enum Model<'a> {
    Text(&'a Pair),
    ExtraText,
    Speech(&'a str),
    Writing(&'a str),
}

pub(super) fn language(value: &str) -> bool {
    let (code, region) = value
        .split_once('-')
        .map_or((value, None), |(a, b)| (a, Some(b)));
    (2..=3).contains(&code.len())
        && code.bytes().all(|b| b.is_ascii_lowercase())
        && region.map_or(true, |r| {
            r.len() == 2 && r.bytes().all(|b| b.is_ascii_uppercase())
        })
}

fn pair_files(pair: &Pair) -> Result<Vec<String>, &'static str> {
    if pair.source == pair.target || !language(&pair.source) || !language(&pair.target) {
        return Err(FAILED);
    }
    let mut files = vec!["translate.exe".to_owned()];
    for file in ["model.bin", "config.json", "source.spm", "target.spm"] {
        files.push(format!("models/{}/{}/{file}", pair.source, pair.target));
    }
    Ok(files)
}

impl Model<'_> {
    fn required(self) -> Result<Vec<String>, &'static str> {
        match self {
            Self::Text(pair) => pair_files(pair),
            Self::ExtraText => Ok(vec!["translate.exe".into()]),
            Self::Speech(code) if language(code) => Ok([
                "translate.exe",
                "voice/model.bin",
                "voice/config.json",
                "voice/vocabulary.txt",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect()),
            Self::Writing(code) if language(code) && code.split('-').next() == Some("en") => Ok([
                "translate.exe",
                "writer/tokenizer.json",
                "writer/onnx/embed_tokens_quantized.onnx",
                "writer/onnx/decoder_model_merged_quantized.onnx",
                "writer/onnx/vision_encoder_quantized.onnx",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect()),
            Self::Speech(_) | Self::Writing(_) => Err(FAILED),
        }
    }
    fn check_language(self, root: &Path) -> Result<(), &'static str> {
        let Self::Speech(tag) = self else {
            return Ok(());
        };
        local(&root.join("voice"))?;
        let mut vocabulary = String::new();
        lock(&root.join("voice/vocabulary.txt"))?
            .take(2_097_153)
            .read_to_string(&mut vocabulary)
            .map_err(|_| FAILED)?;
        let base = tag.split('-').next().ok_or(FAILED)?;
        let token = format!("<|{base}|>");
        if vocabulary.len() > 2_097_152 || !vocabulary.lines().any(|word| word == token) {
            return Err(FAILED);
        }
        Ok(())
    }
}

fn inventory(root: &Path, pin: &str, model: Model<'_>) -> Result<Manifest, &'static str> {
    if pin.len() != 64 {
        return Err(FAILED);
    }
    let required = model.required()?;
    local(root)?;
    let mut bytes = Vec::new();
    lock(&root.join("manifest.json"))?
        .take(2_097_153)
        .read_to_end(&mut bytes)
        .map_err(|_| FAILED)?;
    if bytes.len() > 2_097_152 || format!("{:x}", Sha256::digest(&bytes)) != pin {
        return Err(FAILED);
    }
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
    if manifest.format != "companion-ct2-v1"
        || manifest.files.len() > 8192
        || !required
            .iter()
            .all(|file| manifest.files.contains_key(file))
    {
        return Err(FAILED);
    }
    model.check_language(root)?;
    Ok(manifest)
}

fn visit(
    root: &Path,
    relative: &str,
    files: &mut BTreeMap<String, String>,
    stop: &AtomicBool,
    locks: &mut Vec<File>,
) -> Result<(), &'static str> {
    if relative.len() > 500 || relative.matches('/').count() > 16 {
        return Err(FAILED);
    }
    for entry in fs::read_dir(root.join(relative)).map_err(|_| FAILED)? {
        if stop.load(Ordering::Acquire) {
            return Err(FAILED);
        }
        let entry = entry.map_err(|_| FAILED)?;
        let name = entry.file_name().into_string().map_err(|_| FAILED)?;
        let key = format!("{relative}{name}");
        if key == "manifest.json" {
            continue;
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|_| FAILED)?;
        if meta.file_attributes() & 0x0400 != 0 {
            return Err(FAILED);
        }
        if meta.is_dir() {
            visit(root, &format!("{key}/"), files, stop, locks)?;
            continue;
        }
        let expected = files.remove(&key).ok_or(FAILED)?;
        let mut file = lock(&path)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 128 * 1024];
        loop {
            if stop.load(Ordering::Acquire) {
                return Err(FAILED);
            }
            let len = file.read(&mut buffer).map_err(|_| FAILED)?;
            if len == 0 {
                break;
            }
            hash.update(&buffer[..len]);
        }
        if format!("{:x}", hash.finalize()) != expected {
            return Err(FAILED);
        }
        locks.push(file);
    }
    Ok(())
}

pub(super) fn verify(
    root: &Path,
    pin: &str,
    model: Model<'_>,
    stop: &AtomicBool,
) -> Result<Bundle, &'static str> {
    let mut manifest = inventory(root, pin, model)?;
    let mut locks = Vec::new();
    visit(root, "", &mut manifest.files, stop, &mut locks)?;
    if !manifest.files.is_empty() {
        return Err(FAILED);
    }
    Ok(Bundle {
        exe: root.join("translate.exe"),
        _locks: locks,
    })
}

pub(super) fn available(root: &Path, pin: &str, model: Model<'_>) -> bool {
    // Only probe identity and presence while editing. Full verification is
    // repeated before the process starts and before any text goes to it.
    inventory(root, pin, model).is_ok()
        && model.required().is_ok_and(|files| {
            files.iter().all(|file| {
                let path = root.join(file);
                path.parent().is_some_and(|parent| local(parent).is_ok()) && lock(&path).is_ok()
            })
        })
}
