//! Optional offline translation, transcription and writing for WebView2.
mod bundle;
mod languages;
mod voice;
mod writer;
use bundle::Model;
#[cfg(test)]
mod tests;

use super::{blocking, RemoteState};
use crate::library::Grant;
use pcmrp_pilot_client::ServiceContext;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command as Process, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;
use uuid::Uuid;

const FAILED: &str = "translation-unavailable";
const PIN: Option<&str> = option_env!("COMPANION_TRANSLATION_MANIFEST_SHA256");
const MAX_REQUEST: usize = 512 * 1024;
const MAX_REPLY: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    expected_context: ServiceContext,
    command: Command,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    WriterStatus {
        kind: writer::Kind,
        language: String,
    },
    Draft {
        id: Uuid,
        request: writer::Draft,
    },
    SpeechStatus {
        language: String,
    },
    Transcribe {
        id: Uuid,
        language: String,
        pcm: String,
    },
    LanguageStatus {},
    GetLanguages {
        id: Uuid,
        consent: bool,
    },
    Availability {
        source: String,
        target: String,
    },
    Translate {
        id: Uuid,
        source: String,
        target: String,
        texts: Vec<String>,
    },
    Cancel {
        id: Uuid,
    },
}
struct Pair {
    source: String,
    target: String,
}
struct Job {
    id: Uuid,
    stop: Arc<AtomicBool>,
}
struct Active {
    id: Uuid,
    context: ServiceContext,
    stop: Arc<AtomicBool>,
}
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

impl Job {
    fn download(id: Uuid, context: &ServiceContext, consent: bool) -> Result<Self, &'static str> {
        if !consent {
            return Err(FAILED);
        }
        Self::reserve(id, context)
    }

    fn reserve(id: Uuid, context: &ServiceContext) -> Result<Self, &'static str> {
        let mut active = ACTIVE.lock().map_err(|_| FAILED)?;
        if active.is_some() {
            return Err(FAILED);
        }
        let stop = Arc::new(AtomicBool::new(false));
        *active = Some(Active {
            id,
            context: context.clone(),
            stop: stop.clone(),
        });
        Ok(Self { id, stop })
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            if active.as_ref().is_some_and(|work| work.id == self.id) {
                *active = None;
            }
        }
    }
}
fn cancel(id: Uuid, context: &ServiceContext) {
    if let Ok(active) = ACTIVE.lock() {
        if let Some(work) = active
            .as_ref()
            .filter(|work| work.id == id && &work.context == context)
        {
            work.stop.store(true, Ordering::Release);
        }
    }
}

fn valid_text(text: &str, limit: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= limit
        && !text.chars().any(|c| c.is_control() && c != '\n')
}
fn reply(bytes: &[u8], count: usize) -> Result<Value, &'static str> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Response {
        translations: Vec<String>,
    }
    if bytes.len() > MAX_REPLY {
        return Err(FAILED);
    }
    let result: Response = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
    if result.translations.len() != count
        || !result.translations.iter().all(|s| valid_text(s, 4800))
    {
        return Err(FAILED);
    }
    Ok(json!({"translations":result.translations}))
}

// The small English to Spanish model remains available without an optional
// download. Region tags on other pairs route through their base language.
fn extra_pair(pair: &Pair) -> bool {
    const LANGUAGES: &[&str] = &[
        "en", "pt", "es", "ru", "pl", "hu", "ro", "bg", "id", "hi", "fr", "de", "sv", "nl", "it",
        "vi", "zh", "sk", "ht", "no", "uk", "km", "ja", "ar", "si", "fil", "th", "my",
    ];
    let base = |tag: &String| tag.split('-').next().unwrap_or_default().to_owned();
    let (source, target) = (base(&pair.source), base(&pair.target));
    bundle::language(&pair.source)
        && bundle::language(&pair.target)
        && (pair.source != "en" || pair.target != "es")
        && source != target
        && LANGUAGES.contains(&source.as_str())
        && LANGUAGES.contains(&target.as_str())
}

