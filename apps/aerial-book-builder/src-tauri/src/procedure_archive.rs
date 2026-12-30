//! One approved library export for the native main window. The webview never supplies
//! a path. A session owns its private ZIP until a separately authorized native save.
mod content;
mod files;
mod manual;

use content::{Attachment, Source};
pub(crate) use files::{publish_package, publish_pdf};
use files::Archive;
use manual::Manual;
use pcmrp_pilot_client::ServiceContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use uuid::Uuid;

const INVALID: &str = "The approved procedure list or its contents changed. Start a new export.";
const MISSING: &str = "This procedure export is no longer open. Start a new export.";
const INCOMPLETE: &str =
    "Some instructions, translations, manuals or media are missing. No ZIP was saved.";
const LIMIT: &str = "Choose a smaller export. One ZIP can contain up to 10,000 procedures, 100,000 files and 64 GiB.";
const MAX_FILES: usize = 100_000;
const MAX_PROCEDURES: usize = 10_000;
const IDLE_LIMIT: Duration = Duration::from_secs(15 * 60);
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Item {
    procedure_id: String,
    revision: String,
    languages: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Command {
    Begin {
        items: Vec<Item>,
    },
    Content {
        id: Uuid,
        revision: String,
        content: Value,
        held: bool,
    },
    Media {
        id: Uuid,
        procedure_id: String,
        revision: String,
        sha256: String,
        mime: String,
        data: String,
    },
    Manual {
        id: Uuid,
        procedure_id: String,
        revision: String,
        sha256: String,
        mime: String,
        data: String,
    },
    Word {
        id: Uuid,
        procedure_id: String,
        revision: String,
        language: String,
        data: String,
    },
    Choose {
        id: Uuid,
    },
    Finish {
        id: Uuid,
    },
    Cancel {
        id: Uuid,
    },
}

fn language_code(value: &str) -> bool {
    let (code, region) = value
        .split_once('-')
        .map_or((value, None), |(code, region)| (code, Some(region)));
    (2..=3).contains(&code.len())
        && code.bytes().all(|c| c.is_ascii_lowercase())
        && region.map_or(true, |r| {
            r.len() == 2 && r.bytes().all(|c| c.is_ascii_uppercase())
        })
}

impl Item {
    fn valid(&self) -> bool {
        let id = &self.procedure_id;
        let langs = &self.languages;
        id.len() <= 31
            && id.starts_with(|c: char| c.is_ascii_alphanumeric())
            && id.bytes().all(|c| {
                c.is_ascii_uppercase() || c.is_ascii_digit() || matches!(c, b'.' | b'_' | b'-')
            })
            && files::ordinary_name(id)
            && self
                .revision
                .parse::<i64>()
                .is_ok_and(|n| n > 0 && n.to_string() == self.revision)
            && (1..=9).contains(&langs.len())
            && langs.iter().all(|lang| language_code(lang))
            && langs.iter().collect::<BTreeSet<_>>().len() == langs.len()
    }

    fn folder(&self) -> String {
        format!("procedures/{}/rev-{}", self.procedure_id, self.revision)
    }
}

// The index also serves as a checklist. Only successful writes assign file names.
#[derive(Serialize)]
struct Procedure {
    #[serde(flatten)]
    item: Item,
    #[serde(flatten)]
    details: Option<Details>,
    word: BTreeMap<String, String>,
}

#[derive(Serialize)]
struct Details {
    title: String,
    station: String,
    held: bool,
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    manual: Option<Manual>,
    media: BTreeMap<String, Attachment>,
}

impl Procedure {
    fn selected<'a>(
        procedures: &'a mut BTreeMap<String, Procedure>,
        id: &str,
        revision: &str,
    ) -> Result<&'a mut Self> {
        procedures
            .get_mut(id)
            .filter(|p| p.item.revision == revision)
            .ok_or(INVALID)
    }

    fn complete(&self) -> bool {
        self.word.len() == self.item.languages.len()
            && self.details.as_ref().is_some_and(|d| {
                d.media.values().all(Attachment::written)
                    && d.manual.as_ref().is_none_or(Manual::written)
            })
    }
}

#[derive(Serialize)]
struct Index<'a> {
    version: u8,
    notice: &'static str,
    procedures: Vec<&'a Procedure>,
}

struct Session {
    id: Uuid,
    context: ServiceContext,
    root: PathBuf,
    expires: Instant,
    procedures: BTreeMap<String, Procedure>,
    file_count: usize,
    archive: Archive,
    destination: Option<PathBuf>,
}

impl Session {
    fn begin(context: &ServiceContext, root: &Path, items: Vec<Item>) -> Result<Self> {
        if items.is_empty() {
            return Err("Select at least one approved procedure.");
        }
        if items.len() > MAX_PROCEDURES {
            return Err(LIMIT);
        }
        let mut file_count = 1; // index.json
        let mut procedures = BTreeMap::new();
        for item in items {
            if !item.valid() || procedures.contains_key(&item.procedure_id) {
                return Err(INVALID);
            }
            file_count += 1 + item.languages.len();
            procedures.insert(
                item.procedure_id.clone(),
                Procedure {
                    item,
                    details: None,
                    word: BTreeMap::new(),
                },
            );
        }
        if file_count > MAX_FILES {
            return Err(LIMIT);
        }
        Ok(Self {
            id: Uuid::new_v4(),
            context: context.clone(),
            root: root.to_owned(),
            expires: Instant::now() + IDLE_LIMIT,
            procedures,
            file_count,
            archive: Archive::new(root)?,
            destination: None,
        })
    }

