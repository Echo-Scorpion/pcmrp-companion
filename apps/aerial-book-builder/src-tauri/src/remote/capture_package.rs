//! Export one fixed recorder from this desktop build. No caller supplies files,
//! script, URL, path, permissions or a destination. No extension is installed.
use super::{blocking, RemoteState};
use crate::library::Grant;
use pcmrp_pilot_client::ServiceContext;
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{Cursor, Write};
use std::path::PathBuf;
use tauri_plugin_dialog::DialogExt;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const INVALID: &str = "Browser recorder unavailable";
const WRITE: &str = "Could not prepare Companion Capture";

#[derive(Copy, Clone, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
enum Edition {
    Standard,
    Guided,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    expected_context: ServiceContext,
    edition: Edition,
}

impl Edition {
    fn name(self) -> &'static str {
        match self {
            Self::Standard => "Companion Capture.zip",
            Self::Guided => "Companion Capture Guided.zip",
        }
    }
}

// The standard package has no extra capabilities. The guided variant uses
// exactly the same metadata and source as the standalone builder.
fn package(edition: Edition) -> Result<Vec<u8>, &'static str> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut file = |path: &str, data: &[u8]| -> Result<(), &'static str> {
        zip.start_file(path, options).map_err(|_| WRITE)?;
        zip.write_all(data).map_err(|_| WRITE)
    };
    macro_rules! resource {
        ($name:literal) => {
            include_bytes!(concat!("../../../../companion-capture/", $name))
        };
    }
    for (name, data) in [
        ("record.html", resource!("record.html").as_slice()),
        ("record.css", resource!("record.css")),
        ("record.mjs", resource!("record.mjs")),
        ("limits.mjs", resource!("limits.mjs")),
        ("session.mjs", resource!("session.mjs")),
        ("format.mjs", resource!("format.mjs")),
    ] {
        file(name, data)?;
    }
    let manifest = resource!("manifest.json");
    match edition {
        Edition::Standard => {
            file("launch.js", resource!("launch.js"))?;
            file("mode.mjs", resource!("mode.mjs"))?;
            file("manifest.json", manifest)?;
        }
        Edition::Guided => {
            file("launch.js", resource!("guided/launch.js"))?;
            file(
                "mode.mjs",
                b"export { createGuide } from './guided/mode.mjs';\n",
            )?;
            file("guided/mode.mjs", resource!("guided/mode.mjs"))?;
            file("guided/observe.mjs", resource!("guided/observe.mjs"))?;
            file("guided/actions.mjs", resource!("guided/actions.mjs"))?;
            let mut config: serde_json::Map<String, Value> =
                serde_json::from_slice(manifest).map_err(|_| WRITE)?;
            let overrides: serde_json::Map<String, Value> =
                serde_json::from_slice(resource!("guided/variant.json")).map_err(|_| WRITE)?;
            config.extend(overrides);
            file(
                "manifest.json",
                &serde_json::to_vec_pretty(&config).map_err(|_| WRITE)?,
            )?;
        }
    }
    Ok(zip.finish().map_err(|_| WRITE)?.into_inner())
}

pub(super) async fn save(
    remote: &RemoteState,
    params: Value,
    app: &tauri::AppHandle,
    window: &tauri::Window,
) -> Result<Value, String> {
    let Request {
        expected_context,
        edition,
    } = serde_json::from_value(params).map_err(|_| INVALID)?;
    remote
        .check_local_grant(&expected_context, Grant::Author)
        .await?;
    let dialog = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Save the browser recorder for review")
        .add_filter("ZIP", &["zip"])
        .set_file_name(edition.name());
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
        crate::procedure_archive::publish_package(&package(edition)?, &path)?;
        Ok(json!({"saved":true}))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Read;
    use zip::ZipArchive;

    #[test]
    fn only_a_known_edition_with_context_is_accepted() {
        let base = json!({
            "expected_context": {"instance_id":"11111111-1111-4111-8111-111111111111","actor_sid":"S-1-5-21-1-2-3-1001"},
            "edition":"standard"
        });
        assert!(serde_json::from_value::<Request>(base.clone()).is_ok());
        for field in [
            "path",
            "bytes",
            "script",
            "expected_context",
            "filename",
            "edition",
        ] {
            let mut invalid = base.clone();
            invalid[field] = json!("unknown");
            assert!(serde_json::from_value::<Request>(invalid).is_err());
        }
    }

    #[test]
    fn packages_have_distinct_permissions_no_ambient_host_access_and_no_build_inputs() {
        for (edition, guided) in [(Edition::Standard, false), (Edition::Guided, true)] {
            let mut zip = ZipArchive::new(Cursor::new(package(edition).unwrap())).unwrap();
            assert_eq!(zip.len(), if guided { 12 } else { 9 });
            assert!(zip
                .file_names()
                .map(Result::unwrap)
                .all(|name| !name.contains("..")
                    && !name.contains("build")
                    && !name.contains(':')
                    && !name.starts_with('/')));
            let mut read = |name: &str| {
                let mut value = String::new();
                zip.by_name(name)
                    .unwrap()
                    .read_to_string(&mut value)
                    .unwrap();
                value
            };
            for name in [
                "record.html",
                "record.css",
                "record.mjs",
                "session.mjs",
                "format.mjs",
                "limits.mjs",
            ] {
                assert!(!read(name).is_empty());
            }
            let settings: Value = serde_json::from_str(&read("manifest.json")).unwrap();
            assert_eq!(settings["manifest_version"], 3);
            for name in [
                "content_scripts",
                "host_permissions",
                "externally_connectable",
                "optional_permissions",
                "optional_host_permissions",
            ] {
                assert!(settings.get(name).is_none());
            }
            assert!(settings["content_security_policy"]["extension_pages"]
                .as_str()
                .unwrap()
                .contains("connect-src 'none'"));
            assert_eq!(read("mode.mjs").contains("./guided/mode.mjs"), guided);
            if guided {
                assert_eq!(
                    settings["permissions"],
                    json!(["activeTab", "scripting", "tabCapture"])
                );
                for name in [
                    "guided/actions.mjs",
                    "guided/observe.mjs",
                    "guided/mode.mjs",
                ] {
                    assert!(!read(name).is_empty());
                }
            } else {
                assert!(settings.get("permissions").is_none());
                assert!(!read("launch.js").contains("tabCapture"));
            }
        }
    }

    #[test]
    fn export_never_replaces_an_existing_zip_or_writes_another_format() {
        let root = std::env::temp_dir().join(format!("recorder-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let target = root.join(Edition::Standard.name());
        let bytes = package(Edition::Standard).unwrap();
        assert!(
            crate::procedure_archive::publish_package(&bytes, &root.join("other.exe")).is_err()
        );
        crate::procedure_archive::publish_package(&bytes, &target).unwrap();
        assert!(crate::procedure_archive::publish_package(b"replacement", &target).is_err());
        assert_eq!(fs::read(&target).unwrap(), bytes);
        fs::remove_file(target).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    #[ignore = "creates both disposable ZIPs for the isolated Chromium exercise"]
    fn prepare_companion_capture_for_browser_check() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../tmp")
            .canonicalize()
            .unwrap();
        let name = format!("capture-proof-{}", uuid::Uuid::new_v4());
        let folder = root.join(&name);
        fs::create_dir(&folder).unwrap();
        for ed in [Edition::Standard, Edition::Guided] {
            crate::procedure_archive::publish_package(
                &package(ed).unwrap(),
                &folder.join(ed.name()),
            )
            .unwrap();
        }
        println!("Recorder samples {name}");
    }
}