fn translate(
    root: &Path,
    pin: &str,
    pair: &Pair,
    texts: &[String],
    job: &Job,
) -> Result<Value, &'static str> {
    translate_using(root, pin, pair, texts, job, languages::verify)
}

fn translate_using(
    root: &Path,
    pin: &str,
    pair: &Pair,
    texts: &[String],
    job: &Job,
    verify: impl FnOnce(&AtomicBool) -> Result<languages::Pack, &'static str>,
) -> Result<Value, &'static str> {
    if texts.is_empty() || texts.len() > 2048 || !texts.iter().all(|text| valid_text(text, 1200)) {
        return Err(FAILED);
    }
    let payload =
        serde_json::to_vec(&json!({"source":pair.source,"target":pair.target,"texts":texts}))
            .map_err(|_| FAILED)?;
    if payload.len() > MAX_REQUEST {
        return Err(FAILED);
    }
    let bytes = if extra_pair(pair) {
        let data = verify(&job.stop)?;
        exchange_with_data(root, pin, Model::ExtraText, payload, job, Some(&data))?
    } else {
        exchange(root, pin, Model::Text(pair), payload, job)?
    };
    reply(&bytes, texts.len())
}

// The embedded interpreter needs SystemRoot to locate Windows libraries. Ask
// Windows for its directory without inheriting user PATH or Python settings.
fn windows_root() -> Result<std::ffi::OsString, &'static str> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
    let mut buf = vec![0u16; 32768];
    // SAFETY: the Windows binding receives a writable slice with its exact length.
    let len = unsafe { GetSystemWindowsDirectoryW(Some(&mut buf)) } as usize;
    if len == 0 || len >= buf.len() {
        return Err(FAILED);
    }
    Ok(std::ffi::OsString::from_wide(&buf[..len]))
}

fn exchange(
    root: &Path,
    pin: &str,
    model: Model<'_>,
    payload: Vec<u8>,
    job: &Job,
) -> Result<Vec<u8>, &'static str> {
    exchange_with_data(root, pin, model, payload, job, None)
}

fn exchange_with_data(
    root: &Path,
    pin: &str,
    model: Model<'_>,
    payload: Vec<u8>,
    job: &Job,
    data: Option<&languages::Pack>,
) -> Result<Vec<u8>, &'static str> {
    if matches!(model, Model::ExtraText) != data.is_some() {
        return Err(FAILED);
    }
    let bundle = bundle::verify(root, pin, model, &job.stop)?;
    if job.stop.load(Ordering::Acquire) {
        return Err(FAILED);
    }
    let mut process = Process::new(&bundle.exe);
    process.current_dir(root).env_clear()
        .env("SystemRoot", windows_root()?)
        .env("OPENBLAS_NUM_THREADS","1").env("OMP_NUM_THREADS","1")
        .env("PYTHONNOUSERSITE","1").env("PYTHONDONTWRITEBYTECODE","1")
        .env("HF_HUB_OFFLINE","1").env("TRANSFORMERS_OFFLINE","1")
        .env("TOKENIZERS_PARALLELISM","false")
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let timeout = if let Some(data) = data {
        process.env("COMPANION_LANGUAGE_DATA", &data.root);
        Duration::from_secs(300)
    } else {
        Duration::from_secs(75)
    };
    let mut child = process.spawn().map_err(|_| FAILED)?;
    let started = Instant::now();
    let input = child.stdin.take();
    let output = child.stdout.take();
    // Drain the bounded pipe while polling the child, including during large
    // writes. On cancellation a blocked pipe must not hold the worker open.
    let exchange = thread::Builder::new().spawn(move || -> Result<Vec<u8>, &'static str> {
        let mut input = input.ok_or(FAILED)?;
        input.write_all(&payload).map_err(|_| FAILED)?;
        drop(input);
        let mut bytes = Vec::new();
        output
            .ok_or(FAILED)?
            .take(MAX_REPLY as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| FAILED)?;
        Ok(bytes)
    });
    let complete = loop {
        if exchange.is_err() || job.stop.load(Ordering::Acquire) || started.elapsed() >= timeout {
            break false;
        }
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(_) => break false,
        }
    };
    if !complete {
        let _ = child.kill();
        let _ = child.wait();
        return Err(FAILED);
    }
    let bytes = exchange.map_err(|_| FAILED)?.join().map_err(|_| FAILED)??;
    if bytes.len() > MAX_REPLY || job.stop.load(Ordering::Acquire) {
        return Err(FAILED);
    }
    Ok(bytes)
}