    fn append(&mut self, command: Command) -> Result<()> {
        match command {
            Command::Content {
                revision,
                content,
                held,
                ..
            } => {
                let source = Source::deserialize(&content).map_err(|_| INVALID)?;
                let procedure =
                    Procedure::selected(&mut self.procedures, source.procedure_id, &revision)?;
                if procedure.details.is_some() {
                    return Err(INVALID);
                }
                let details = source.inspect(&procedure.item, held)?;
                self.file_count += details.media.len() + usize::from(details.manual.is_some());
                if self.file_count > MAX_FILES {
                    return Err(LIMIT);
                }
                self.archive.source(&details.source, &content)?;
                procedure.details = Some(details);
            }
            Command::Media {
                procedure_id,
                revision,
                sha256,
                mime,
                data,
                ..
            } => {
                let procedure =
                    Procedure::selected(&mut self.procedures, &procedure_id, &revision)?;
                let attachment = procedure
                    .details
                    .as_mut()
                    .and_then(|d| d.media.get_mut(&sha256))
                    .ok_or(INVALID)?;
                attachment.write(&mut self.archive, &procedure.item, &sha256, &mime, &data)?;
            }
            Command::Manual {
                procedure_id,
                revision,
                sha256,
                mime,
                data,
                ..
            } => {
                let procedure =
                    Procedure::selected(&mut self.procedures, &procedure_id, &revision)?;
                let manual = procedure
                    .details
                    .as_mut()
                    .and_then(|d| d.manual.as_mut())
                    .ok_or(INVALID)?;
                manual.write(&mut self.archive, &procedure.item, &sha256, &mime, data)?;
            }
            Command::Word {
                procedure_id,
                revision,
                language,
                data,
                ..
            } => {
                let procedure =
                    Procedure::selected(&mut self.procedures, &procedure_id, &revision)?;
                if procedure.details.is_none()
                    || !procedure.item.languages.contains(&language)
                    || procedure.word.contains_key(&language)
                {
                    return Err(INVALID);
                }
                let bytes = content::word(procedure_id, revision, data)?;
                let name = format!("{}/instructions-{}.docx", procedure.item.folder(), language);
                self.archive.bytes(&name, &bytes)?;
                procedure.word.insert(language, name);
            }
            _ => return Err(INVALID),
        }
        Ok(())
    }

    fn save(self, destination: &Path) -> Result<()> {
        if !self.procedures.values().all(Procedure::complete) {
            return Err(INCOMPLETE);
        }
        let index = Index {
            version: 1,
            notice: "Reference copies only. Check the current approved revision and hold status in Companion before use. Do not use a procedure on hold.",
            procedures: self.procedures.values().collect(),
        };
        self.archive.finish(&index, destination)
    }
}

static ACTIVE: Mutex<Option<Session>> = Mutex::new(None);

pub(crate) fn run(
    context: &ServiceContext,
    root: &Path,
    command: Command,
    destination: Option<&Path>,
) -> Result<Value> {
    let mut active = ACTIVE.lock().map_err(|_| MISSING)?;
    if active.as_ref().is_some_and(|s| s.expires <= Instant::now()) {
        *active = None;
    }
    let id = match command {
        Command::Begin { items } => {
            if destination.is_some() {
                return Err(INVALID);
            }
            if active.is_some() {
                return Err("Finish or cancel the current procedure export first.");
            }
            let session = Session::begin(context, root, items)?;
            let id = session.id;
            *active = Some(session);
            return Ok(json!({ "id": id }));
        }
        Command::Content { id, .. }
        | Command::Word { id, .. }
        | Command::Media { id, .. }
        | Command::Manual { id, .. }
        | Command::Choose { id }
        | Command::Finish { id }
        | Command::Cancel { id } => id,
    };
    if !active
        .as_ref()
        .is_some_and(|s| s.id == id && &s.context == context && s.root == root)
    {
        return Err(MISSING);
    }
    // An error on the owner's batch is terminal. No retry can publish a partial ZIP.
    let mut session = active.take().ok_or(MISSING)?;
    match (command, destination) {
        (Command::Choose { .. }, Some(path)) if session.destination.is_none() => {
            // Keep the choice native and unpublished until the service has
            // rechecked approvals after the user closes the save dialog.
            if !session.procedures.values().all(Procedure::complete) {
                return Err(INCOMPLETE);
            }
            session.destination = Some(path.to_owned());
            session.expires = Instant::now() + IDLE_LIMIT;
            *active = Some(session);
            Ok(json!({ "chosen": true }))
        }
        (Command::Choose { .. }, None) => Ok(json!({ "chosen": false })),
        (Command::Finish { .. }, None) => {
            let path = session.destination.take().ok_or(INVALID)?;
            session.save(&path)?;
            Ok(json!({ "saved": true }))
        }
        (Command::Cancel { .. }, None) => Ok(json!({ "saved": false })),
        (entry, None) if session.destination.is_none() => {
            session.append(entry)?;
            session.expires = Instant::now() + IDLE_LIMIT;
            *active = Some(session);
            Ok(json!({ "ok": true }))
        }
        _ => Err(INVALID),
    }
}

#[cfg(test)]
mod tests;
