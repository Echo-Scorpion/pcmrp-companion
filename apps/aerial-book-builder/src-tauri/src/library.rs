//! Links to the employee's own synced SharePoint folders. Companion performs
//! no Graph calls or writes to originals. Only a Windows picker can add a root.
mod office;

use base64::{engine::general_purpose::STANDARD, Engine};
use pcmrp_pilot_client::{LinkedFolders, LinkedItem, ServiceContext};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(crate) const DENIED: &str = "library-denied";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub expected_context: ServiceContext,
    pub command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Command {
    List,
    Link,
    Unlink {
        id: Uuid,
    },
    Browse {
        id: Uuid,
        folders: Vec<String>,
    },
    Search {
        id: Uuid,
        folders: Vec<String>,
    },
    Preview {
        id: Uuid,
        folders: Vec<String>,
        item: LinkedItem,
    },
    Open {
        id: Uuid,
        folders: Vec<String>,
        item: LinkedItem,
    },
}

pub(crate) fn access_request() -> Value {
    json!({"method":"POST","path":"/users/access","contract":"companion-v1",
        "commandId":"","cursor":"","contentType":"application/json",
        "body":r#"{"include_systems":true,"include_purchasing":true}"#})
}

/// A user changing employees or losing Documents must not inherit the last
/// operator's listed files, even while the React access poll is outstanding.
#[derive(Clone, Copy)]
pub(crate) enum Grant {
    Documents,
    Author,
    Quiz,
    Kanban,
    Skills,
}

pub(crate) fn permits(reply: &Value, expected: &ServiceContext, grant: Grant) -> bool {
    if reply["status"] != 200 {
        return false;
    }
    let Some(body) = reply["bodyBase64"]
        .as_str()
        .filter(|s| s.len() <= 128 * 1024)
    else {
        return false;
    };
    let Ok(plain) = STANDARD.decode(body) else {
        return false;
    };
    let Ok(access) = serde_json::from_slice::<Value>(&plain) else {
        return false;
    };
    let includes = |field: &str, system: &str| {
        access["systems"][field]
            .as_array()
            .is_some_and(|a| a.iter().any(|key| key == system))
    };
    access["contract"] == "companion-v1"
        && access["context"] == json!(expected)
        && match grant {
            Grant::Documents => includes("enabled", "documents"),
            Grant::Kanban => includes("enabled", "kanban") && includes("supervised", "kanban"),
            Grant::Skills => includes("enabled", "skills") && includes("supervised", "skills"),
            Grant::Quiz => {
                includes("enabled", "procedures")
                    && includes("enabled", "skills")
                    && includes("supervised", "skills")
            }
            Grant::Author => {
                includes("enabled", "procedures") && includes("supervised", "procedures")
            }
        }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WordSource {
    pub expected_context: ServiceContext,
    pub data: String,
}

/// Reuse the bounded preview decoder, but never import a cropped instruction.
pub(crate) fn procedure_text(data: &str) -> Result<Value, &'static str> {
    const TOO_LONG: &str = "procedure-length";
    const INVALID: &str = "procedure-word";
    const LIMIT: usize = 16 * 1024 * 1024;
    if data.len() > LIMIT.div_ceil(3) * 4 {
        return Err(TOO_LONG);
    }
    let bytes = STANDARD.decode(data).map_err(|_| INVALID)?;
    if bytes.len() > LIMIT {
        return Err(TOO_LONG);
    }
    let file = office::preview("docx", &bytes).map_err(|_| INVALID)?;
    if file["truncated"] != false {
        return Err(TOO_LONG);
    }
    let rows = file["sections"][0]["rows"].as_array().ok_or(INVALID)?;
    let mut paragraphs = Vec::with_capacity(rows.len());
    for row in rows {
        let cells = row
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .map(|c| c.as_str().ok_or(INVALID))
            .collect::<Result<Vec<_>, _>>()?;
        paragraphs.push(cells.join("\t"));
    }
    Ok(json!({"paragraphs":paragraphs}))
}

impl Request {
    pub fn run(
        self,
        root: &Path,
        practice: bool,
        chosen: Option<PathBuf>,
    ) -> Result<Value, &'static str> {
        let store = LinkedFolders::new(root, self.expected_context)?;
        match self.command {
            Command::List => Ok(json!({"links":store.links()?,"practice":practice})),
            Command::Link => {
                Ok(json!({"linked":chosen.as_deref().map(|path|store.link(path)).transpose()?}))
            }
            Command::Unlink { id } => {
                store.unlink(id)?;
                Ok(json!({"removed":true}))
            }
            Command::Browse { id, folders } => Ok(json!(store.browse(id, &folders)?)),
            Command::Search { id, folders } => Ok(json!(store.search(id, &folders)?)),
            Command::Preview { id, folders, item } => {
                let extension = item.extension()?;
                let bytes = store.read(id, &folders, &item)?;
                render(&extension, &bytes)
            }
            Command::Open { id, folders, item } => {
                store.open(id, &folders, &item)?;
                Ok(json!({"launched":true}))
            }
        }
    }
}

fn render(ext: &str, bytes: &[u8]) -> Result<Value, &'static str> {
    const INVALID: &str = "library-preview";
    match ext {
        "docx" | "xlsx" | "pptx" => office::preview(ext, bytes).map_err(|_| INVALID),
        "txt" | "csv" => {
            let text = std::str::from_utf8(bytes)
                .map_err(|_| INVALID)?
                .trim_start_matches('\u{feff}');
            if text.contains('\0') {
                return Err(INVALID);
            }
            let limit = text
                .char_indices()
                .nth(100_000)
                .map(|(n, _)| n)
                .unwrap_or(text.len());
            Ok(json!({"kind":"text","text":&text[..limit],"truncated":limit<text.len()}))
        }
        "pdf" if bytes.starts_with(b"%PDF-") => {
            Ok(json!({"kind":"pdf","data":STANDARD.encode(bytes)}))
        }
        "png" | "jpeg" | "jpg" => {
            let format = if ext == "png" {
                image::ImageFormat::Png
            } else {
                image::ImageFormat::Jpeg
            };
            let reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
            let (width, height) = reader.into_dimensions().map_err(|_| INVALID)?;
            if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 24_000_000 {
                return Err(INVALID);
            }
            let kind = if ext == "png" { "png" } else { "jpeg" };
            Ok(json!({"kind":kind,"data":STANDARD.encode(bytes)}))
        }
        _ => Err(INVALID),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use serde_json::json;

    #[test]
    fn subfolder_search_accepts_only_a_link_and_relative_components() {
        let mut request = json!({
            "expected_context":{"instance_id":"48bcde33-59d9-4829-8d7a-34d95d3801c6","actor_sid":"S-1-5-21-1-2-3-8"},
            "command":{"action":"search", "id":"a85117cc-c061-4772-a34e-fb09160ccfb1","folders":["Fabrication","Weld"]}
        });
        let parsed: Request = serde_json::from_value(request.clone()).unwrap();
        assert!(
            matches!(parsed.command, Command::Search { folders, .. } if folders == ["Fabrication","Weld"])
        );
        request["command"]["path"] = json!("outside");
        assert!(serde_json::from_value::<Request>(request).is_err());
    }

    #[test]
    fn imported_word_text_requires_supervision_of_procedures_only() {
        let context: ServiceContext = serde_json::from_value(json!({"instance_id":"48bcde33-59d9-4829-8d7a-34d95d3801c6","actor_sid":"S-1-5-21-1-2-3-8"})).unwrap();
        let reply = |enabled: &[&str], supervised: &[&str]| {
            let access = json!({"contract":"companion-v1","context":context,"systems":{"enabled":enabled,"supervised":supervised}});
            json!({"status":200, "bodyBase64":STANDARD.encode(access.to_string())})
        };
        assert!(permits(
            &reply(&["procedures"], &["procedures"]),
            &context,
            Grant::Author
        ));
        assert!(!permits(
            &reply(&["procedures"], &[]),
            &context,
            Grant::Author
        ));
        assert!(!permits(
            &reply(&["documents"], &["procedures"]),
            &context,
            Grant::Author
        ));
        assert!(!permits(
            &reply(&["procedures"], &["procedures"]),
            &context,
            Grant::Documents
        ));
        for (enabled, supervised, expected) in [
            (vec!["skills", "procedures"], vec!["skills"], true),
            (vec!["skills"], vec!["skills"], false),
            (vec!["procedures"], vec!["skills"], false),
            (vec!["skills", "procedures"], vec!["procedures"], false),
        ] {
            assert_eq!(
                permits(&reply(&enabled, &supervised), &context, Grant::Quiz),
                expected
            );
        }
        let client: pcmrp_pilot_client::Request = serde_json::from_value(access_request()).unwrap();
        for (enabled, supervised, expected) in [
            (vec!["kanban"], vec!["kanban"], true),
            (vec![], vec!["kanban"], false),
            (vec!["kanban"], vec![], false),
            (vec!["kanban"], vec!["procedures"], false),
        ] {
            assert_eq!(
                permits(&reply(&enabled, &supervised), &context, Grant::Kanban),
                expected
            );
        }
        for (enabled, supervised, expected) in [
            (vec!["skills"], vec!["skills"], true),
            (vec!["skills"], vec![], false),
            (vec![], vec!["skills"], false),
            (vec!["skills"], vec!["procedures"], false),
        ] {
            assert_eq!(
                permits(&reply(&enabled, &supervised), &context, Grant::Skills),
                expected
            );
        }
        assert_eq!(client.path, "/users/access");
        assert_eq!(client.command_id, "");
        assert!(serde_json::from_str::<Value>(&client.body).unwrap()["include_systems"] == true);
    }

    #[test]
    fn requires_a_fresh_matching_documents_grant_even_for_preview() {
        let authorized =
            |reply: &Value, expected: &ServiceContext| permits(reply, expected, Grant::Documents);
        let context = serde_json::json!({"instance_id":"48bcde33-59d9-4829-8d7a-34d95d3801c6","actor_sid":"S-1-5-21-1-2-3-8"});
        let valid = json!({"context":context, "contract":"companion-v1", "systems":{"enabled":["documents"]}});
        let response = |v: serde_json::Value| json!({"status":200,"bodyBase64":base64::engine::general_purpose::STANDARD.encode(v.to_string())});
        let user: pcmrp_pilot_client::ServiceContext = serde_json::from_value(context).unwrap();
        assert!(authorized(&response(valid.clone()), &user));
        for mutate in [
            "/context/actor_sid",
            "/context/instance_id",
            "/contract",
            "/systems/enabled/0",
        ] {
            let mut altered = valid.clone();
            *altered.pointer_mut(mutate).unwrap() = json!("forms");
            assert!(!authorized(&response(altered), &user));
        }
        assert!(!authorized(
            &json!({"status":403, "bodyBase64":response(valid)["bodyBase64"]}),
            &user
        ));
        assert!(!authorized(&json!({"status":200, "bodyBase64":"?"}), &user));
    }
}