pub(super) async fn run(
    remote: &RemoteState,
    params: Value,
    app: &tauri::AppHandle,
) -> Result<Value, String> {
    let Request {
        expected_context,
        command,
    } = serde_json::from_value(params).map_err(|_| FAILED)?;
    let root = app
        .path()
        .resource_dir()
        .map_err(|_| FAILED)?
        .join("translation");
    match command {
        Command::Cancel { id } => {
            cancel(id, &expected_context);
            Ok(Value::Null)
        }
        Command::LanguageStatus {} => {
            blocking(&remote.reads, move || {
                let supported =
                    PIN.is_some_and(|pin| bundle::available(&root, pin, Model::ExtraText));
                Ok(json!({
                    "supported":supported,
                    "available":supported && languages::available(),
                    "bytes":languages::BYTES,
                    "completed":languages::progress(),
                }))
            })
            .await
        }
        Command::GetLanguages { id, consent } => {
            let pin = PIN.ok_or(FAILED)?;
            // This job has its own single slot. A long download must never
            // occupy a shared inventory or procedure data read permit.
            let job = Job::download(id, &expected_context, consent)?;
            remote
                .check_local_grant(&expected_context, Grant::Author)
                .await?;
            tauri::async_runtime::spawn_blocking(move || {
                if !bundle::available(&root, pin, Model::ExtraText) {
                    return Err(FAILED);
                }
                languages::install(&job.stop)
            })
            .await
            .map_err(|_| FAILED)??;
            remote
                .check_local_grant(&expected_context, Grant::Author)
                .await?;
            Ok(json!({"available":true}))
        }
        Command::Availability { .. }
        | Command::SpeechStatus { .. }
        | Command::WriterStatus { .. } => {
            let Some(pin) = PIN else {
                return Ok(json!({"available":false}));
            };
            blocking(&remote.reads, move || {
                let available = match command {
                    Command::Availability { source, target } => {
                        let pair = Pair { source, target };
                        if extra_pair(&pair) {
                            bundle::available(&root, pin, Model::ExtraText)
                                && languages::available()
                        } else {
                            bundle::available(&root, pin, Model::Text(&pair))
                        }
                    }
                    Command::WriterStatus { language, kind } => match kind {
                        writer::Kind::Polish | writer::Kind::Reason | writer::Kind::Quiz => {
                            bundle::available(&root, pin, Model::Writing(&language))
                        }
                    },
                    Command::SpeechStatus { language } => {
                        bundle::available(&root, pin, Model::Speech(&language))
                    }
                    _ => return Err(FAILED),
                };
                Ok(json!({"available":available}))
            })
            .await
        }
        Command::Translate { id, .. }
        | Command::Transcribe { id, .. }
        | Command::Draft { id, .. } => {
            let grant = match &command {
                Command::Draft { request, .. } => request.grant(),
                _ => Grant::Author,
            };
            let pin = PIN.ok_or(FAILED)?;
            let job = Job::reserve(id, &expected_context)?;
            remote.check_local_grant(&expected_context, grant).await?;
            let result = blocking(&remote.reads, move || match command {
                Command::Translate {
                    source,
                    target,
                    texts,
                    ..
                } => translate(&root, pin, &Pair { source, target }, &texts, &job),
                Command::Draft { request, .. } => request.run(&root, pin, &job),
                Command::Transcribe { language, pcm, .. } => {
                    voice::transcribe(&root, pin, &language, pcm, &job)
                }
                _ => Err(FAILED),
            })
            .await?;
            remote.check_local_grant(&expected_context, grant).await?;
            Ok(result)
        }
    }
}
