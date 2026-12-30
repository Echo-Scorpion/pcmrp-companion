//! Save a quoted procedure audit only after the user chooses a CSV file.
//! The renderer cannot specify a path, file extension or alternate document.
use super::{blocking, save_table, RemoteState};
use crate::library::Grant;
use pcmrp_pilot_client::ServiceContext;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri_plugin_dialog::DialogExt;

const INVALID: &str = "Invalid procedure audit";
const CAP: usize = 65 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Audit {
    expected_context: ServiceContext,
    csv: String,
}

// Companion quotes every field, doubles quotes, uses a BOM and CRLF, and
// protects spreadsheet operators. Check row boundaries outside quoted cells.
fn valid_csv(text: &str) -> bool {
    let Some(mut rest) = text.strip_prefix('\u{feff}') else {
        return false;
    };
    if text.len() > CAP
        || !rest.starts_with("\"Source\",\"Instruction ID\",\"Revision\",")
        || text.contains('\0')
    {
        return false;
    }
    let mut width = 0;
    let mut count = 0;
    while !rest.is_empty() {
        let mut fields = 0;
        loop {
            let Some(after) = rest.strip_prefix('"') else {
                return false;
            };
            let start=after.trim_start_matches(|c:char|c.is_whitespace()||c.is_control()||
              matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}'));
            if start.starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠']) {
                return false;
            }
            if count > 0
                && fields == 0
                && !after.starts_with("Activity\",")
                && !after.starts_with("Scheduled checks\",")
            {
                return false;
            }
            rest = after;
            loop {
                let Some((_, tail)) = rest.split_once('"') else {
                    return false;
                };
                if let Some(next) = tail.strip_prefix('"') {
                    rest = next;
                } else {
                    rest = tail;
                    break;
                }
            }
            fields += 1;
            if fields > 96 {
                return false;
            }
            if let Some(next) = rest.strip_prefix(',') {
                rest = next;
                continue;
            }
            let Some(next) = rest.strip_prefix("\r\n") else {
                return false;
            };
            rest = next;
            break;
        }
        if count == 0 {
            width = fields;
        }
        if fields != width {
            return false;
        }
        count += 1;
    }
    (2..=100_001).contains(&count)
}

pub(super) fn parse(params: Value) -> Result<Audit, &'static str> {
    let audit: Audit = serde_json::from_value(params).map_err(|_| INVALID)?;
    if !valid_csv(&audit.csv) {
        return Err(INVALID);
    }
    Ok(audit)
}

pub(super) async fn save(
    remote: &RemoteState,
    params: Value,
    app: &tauri::AppHandle,
    window: &tauri::Window,
) -> Result<Value, String> {
    let Audit {
        expected_context,
        csv,
    } = parse(params)?;
    remote
        .check_local_grant(&expected_context, Grant::Author)
        .await?;
    let dialog = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Export procedure activity")
        .add_filter("CSV", &["csv"])
        .set_file_name("Procedure activity.csv");
    let selection = blocking(&remote.files, move || {
        let file = dialog
            .blocking_save_file()
            .map(|file| file.into_path().map_err(|_| INVALID))
            .transpose()?;
        Ok(json!(file))
    })
    .await?;
    if selection.is_null() {
        return Ok(json!({"saved":false}));
    }
    let path: PathBuf = serde_json::from_value(selection).map_err(|_| INVALID)?;
    remote
        .check_local_grant(&expected_context, Grant::Author)
        .await?;
    blocking(&remote.files, move || {
        save_table(&path, csv.as_bytes(), "csv")?;
        Ok(json!({"saved":true}))
    })
    .await
}
