//! Native-selected remote modes share bounded IPC and stream ownership.
//! Enrollment is never selected by a webview request; unavailable remote modes
//! cannot fall back to local domain work or adopt each other's enrollment.
#[cfg(windows)]
#[path = "agent_handoff.rs"]
mod agent_handoff;
#[cfg(windows)]
mod capture_package;
#[cfg(windows)]
mod kanban_mail;
#[cfg(windows)]
mod procedure_csv;
#[cfg(windows)]
#[path = "procedure_pdf.rs"]
mod procedure_pdf;
#[cfg(windows)]
mod procedure_translation;
#[cfg(windows)]
mod training_draft;
#[cfg(windows)]
use crate::sop_word;
#[cfg(windows)]
use pcmrp_pilot_client::HttpLane;
#[cfg(windows)]
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::OsString;
use std::path::Path;
#[cfg(windows)]
use std::{io::Read, sync::Arc};
#[cfg(windows)]
use tauri::Manager;
#[cfg(windows)]
use tauri_plugin_dialog::DialogExt;

#[cfg(windows)]
fn save_engineering_csv(path: &Path, bytes: &[u8]) -> Result<(), &'static str> {
    save_table(path, bytes, "csv")
}

#[cfg(windows)]
fn save_table(path: &Path, bytes: &[u8], extension: &str) -> Result<(), &'static str> {
    use std::io::Write;
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err("Choose a file with the selected export extension");
    }
    let staging = path.with_file_name(format!(".companion-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staging)
        .map_err(|_| "Could not create the export")?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if written
        .and_then(|()| std::fs::rename(&staging, path))
        .is_err()
    {
        let _ = std::fs::remove_file(&staging);
        return Err("Could not finish the export");
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Mode {
    Production,
    Practice,
    Pilot,
    Service,
}

impl Mode {
    pub(crate) fn requested(
        arguments: impl IntoIterator<Item = OsString>,
    ) -> Result<Self, &'static str> {
        let mut selected = None;
        for value in arguments {
            let next = match value.to_str() {
                Some("--utem-practice") => Self::Practice,
                Some("--pcmrp-pilot") => Self::Pilot,
                Some("--pcmrp-service") => Self::Service,
                _ => continue,
            };
            if selected.is_some_and(|mode| mode != next) {
                return Err("Conflicting application modes");
            }
            selected = Some(next);
        }
        if cfg!(feature = "detached-preview") {
            if matches!(selected, Some(Self::Service | Self::Pilot)) {
                return Err("The detached preview opens only its local practice company");
            }
            return Ok(Self::Practice);
        }
        if cfg!(feature = "companion-service-release") {
            if selected == Some(Self::Pilot) {
                return Err("This Companion build requires service mode");
            }
            return Ok(selected.unwrap_or(Self::Service));
        }
        Ok(selected.unwrap_or(Self::Production))
    }

    fn name(self) -> &'static str {
        match self {
            Self::Production => "production",
            Self::Practice => "practice",
            Self::Pilot => "pilot",
            Self::Service => "service",
        }
    }

    fn operation(self, method: &str) -> Result<&str, &'static str> {
        let (namespace, operation) = method.split_once('.').ok_or("Unknown remote operation")?;
        if self == Self::Production || namespace != self.name() {
            return Err("Operation does not match the application mode");
        }
        Ok(operation)
    }
}

pub(crate) struct RemoteState {
    mode: Mode,
    #[cfg(windows)]
    practice: crate::practice::Practice,
    #[cfg(windows)]
    client: Option<Arc<pcmrp_pilot_client::Client>>,
    #[cfg(windows)]
    short: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    employee_account: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    agent: agent_handoff::AgentHandoff,
    #[cfg(windows)]
    content: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    policy_read: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    classification: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    reads: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    artifacts: Option<Arc<pcmrp_pilot_client::ArtifactStore>>,
    #[cfg(windows)]
    drawings: Option<Arc<pcmrp_pilot_client::DrawingStore>>,
    #[cfg(windows)]
    reports: Option<Arc<pcmrp_pilot_client::ReportStore>>,
    #[cfg(windows)]
    work_orders: Option<Arc<pcmrp_pilot_client::ReportStore>>,
    #[cfg(windows)]
    books: Option<Arc<pcmrp_pilot_client::ReportStore>>,
    #[cfg(windows)]
    printing: Option<Arc<pcmrp_pilot_client::PrintStore>>,
    #[cfg(windows)]
    work_order_printing: Option<Arc<pcmrp_pilot_client::PrintGroupStore>>,
    #[cfg(windows)]
    book_printing: Option<Arc<pcmrp_pilot_client::PrintGroupStore>>,
    #[cfg(windows)]
    print_work: Arc<tokio::sync::Semaphore>,
    #[cfg(windows)]
    files: Arc<tokio::sync::Semaphore>,
}

impl RemoteState {
    pub(crate) fn load(mode: Mode, app_data: Option<&Path>) -> Self {
        #[cfg(windows)]
        let client = if matches!(mode, Mode::Service | Mode::Pilot) {
            app_data.and_then(|root| {
                let mut bytes = Vec::new();
                std::fs::File::open(root.join(mode.name()).join("enrollment.json"))
                    .ok()?
                    .take(4097)
                    .read_to_end(&mut bytes)
                    .ok()?;
                match mode {
                    Mode::Pilot => pcmrp_pilot_client::Client::new(&bytes),
                    Mode::Service => pcmrp_pilot_client::Client::new_service(&bytes),
                    Mode::Production | Mode::Practice => return None,
                }
                .ok()
                .map(Arc::new)
            })
        } else {
            None
        };
        #[cfg(windows)]
        let artifacts = client.as_ref().and_then(|client| {
            if mode != Mode::Pilot {
                return None;
            }
            pcmrp_pilot_client::ArtifactStore::new(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let drawings = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::DrawingStore::new(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let reports = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::ReportStore::new(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let printing = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::PrintStore::new(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let work_orders = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::ReportStore::new_individual(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let books = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::ReportStore::new_book(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let work_order_printing = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::PrintGroupStore::new(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(windows)]
        let book_printing = client.as_ref().and_then(|client| {
            if mode != Mode::Service {
                return None;
            }
            pcmrp_pilot_client::PrintGroupStore::new_book(app_data?, client.instance_id())
                .ok()
                .map(Arc::new)
        });
        #[cfg(not(windows))]
        let _ = app_data;
        Self {
            mode,
            #[cfg(windows)]
            practice: Default::default(),
            #[cfg(windows)]
            client,
            #[cfg(windows)]
            short: Arc::new(tokio::sync::Semaphore::new(HttpLane::Ordinary.limit())),
            #[cfg(windows)]
            employee_account: Arc::new(tokio::sync::Semaphore::new(1)),
            #[cfg(windows)]
            agent: Default::default(),
            #[cfg(windows)]
            content: Arc::new(tokio::sync::Semaphore::new(
                HttpLane::OriginalContent.limit(),
            )),
            #[cfg(windows)]
            policy_read: Arc::new(tokio::sync::Semaphore::new(HttpLane::PolicyRead.limit())),
            #[cfg(windows)]
            classification: Arc::new(tokio::sync::Semaphore::new(
                HttpLane::Classification.limit(),
            )),
            #[cfg(windows)]
            reads: Arc::new(tokio::sync::Semaphore::new(2)),
            #[cfg(windows)]
            artifacts,
            #[cfg(windows)]
            drawings,
            #[cfg(windows)]
            reports,
            #[cfg(windows)]
            work_orders,
            #[cfg(windows)]
            books,
            #[cfg(windows)]
            printing,
            #[cfg(windows)]
            work_order_printing,
            #[cfg(windows)]
            book_printing,
            #[cfg(windows)]
            print_work: Arc::new(tokio::sync::Semaphore::new(1)),
            #[cfg(windows)]
            files: Arc::new(tokio::sync::Semaphore::new(1)),
        }
    }

    #[cfg(windows)]
    async fn engineering_file(
        &self,
        operation: &str,
        params: Value,
        app: &tauri::AppHandle,
    ) -> Result<Value, String> {
        match operation {
            "engineering.export-pdf" | "engineering.print" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct PdfExport {
                    part: String,
                    form: String,
                }
                let request: PdfExport =
                    serde_json::from_value(params).map_err(|_| "Invalid BOM report")?;
                let name = crate::engineering_pdf::suggested_name(&request.part, &request.form)?;
                let window = app
                    .get_webview_window("main")
                    .ok_or("The BOM editor closed")?;
                if operation == "engineering.print" {
                    return blocking(&self.files, move || {
                        crate::engineering_pdf::show_print_preview(&window)?;
                        Ok(json!({"opened": true}))
                    })
                    .await;
                }
                let dialog = app
                    .dialog()
                    .file()
                    .set_parent(&window)
                    .set_title("Save Engineering BOM report")
                    .add_filter("PDF document", &["pdf"])
                    .set_file_name(name);
                blocking(&self.files, move || {
                    let Some(destination) = dialog.blocking_save_file() else {
                        return Ok(json!({"saved": false}));
                    };
                    let path = destination
                        .into_path()
                        .map_err(|_| "Invalid PDF destination")?;
                    crate::engineering_pdf::save(&window, &path)?;
                    Ok(json!({"saved": true}))
                })
                .await
            }
            "engineering.save-release" => {
                use base64::Engine;
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct ReleaseFile {
                    encoded: String,
                    part: String,
                    revision: u32,
                }
                let report: ReleaseFile =
                    serde_json::from_value(params).map_err(|_| "Invalid approved BOM")?;
                if report.encoded.len() > 1_400_000
                    || report.part.is_empty()
                    || report.part.len() > 124
                    || report.revision == 0
                {
                    return Err("Invalid approved BOM".into());
                }
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(&report.encoded)
                    .map_err(|_| "Invalid BOM import encoding")?;
                if !bytes.starts_with(
                    br#""BOMNO","BOMDESCRI","PARTNO","ITEMNO","QTY","PART_ASSY","REFDESMEMO""#,
                ) {
                    return Err("Unrecognized pc/MRP BOM import".into());
                }
                let part: String = report
                    .part
                    .chars()
                    .map(|c| {
                        if c.is_ascii_alphanumeric() || c == '-' {
                            c
                        } else {
                            '_'
                        }
                    })
                    .collect();
                let dialog = app
                    .dialog()
                    .file()
                    .add_filter("pc/MRP BOM CSV", &["csv"])
                    .set_file_name(format!("pcMRP-BOM-{part}-rev{}.csv", report.revision));
                blocking(&self.files, move || {
                    let Some(destination) = dialog.blocking_save_file() else {
                        return Ok(json!({"saved":false}));
                    };
                    let path = destination
                        .into_path()
                        .map_err(|_| "Invalid CSV destination")?;
                    save_engineering_csv(&path, &bytes)?;
                    Ok(json!({"saved":true}))
                })
                .await
            }
            "engineering.export-csv" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct BomExport {
                    csv: String,
                }
                let report: BomExport =
                    serde_json::from_value(params).map_err(|_| "Invalid Engineering CSV")?;
                if report.csv.len() > 16 * 1024 * 1024
                    || !report.csv.starts_with("\u{feff}\"Engineering BOM\",")
                {
                    return Err("Invalid Engineering CSV".into());
                }
                let dialog = app
                    .dialog()
                    .file()
                    .add_filter("CSV", &["csv"])
                    .set_file_name("Engineering BOM.csv");
                blocking(&self.files, move || {
                    let Some(destination) = dialog.blocking_save_file() else {
                        return Ok(json!({"saved":false}));
                    };
                    let path = destination
                        .into_path()
                        .map_err(|_| "Invalid CSV destination")?;
                    save_engineering_csv(&path, report.csv.as_bytes())?;
                    Ok(json!({"saved":true}))
                })
                .await
            }
            _ => Err("Unknown Engineering file operation".into()),
        }
    }

    pub(crate) fn blocks_sidecar(&self) -> bool {
        self.mode != Mode::Production
    }

    #[cfg(windows)]
    async fn local_read(&self, request: Value) -> Result<Value, String> {
        use crate::library::DENIED;
        match self.mode {
            Mode::Practice => self.practice.call("service.http", request).await,
            Mode::Service => {
                let client = self.client.clone().ok_or(DENIED)?;
                let request = serde_json::from_value(request).map_err(|_| DENIED)?;
                blocking(self.http_capacity(&request), move || {
                    serde_json::to_value(client.http(request)?).map_err(|_| DENIED)
                })
                .await
            }
            _ => return Err(DENIED.into()),
        }
        .map_err(|_| DENIED.to_owned())
    }

    #[cfg(windows)]
    async fn check_local_grant(
        &self,
        context: &pcmrp_pilot_client::ServiceContext,
        grant: crate::library::Grant,
    ) -> Result<(), String> {
        use crate::library::{access_request, permits, DENIED};
        let reply = self.local_read(access_request()).await?;
        if !permits(&reply, context, grant) {
            return Err(DENIED.into());
        }
        Ok(())
    }

    #[cfg(windows)]
    async fn library_action(
        &self,
        params: Value,
        app: &tauri::AppHandle,
        window: &tauri::Window,
    ) -> Result<Value, String> {
        use crate::library::{Command, Grant, Request};
        let request: Request = serde_json::from_value(params).map_err(|_| "library-invalid")?;
        let context = request.expected_context.clone();
        self.check_local_grant(&context, Grant::Documents).await?;
        let chosen = if matches!(request.command, Command::Link) {
            let picker = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("Link a synced SharePoint folder");
            let selection = blocking(&self.files, move || {
                let path = picker
                    .blocking_pick_folder()
                    .map(|f| f.into_path().map_err(|_| "library-invalid"))
                    .transpose()?;
                Ok(json!(path))
            })
            .await?;
            if selection.is_null() {
                return Ok(json!({"linked":null}));
            }
            self.check_local_grant(&context, Grant::Documents).await?;
            Some(serde_json::from_value(selection).map_err(|_| "library-invalid")?)
        } else {
            None
        };
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "library-unavailable")?;
        let practice = self.mode == Mode::Practice;
        let read = matches!(
            request.command,
            Command::Preview { .. }
                | Command::Browse { .. }
                | Command::Search { .. }
                | Command::List
        );
        let result = blocking(if read { &self.reads } else { &self.files }, move || {
            let prefs = root.join(if practice {
                "practice-links"
            } else {
                "service-links"
            });
            std::fs::create_dir_all(&prefs).map_err(|_| "library-unavailable")?;
            request.run(&prefs, practice, chosen)
        })
        .await?;
        if read {
            self.check_local_grant(&context, Grant::Documents).await?;
        }
        Ok(result)
    }

    #[cfg(windows)]
    async fn archive_procedures(
        &self,
        params: Value,
        app: &tauri::AppHandle,
        window: &tauri::Window,
    ) -> Result<Value, String> {
        use crate::library::Grant;
        use crate::procedure_archive::{run, Command};

        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            expected_context: pcmrp_pilot_client::ServiceContext,
            command: Command,
        }
        let Request {
            expected_context: context,
            command,
        } = serde_json::from_value(params).map_err(|_| "Invalid procedure export")?;
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "Procedure storage unavailable")?
            .join(if self.mode == Mode::Practice {
                "practice-exports"
            } else {
                "service-exports"
            });
        // An interrupted or revoked reader may discard only its own session.
        if !matches!(command, Command::Cancel { .. }) {
            self.check_local_grant(&context, Grant::Author).await?;
        }
        let destination: Option<std::path::PathBuf> = if matches!(command, Command::Choose { .. }) {
            let dialog = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("Save approved procedures as a new archive")
                .add_filter("ZIP archive", &["zip"])
                .set_file_name("Approved procedures.zip");
            let selection = blocking(&self.files, move || {
                let path = dialog
                    .blocking_save_file()
                    .map(|f| f.into_path().map_err(|_| "Invalid archive destination"))
                    .transpose()?;
                Ok(json!(path))
            })
            .await?;
            if !selection.is_null() {
                self.check_local_grant(&context, Grant::Author).await?;
            }
            serde_json::from_value(selection).map_err(|_| "Invalid archive destination")?
        } else {
            None
        };
        blocking(&self.files, move || {
            if matches!(command, Command::Begin { .. }) {
                std::fs::create_dir_all(&root).map_err(|_| "Procedure storage unavailable")?;
            }
            run(&context, &root, command, destination.as_deref())
        })
        .await
    }

    fn context(&self) -> Value {
        #[cfg(windows)]
        let instance = self
            .client
            .as_ref()
            .map(|client| client.instance_id().to_string());
        #[cfg(not(windows))]
        let instance: Option<String> = None;
        json!({"mode": self.mode.name(),
            "enrolled": instance.is_some(), "instanceId": instance})
    }

    pub(crate) async fn call(
        &self,
        method: &str,
        params: Value,
        owner: &str,
        app: &tauri::AppHandle,
        window: &tauri::Window,
    ) -> Result<Value, String> {
        if method == "service.http" && params["path"] == "/lean/sop-protected-pdf" {
            return Err("Use the protected PDF download control".into());
        }
        if method == "service.http"
            && params["path"]
                .as_str()
                .is_some_and(|p| p.starts_with("/agent-tools/"))
            && (self.mode != Mode::Service || owner != "main")
        {
            return Err("Connections requires the enrolled main window".into());
        }
        #[cfg(windows)]
        if matches!(method, procedure_pdf::RENDER | procedure_pdf::SAVE) {
            return self.procedure_pdf(method, params, owner, app, window).await;
        }
        #[cfg(windows)]
        if method == "service.procedure.capture-package" {
            if owner != "main" || !matches!(self.mode, Mode::Practice | Mode::Service) {
                return Err(crate::library::DENIED.into());
            }
            return capture_package::save(self, params, app, window).await;
        }
        #[cfg(windows)]
        if method == "service.procedure.archive" {
            if owner != "main" || !matches!(self.mode, Mode::Practice | Mode::Service) {
                return Err(crate::library::DENIED.into());
            }
            return self.archive_procedures(params, app, window).await;
        }
        #[cfg(windows)]
        if matches!(
            method,
            "service.procedure.read-word" | "service.procedure.manual-text"
        ) {
            use crate::library::{procedure_text, Grant, WordSource, DENIED};
            if owner != "main" || !matches!(self.mode, Mode::Practice | Mode::Service) {
                return Err(DENIED.into());
            }
            let WordSource {
                expected_context,
                data,
            } = serde_json::from_value(params).map_err(|_| "procedure-word")?;
            // Rendering already-delivered Documents bytes never opens a file or
            // grants authoring access. Importing steps still requires an author.
            let grant = if method == "service.procedure.manual-text" {
                if data.len() > (8_usize * 1024 * 1024).div_ceil(3) * 4 {
                    return Err("procedure-length".into());
                }
                Grant::Documents
            } else {
                Grant::Author
            };
            self.check_local_grant(&expected_context, grant).await?;
            let content = blocking(&self.reads, move || procedure_text(&data)).await?;
            self.check_local_grant(&expected_context, grant).await?;
            return Ok(content);
        }
        #[cfg(windows)]
        if method == "service.procedure.export-csv" {
            if owner != "main" || !matches!(self.mode, Mode::Practice | Mode::Service) {
                return Err("Procedure audit unavailable".into());
            }
            return procedure_csv::save(self, params, app, window).await;
        }
        #[cfg(windows)]
        if method == "service.procedure.translate" {
            if owner != "main" || !matches!(self.mode, Mode::Practice | Mode::Service) {
                return Err("translation-unavailable".into());
            }
            return procedure_translation::run(self, params, app).await;
        }
        #[cfg(windows)]
        if method == "service.training.share-draft" {
            if owner != "main" || self.mode != Mode::Service {
                return Err("training-draft-mode".into());
            }
            return training_draft::open(self, params, window).await;
        }
        #[cfg(windows)]
        if method == "service.kanban.reorder-draft" {
            if owner != "main" || self.mode != Mode::Service {
                return Err("reorder-draft-mode".into());
            }
            return kanban_mail::open(self, params).await;
        }
        #[cfg(windows)]
        if method == "service.kanban.image-search" {
            use crate::library::Grant;
            if owner != "main" || self.mode != Mode::Service {
                return Err("card-image-mode".into());
            }
            let request: crate::card_image::Request =
                serde_json::from_value(params).map_err(|_| "card-image-invalid")?;
            let context = request.expected_context.clone();
            self.check_local_grant(&context, Grant::Kanban).await?;
            let results = blocking(crate::card_image::capacity(), move || {
                crate::card_image::search(request)
            })
            .await?;
            self.check_local_grant(&context, Grant::Kanban).await?;
            return Ok(results);
        }
        #[cfg(windows)]
        if method == "service.document-library" {
            if owner != "main" || !matches!(self.mode, Mode::Practice | Mode::Service) {
                return Err(crate::library::DENIED.into());
            }
            return self.library_action(params, app, window).await;
        }
        #[cfg(windows)]
        if method == "service.engineering.vault" {
            if !matches!(self.mode, Mode::Service | Mode::Practice) || owner != "main" {
                return Err("Vault is available only in the main Companion window".into());
            }
            return crate::vault::read(params).await;
        }
        #[cfg(all(
            windows,
            feature = "companion-service-release",
            not(feature = "detached-preview")
        ))]
        if matches!(self.mode, Mode::Service | Mode::Practice) && owner == "main" {
            use crate::update_activity;
            if method == "runtime.context" {
                if let Ok(handle) = window.hwnd() {
                    update_activity::windows::mark(handle, self.mode == Mode::Practice);
                }
            }
            if matches!(
                method,
                "service.desktop.update-windows" | "service.desktop.focus-update-window"
            ) {
                let running = app.package_info().version.to_string();
                let Ok(current) = window.hwnd().map(|window| window.0 as isize) else {
                    return Ok(Value::Null);
                };
                let focus = method == "service.desktop.focus-update-window";
                return tauri::async_runtime::spawn_blocking(move || {
                    if !update_activity::waiting(&running) {
                        return Value::Null;
                    }
                    update_activity::windows::query(current, focus, params).unwrap_or(Value::Null)
                })
                .await
                .map_err(|_| "Could not verify open Companion windows".to_string());
            }
        }
        #[cfg(all(windows, feature = "companion-service-release"))]
        if method == "service.desktop.update-status" {
            if !matches!(self.mode, Mode::Service | Mode::Practice)
                || owner != "main"
                || params != json!({})
            {
                return Err("Invalid desktop update status request".into());
            }
            #[cfg(feature = "detached-preview")]
            return Ok(Value::Null);
            #[cfg(not(feature = "detached-preview"))]
            return Ok(json!(crate::update_activity::status(
                &app.package_info().version.to_string()
            )));
        }
        #[cfg(windows)]
        if self.mode == Mode::Service
            && owner == "main"
            && matches!(
                method,
                "service.engineering.practice-available" | "service.engineering.open-practice"
            )
        {
            if params != json!({}) {
                return Err("The local practice shortcut takes no parameters".into());
            }
            if method == "service.engineering.practice-available" {
                return Ok(json!({"available":crate::practice::available()}));
            }
            crate::practice::launch()?;
            return Ok(Value::Null);
        }
        #[cfg(windows)]
        if method == "service.sop-save-word" {
            if !matches!(self.mode, Mode::Service | Mode::Practice)
                || owner != "main"
                || (self.mode == Mode::Service && self.client.is_none())
            {
                return Err("Word export unavailable".into());
            }
            let dialog = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("Save editable procedure")
                .add_filter("Word document", &["docx"]);
            return blocking(&self.files, move || {
                let (name, bytes) = sop_word::prepare(params)?;
                let Some(destination) = dialog.set_file_name(name).blocking_save_file() else {
                    return Ok(json!({"saved":false}));
                };
                let path = destination
                    .into_path()
                    .map_err(|_| "Invalid Word destination")?;
                save_table(&path, &bytes, "docx")?;
                Ok(json!({"saved":true}))
            })
            .await;
        }
        #[cfg(windows)]
        if method == "service.export-excel" {
            if !matches!(self.mode, Mode::Service | Mode::Practice)
                || owner != "main"
                || (self.mode == Mode::Service && self.client.is_none())
            {
                return Err("Excel export unavailable".into());
            }
            let dialog = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("Export Excel workbook")
                .add_filter("Excel workbook", &["xlsx"]);
            return blocking(&self.files, move || {
                let book = crate::excel::ExcelBook::parse(params)?;
                let Some(destination) = dialog.set_file_name(book.filename()).blocking_save_file()
                else {
                    return Ok(json!({"saved":false}));
                };
                let path = destination
                    .into_path()
                    .map_err(|_| "Invalid Excel destination")?;
                let bytes = book
                    .encode()
                    .map_err(|_| "Could not build Excel workbook")?;
                save_table(&path, &bytes, "xlsx")?;
                Ok(json!({"saved":true}))
            })
            .await;
        }
        #[cfg(windows)]
        if self.mode == Mode::Practice {
            if owner != "main" {
                return Err("Unknown practice window".into());
            }
            if matches!(
                method,
                "service.engineering.export-csv"
                    | "service.engineering.save-release"
                    | "service.engineering.export-pdf"
                    | "service.engineering.print"
            ) {
                return self
                    .engineering_file(method.trim_start_matches("service."), params, app)
                    .await;
            }
            if method == "service.ui.purchasing-find"
                && params.get("active").and_then(Value::as_bool).is_some()
            {
                return Ok(Value::Null);
            }
            if !matches!(
                method,
                "runtime.context"
                    | "service.http"
                    | "service.stream.open"
                    | "service.stream.read"
                    | "service.stream.close"
                    | "service.drawing.preview"
                    | "service.drawing.status"
                    | "service.purchasing.suppliers"
            ) {
                return Err("This operation requires the shared Companion workspace".into());
            }
            return self.practice.call(method, params).await;
        }
        if method == "runtime.context" || (method == "pilot.context" && self.mode != Mode::Service)
        {
            if params != json!({}) {
                return Err("Runtime context takes no parameters".into());
            }
            return Ok(self.context());
        }
        if self.mode == Mode::Service && method == "service.ui.purchasing-find" && owner == "main" {
            let active = params["active"]
                .as_bool()
                .ok_or("Invalid Find shortcut state")?;
            if params != json!({ "active": active }) {
                return Err("Invalid Find shortcut state".into());
            }
            #[cfg(windows)]
            crate::purchasing_find::set_active(app, active)?;
            return Ok(Value::Null);
        }
        let operation = self.mode.operation(method)?;
        #[cfg(not(windows))]
        {
            let _ = (operation, owner, app, window);
            Err("Remote service access requires Windows".into())
        }
        #[cfg(windows)]
        {
            let client = self
                .client
                .as_ref()
                .ok_or("Service transport is not enrolled for this mode")?
                .clone();
            match operation {
                "engineering.save-release"
                | "engineering.export-csv"
                | "engineering.export-pdf"
                | "engineering.print"
                    if self.mode == Mode::Service && owner == "main" =>
                {
                    self.engineering_file(operation, params, app).await
                }
                "purchasing.suppliers" if self.mode == Mode::Service && owner == "main" => {
                    let selection: pcmrp_pilot_client::SupplierSelection =
                        serde_json::from_value(params).map_err(|_| "Invalid supplier lookup")?;
                    blocking(&self.short, move || client.purchasing_suppliers(&selection)).await
                }
                "agent" if self.mode == Mode::Service && owner == "main" => {
                    self.agent.call(params).await
                }
                "employee.account" if self.mode == Mode::Service && owner == "main" => {
                    if params["action"] == "cancel-company" {
                        // Cancellation only sets a native flag. It cannot wait behind
                        // the browser handoff that currently owns the account lane.
                        return client.employee_account(params).map_err(String::from);
                    }
                    if params["action"] != "status" && params["action"] != "company-policy" {
                        self.agent.close(None);
                    }
                    blocking(&self.employee_account, move || {
                        client.employee_account(params)
                    })
                    .await
                }
                "http" => {
                    #[cfg(feature = "acceptance-timing")]
                    let call_started = std::time::Instant::now();
                    #[cfg(feature = "acceptance-timing")]
                    let entered_at = preview_wall_millis();
                    let request: pcmrp_pilot_client::Request =
                        serde_json::from_value(params).map_err(|_| "Invalid pilot request")?;
                    let report = request.artifact_id();
                    let artifacts = self.artifacts.clone();
                    let capacity = self.http_capacity(&request);
                    let result = blocking(capacity, move || {
                        #[cfg(feature = "acceptance-timing")]
                        let started = std::time::Instant::now();
                        let mut reply = client.http(request)?;
                        #[cfg(feature = "acceptance-timing")]
                        let native_http_ms = started.elapsed().as_secs_f64() * 1000.0;
                        if let Some(report) = report.filter(|_| reply.status == 200) {
                            artifacts
                                .ok_or("Native PDF storage is unavailable")?
                                .retain(report, &reply)?;
                            // Native-only confirmation, never forwarded from the server.
                            reply
                                .headers
                                .insert("X-PCMRP-Local-Artifact".into(), report.to_string());
                        }
                        let encoded =
                            serde_json::to_value(reply).map_err(|_| "Pilot encoding failed")?;
                        #[cfg(feature = "acceptance-timing")]
                        let encoded = {
                            let mut encoded = encoded;
                            encoded["previewNativeHttpMs"] = json!(native_http_ms);
                            encoded["previewNativeQueueMs"] =
                                json!(started.duration_since(call_started).as_secs_f64() * 1000.0);
                            encoded
                        };
                        Ok(encoded)
                    })
                    .await;
                    #[cfg(feature = "acceptance-timing")]
                    let result = result.map(|mut encoded| {
                        encoded["previewNativeCallMs"] =
                            json!(call_started.elapsed().as_secs_f64() * 1000.0);
                        encoded["previewNativeEnteredAt"] = json!(entered_at);
                        encoded["previewNativeFinishedAt"] = json!(preview_wall_millis());
                        encoded
                    });
                    result
                }
                "stream.open" => {
                    let request =
                        serde_json::from_value(params).map_err(|_| "Invalid pilot request")?;
                    let identity = client.open(owner, request)?;
                    Ok(json!({"streamId": identity}))
                }
                "stream.read" => {
                    let stream: Stream =
                        serde_json::from_value(params).map_err(|_| "Invalid pilot stream")?;
                    let identity = stream.identity()?;
                    let owner = owner.to_owned();
                    blocking(&self.reads, move || {
                        serde_json::to_value(client.read(&owner, identity)?)
                            .map_err(|_| "Pilot encoding failed")
                    })
                    .await
                }
                "stream.close" => {
                    let stream: Stream =
                        serde_json::from_value(params).map_err(|_| "Invalid pilot stream")?;
                    client.close(owner, stream.identity()?)?;
                    Ok(Value::Null)
                }
                "drawing.copies" if self.mode == Mode::Service => {
                    let context: pcmrp_pilot_client::ServiceContext =
                        serde_json::from_value(params).map_err(|_| "Invalid drawing context")?;
                    let store = self
                        .drawings
                        .as_ref()
                        .ok_or("Device drawing storage is unavailable")?
                        .clone();
                    blocking(&self.files, move || {
                        let copies = store.copies(&client, &context)?;
                        Ok(json!({"context":context, "copies":copies}))
                    })
                    .await
                }
                "drawing.download"
                | "drawing.preview"
                | "drawing.preview-local"
                | "drawing.status"
                | "drawing.open"
                | "drawing.folder"
                    if self.mode == Mode::Service =>
                {
                    let selected: pcmrp_pilot_client::DrawingSelection =
                        serde_json::from_value(params).map_err(|_| "Invalid drawing selection")?;
                    let store = self
                        .drawings
                        .as_ref()
                        .ok_or("Device drawing storage is unavailable")?
                        .clone();
                    let operation = operation.to_owned();
                    // One file action owns its slot through actual network/disk/shell
                    // completion, even after a UI waiter closes or times out.
                    let shell = matches!(operation.as_str(), "drawing.open" | "drawing.folder");
                    let work = blocking(&self.files, move || match operation.as_str() {
                        "drawing.preview" | "drawing.preview-local" => {
                            let (data, saved) = store.preview(
                                &client,
                                &selected,
                                operation == "drawing.preview",
                            )?;
                            Ok(json!({"data": data, "saved": saved}))
                        }
                        "drawing.download" => {
                            store.retain(&client, &selected)?;
                            Ok(json!({"available": true}))
                        }
                        "drawing.status" => Ok(json!({"available": store.available(&selected)?})),
                        _ => {
                            store.open(&selected, operation == "drawing.folder")?;
                            Ok(json!({"launched": true}))
                        }
                    });
                    if shell {
                        tokio::time::timeout(std::time::Duration::from_secs(10), work)
                            .await
                            .map_err(|_| {
                                "Drawing handoff did not finish; it may still be running"
                            })?
                    } else {
                        work.await
                    }
                }
                "report.print.printers"
                | "report.print.capabilities"
                | "report.print.history"
                | "report.print.submit"
                | "report.print.observe"
                    if self.mode == Mode::Service =>
                {
                    self.print_action(operation, params, client).await
                }
                "work-orders.print.printers"
                | "work-orders.print.history"
                | "work-orders.print.status"
                | "work-orders.print.submit"
                | "work-orders.print.resume"
                | "books.print.printers"
                | "books.print.history"
                | "books.print.status"
                | "books.print.submit"
                | "books.print.resume"
                | "books.print.cancel"
                    if self.mode == Mode::Service =>
                {
                    self.work_order_print_action(operation, params, client)
                        .await
                }
                "report.download"
                | "report.status"
                | "report.open"
                | "report.save"
                | "work-orders.download"
                | "work-orders.status"
                | "work-orders.open"
                | "work-orders.save"
                | "books.download"
                | "books.status"
                | "books.open"
                | "books.save"
                    if self.mode == Mode::Service =>
                {
                    self.report_action(operation, params, client, app).await
                }
                "artifact.status" | "artifact.open" | "artifact.save"
                    if self.mode == Mode::Pilot =>
                {
                    let request: Artifact =
                        serde_json::from_value(params).map_err(|_| "Invalid PDF request")?;
                    let report = request.identity()?;
                    let store = self
                        .artifacts
                        .as_ref()
                        .ok_or("Native PDF storage is unavailable")?
                        .clone();
                    if operation == "artifact.save" {
                        let dialog = app
                            .dialog()
                            .file()
                            .set_parent(window)
                            .set_title("Save PDF as a new file")
                            .add_filter("PDF", &["pdf"])
                            .set_file_name(format!("Report-{report}.pdf"));
                        // The native dialog, not the IPC payload, chooses the destination.
                        // Its one slot stays owned until dialog and write really finish.
                        blocking(&self.files, move || {
                            store.status(report)?.ok_or("Download this PDF first")?;
                            match dialog.blocking_save_file() {
                                None => Ok(json!({"saved": false})),
                                Some(destination) => {
                                    let path = destination
                                        .into_path()
                                        .map_err(|_| "Invalid PDF destination")?;
                                    store.save(report, &path)?;
                                    Ok(json!({"saved": true}))
                                }
                            }
                        })
                        .await
                    } else {
                        let open = operation == "artifact.open";
                        // A stuck shell handler does not freeze the UI or free its slot.
                        tokio::time::timeout(
                            std::time::Duration::from_secs(10),
                            blocking(&self.files, move || {
                                if open {
                                    store.open(report)?;
                                    Ok(json!({"launched": true}))
                                } else {
                                    serde_json::to_value(store.status(report)?)
                                        .map_err(|_| "PDF encoding failed")
                                }
                            }),
                        )
                        .await
                        .map_err(|_| "PDF handoff did not finish; it may still be running")?
                    }
                }
                _ => Err("Unknown remote operation".into()),
            }
        }
    }

    #[cfg(windows)]
    async fn work_order_print_action(
        &self,
        operation: &str,
        params: Value,
        client: Arc<pcmrp_pilot_client::Client>,
    ) -> Result<Value, String> {
        let book = operation.starts_with("books.");
        let store = (if book {
            &self.book_printing
        } else {
            &self.work_order_printing
        })
        .as_ref()
        .ok_or("Work Order print history is unavailable")?
        .clone();
        let originals = (if book { &self.books } else { &self.work_orders })
            .as_ref()
            .ok_or("Device Work Order storage is unavailable")?
            .clone();
        if operation == "books.print.cancel" {
            let lookup: GroupLookup =
                serde_json::from_value(params).map_err(|_| "Invalid Book print selection")?;
            return blocking(&self.files, move || {
                let cancelled = store.cancel_remaining(
                    &client,
                    &originals,
                    &lookup.selection,
                    &lookup.group_id,
                )?;
                Ok(json!({"remaining_cancelled": cancelled}))
            })
            .await;
        }
        let operation = operation
            .rsplit('.')
            .next()
            .ok_or("Invalid print action")?
            .to_owned();
        // Reuse Report's actual-work lane. The owned blocking permit survives
        // the waiter timeout/window close through retention and every packet.
        tokio::time::timeout(std::time::Duration::from_secs(10), blocking(&self.print_work, move || {
            let value = match operation.as_str() {
                "printers" => {
                    if params.as_object().is_none_or(|value| !value.is_empty()) { return Err("Invalid printer query"); }
                    serde_json::to_value(pcmrp_pilot_client::PrintStore::printers()?)
                },
                "history" => {
                    let selected = serde_json::from_value(params).map_err(|_| "Invalid Work Order selection")?;
                    serde_json::to_value(store.history(&client, &originals, &selected)?)
                },
                "resume" => {
                    let resume: GroupResume = serde_json::from_value(params).map_err(|_| "Invalid group recovery request")?;
                    serde_json::to_value(store.resume(&client, &originals, &resume.request, resume.expected_revision, resume.remaining_risk_confirmed)?)
                },
                "status" => {
                    let lookup: GroupLookup = serde_json::from_value(params).map_err(|_| "Invalid group history selection")?;
                    serde_json::to_value(store.status(&client, &originals, &lookup.selection, &lookup.group_id)?)
                },
                _ => {
                    let request = serde_json::from_value(params).map_err(|_| "Invalid group print intent")?;
                    serde_json::to_value(store.submit(&client, &originals, &request)?)
                },
            };
            value.map_err(|_| "Group print receipt encoding failed")
        })).await.map_err(|_| "Work Order printing did not finish; it may still be running. Read group history before explicitly resuming.")?
    }

    #[cfg(windows)]
    async fn print_action(
        &self,
        operation: &str,
        params: Value,
        client: Arc<pcmrp_pilot_client::Client>,
    ) -> Result<Value, String> {
        let store = self
            .printing
            .as_ref()
            .ok_or("Print history is unavailable")?
            .clone();
        let originals = self
            .reports
            .as_ref()
            .ok_or("Device Report storage is unavailable")?
            .clone();
        let operation = operation.to_owned();
        // Winspool can block inside a driver. A timed-out waiter never releases
        // this separate slot or blocks Inventory/file actions behind print work.
        tokio::time::timeout(std::time::Duration::from_secs(10), blocking(&self.print_work, move || {
            let value = match operation.as_str() {
                "report.print.printers" => {
                    if params.as_object().is_none_or(|value| !value.is_empty()) { return Err("Invalid printer query"); }
                    serde_json::to_value(pcmrp_pilot_client::PrintStore::printers()?)
                },
                "report.print.capabilities" => {
                    let printer = params.as_object().filter(|object| object.len() == 1)
                        .and_then(|object| object.get("printer_name"))
                        .and_then(Value::as_str).ok_or("Invalid printer query")?;
                    serde_json::to_value(pcmrp_pilot_client::PrintStore::capabilities(printer)?)
                },
                "report.print.history" => {
                    let selected: pcmrp_pilot_client::ReportSelection = serde_json::from_value(params).map_err(|_| "Invalid Report selection")?;
                    serde_json::to_value(store.history(&client, &originals, &selected)?)
                },
                _ => {
                    let request: pcmrp_pilot_client::PrintRequest = serde_json::from_value(params).map_err(|_| "Invalid print intent")?;
                    if operation == "report.print.submit" { serde_json::to_value(store.submit(&client, &originals, &request)?) }
                        else { serde_json::to_value(store.observe(&client, &originals, &request)?) }
                },
            };
            value.map_err(|_| "Print receipt encoding failed")
        })).await.map_err(|_| "Print operation did not finish; it may still be running. Check the retained intent before another print.")?
    }

    #[cfg(windows)]
    async fn report_action(
        &self,
        operation: &str,
        params: Value,
        client: Arc<pcmrp_pilot_client::Client>,
        app: &tauri::AppHandle,
    ) -> Result<Value, String> {
        let individual = operation.starts_with("work-orders.");
        let book = operation.starts_with("books.");
        let action = operation
            .rsplit('.')
            .next()
            .ok_or("Invalid document action")?;
        let selected: pcmrp_pilot_client::ReportSelection =
            serde_json::from_value(params).map_err(|_| "Invalid document selection")?;
        let store = (if book {
            &self.books
        } else if individual {
            &self.work_orders
        } else {
            &self.reports
        })
        .as_ref()
        .ok_or("Device document storage is unavailable")?
        .clone();
        if action == "save" {
            let dialog = app
                .dialog()
                .file()
                .add_filter("PDF", &["pdf"])
                .set_file_name(if book {
                    format!("Production-Book-{}.pdf", selected.job_id)
                } else if individual {
                    format!("Work-Order-{}.pdf", selected.artifact.artifact_id)
                } else {
                    format!("Report-{}.pdf", selected.job_id)
                });
            return blocking(&self.files, move || {
                if !store.available(&selected)? {
                    return Err("Download this PDF first");
                }
                match dialog.blocking_save_file() {
                    None => Ok(json!({"saved": false})),
                    Some(destination) => {
                        let path = destination
                            .into_path()
                            .map_err(|_| "Invalid PDF destination")?;
                        store.save(&selected, &path)?;
                        Ok(json!({"saved": true}))
                    }
                }
            })
            .await;
        }
        let action = action.to_owned();
        let shell = action == "open";
        // The single file-action permit belongs to actual disk/network/Shell
        // work, including after an IPC waiter times out or a window closes.
        let work = blocking(&self.files, move || match action.as_str() {
            "download" => {
                store.retain(&client, &selected)?;
                Ok(json!({"available": true}))
            }
            "status" => Ok(json!({"available": store.available(&selected)?})),
            _ => {
                store.open(&selected)?;
                Ok(json!({"launched": true}))
            }
        });
        if shell {
            tokio::time::timeout(std::time::Duration::from_secs(10), work)
                .await
                .map_err(|_| "PDF handoff did not finish; it may still be running")?
        } else {
            work.await
        }
    }

    #[cfg(windows)]
    fn http_capacity(&self, request: &pcmrp_pilot_client::Request) -> &Arc<tokio::sync::Semaphore> {
        match request.http_lane(self.mode == Mode::Service) {
            HttpLane::Ordinary => &self.short,
            HttpLane::OriginalContent => &self.content,
            HttpLane::PolicyRead => &self.policy_read,
            HttpLane::Classification => &self.classification,
        }
    }

    #[cfg(all(windows, feature = "detached-preview"))]
    pub(crate) fn finish_practice(&self) {
        if self.mode == Mode::Practice {
            self.practice
                .finish_closing(std::time::Duration::from_secs(45));
        }
    }

    pub(crate) fn close_window(&self, owner: &str) {
        #[cfg(windows)]
        if owner == "main" {
            self.agent.close(None);
        }
        #[cfg(windows)]
        if self.mode == Mode::Practice && owner == "main" {
            self.practice.close();
        }
        #[cfg(windows)]
        if let Some(client) = &self.client {
            client.close_window(owner);
        }
        #[cfg(not(windows))]
        let _ = owner;
    }
}

#[cfg(all(windows, feature = "acceptance-timing"))]
fn preview_wall_millis() -> Option<f64> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|elapsed| elapsed.as_secs_f64() * 1000.0)
}

#[cfg(windows)]
async fn blocking(
    lane: &Arc<tokio::sync::Semaphore>,
    work: impl FnOnce() -> Result<Value, &'static str> + Send + 'static,
) -> Result<Value, String> {
    // Admit before the runtime can queue work. Cancellation of the IPC future
    // leaves this permit with the actual blocking worker until it finishes.
    let permit = lane
        .clone()
        .try_acquire_owned()
        .map_err(|_| "Native service capacity occupied")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        work().map_err(str::to_owned)
    })
    .await
    .map_err(|_| "Native service worker stopped")?
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupResume {
    request: pcmrp_pilot_client::PrintGroupRequest,
    expected_revision: u32,
    remaining_risk_confirmed: bool,
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupLookup {
    selection: pcmrp_pilot_client::ReportSelection,
    group_id: String,
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Stream {
    stream_id: String,
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Artifact {
    report_id: String,
}

#[cfg(windows)]
impl Artifact {
    fn identity(&self) -> Result<uuid::Uuid, &'static str> {
        let id: uuid::Uuid = self
            .report_id
            .parse()
            .map_err(|_| "Invalid Report identity")?;
        if id.to_string() != self.report_id {
            return Err("Invalid Report identity");
        }
        Ok(id)
    }
}

#[cfg(windows)]
impl Stream {
    fn identity(&self) -> Result<uuid::Uuid, &'static str> {
        let id: uuid::Uuid = self
            .stream_id
            .parse()
            .map_err(|_| "Invalid pilot stream identity")?;
        if id.to_string() != self.stream_id {
            return Err("Invalid pilot stream identity");
        }
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn procedure_audit_only_accepts_a_complete_flat_report_and_a_save_dialog() {
        let csv="\u{feff}\"Source\",\"Instruction ID\",\"Revision\",\"Record ID\",\"Comment\"\r\n\"Activity\",\"INS-10\",\"1\",\"R001\",\"'=1+1\"\r\n";
        let mut allowed = json!({"expected_context":{"instance_id":"11111111-1111-4111-8111-111111111111","actor_sid":"S-1-5-21-1-2-3-1001"},"csv":csv});
        assert!(procedure_csv::parse(allowed.clone()).is_ok());
        for wrong in [
            "",
            "=\"hello\"",
            "\"Source\",\"Instruction ID\",\"Revision\"\r\n",
            &csv.replace("Activity", "Other"),
            &csv.replace("'=1+1", "=1+1"),
            &csv.replace("R001", "R001\",\"extra"),
        ] {
            let mut broken = allowed.clone();
            broken["csv"] = json!(wrong);
            assert!(procedure_csv::parse(broken).is_err());
        }
        let mut quote = allowed.clone();
        quote["csv"] = json!(csv.replace("'=1+1", "Check, \"\"Tray\"\"\nTwice"));
        assert!(procedure_csv::parse(quote).is_ok());
        allowed["path"] = json!("arbitrary.csv");
        assert!(procedure_csv::parse(allowed).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn excel_and_engineering_csv_replace_only_after_complete_write() {
        let folder = std::env::temp_dir().join(format!("bom-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let destination = folder.join("bom.csv");
        save_engineering_csv(&destination, b"first").unwrap();
        save_engineering_csv(&destination, b"second").unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"second");
        assert!(save_engineering_csv(&folder.join("bom.exe"), b"second").is_err());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        assert!(save_table(&destination, b"rejected", "xlsx").is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"second");
        let excel = folder.join("bom.XLSX");
        save_table(&excel, b"old", "xlsx").unwrap();
        save_table(&excel, b"new", "xlsx").unwrap();
        assert_eq!(std::fs::read(&excel).unwrap(), b"new");
        assert!(save_table(&folder.join("bom.exe"), b"unsafe", "xlsx").is_err());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 2);
        std::fs::remove_file(excel).unwrap();
        std::fs::remove_file(destination).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }

    #[cfg(not(feature = "companion-service-release"))]
    #[test]
    fn remote_modes_are_explicit_and_conflicting_flags_fail() {
        assert_eq!(
            Mode::requested(["app.exe".into(), "pilot".into()]),
            Ok(Mode::Production)
        );
        assert_eq!(Mode::requested(["--pcmrp-pilot".into()]), Ok(Mode::Pilot));
        assert_eq!(
            Mode::requested(["--pcmrp-service".into()]),
            Ok(Mode::Service)
        );
        assert!(Mode::requested(["--pcmrp-pilot".into(), "--pcmrp-service".into()]).is_err());
    }

    #[cfg(feature = "detached-preview")]
    #[test]
    fn detached_preview_cannot_open_a_live_workspace() {
        assert_eq!(Mode::requested([]), Ok(Mode::Practice));
        assert_eq!(
            Mode::requested(["--utem-practice".into()]),
            Ok(Mode::Practice)
        );
        for option in ["--pcmrp-service", "--pcmrp-pilot"] {
            assert!(Mode::requested([option.into()]).is_err());
        }
    }

    #[cfg(all(
        feature = "companion-service-release",
        not(feature = "detached-preview")
    ))]
    #[test]
    fn companion_release_starts_in_service_mode_without_an_enrollment() {
        assert_eq!(Mode::requested([]), Ok(Mode::Service));
        assert_eq!(
            Mode::requested(["--utem-practice".into()]),
            Ok(Mode::Practice)
        );
        assert!(Mode::requested(["--utem-practice".into(), "--pcmrp-service".into()]).is_err());
        assert_eq!(
            Mode::requested(["--pcmrp-service".into()]),
            Ok(Mode::Service)
        );
        assert!(Mode::requested(["--pcmrp-pilot".into()]).is_err());
        assert!(Mode::requested(["--pcmrp-service".into(), "--pcmrp-pilot".into()]).is_err());
    }

    #[test]
    fn remote_modes_block_local_sidecar_without_enrollment() {
        let normal = RemoteState::load(Mode::Production, None);
        assert!(!normal.blocks_sidecar());
        assert_eq!(normal.context()["mode"], "production");
        for mode in [Mode::Pilot, Mode::Service] {
            let unavailable = RemoteState::load(mode, None);
            assert!(unavailable.blocks_sidecar());
            assert_eq!(unavailable.context()["mode"], mode.name());
            assert_eq!(unavailable.context()["enrolled"], false);
            assert_eq!(mode.operation(&format!("{}.http", mode.name())), Ok("http"));
        }
        assert!(Mode::Production.operation("service.http").is_err());
        assert!(Mode::Pilot.operation("service.http").is_err());
        assert!(Mode::Service.operation("pilot.http").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn artifact_actions_accept_only_canonical_report_identities() {
        let report = "11111111-1111-4111-8111-111111111111";
        let valid: Artifact = serde_json::from_value(json!({"reportId": report})).unwrap();
        assert!(valid.identity().is_ok());
        for extra in ["path", "bytes", "verb", "instanceId"] {
            let mut invalid = json!({"reportId": report});
            invalid[extra] = json!("caller selected");
            assert!(serde_json::from_value::<Artifact>(invalid).is_err());
        }
        for invalid in [
            "../file.pdf",
            "https://elsewhere.invalid",
            "{11111111-1111-4111-8111-111111111111}",
        ] {
            assert!(Artifact {
                report_id: invalid.into()
            }
            .identity()
            .is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn enrollment_paths_and_profiles_cannot_be_adopted_across_modes() {
        let root = std::env::temp_dir().join(format!("pcmrp-mode-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        for name in ["pilot", "service"] {
            std::fs::create_dir(root.join(name)).unwrap();
        }
        let mut value = json!({"version":1,"instanceId":"11111111-1111-4111-8111-111111111111",
            "host":"10.211.89.98","port":18448,"certificateSha256":"A".repeat(64)});
        // The crate parses a record without contacting its enrolled endpoint.
        std::fs::write(root.join("pilot/enrollment.json"), value.to_string()).unwrap();
        assert_eq!(
            RemoteState::load(Mode::Pilot, Some(&root)).context()["enrolled"],
            true
        );
        assert_eq!(
            RemoteState::load(Mode::Service, Some(&root)).context()["enrolled"],
            false
        );
        std::fs::write(root.join("service/enrollment.json"), value.to_string()).unwrap();
        assert_eq!(
            RemoteState::load(Mode::Service, Some(&root)).context()["enrolled"],
            false
        );
        value["version"] = json!(2);
        value["contract"] = json!("companion-v1");
        value["port"] = json!(18449);
        std::fs::write(root.join("service/enrollment.json"), value.to_string()).unwrap();
        let service = RemoteState::load(Mode::Service, Some(&root));
        assert_eq!(service.context()["enrolled"], true);
        assert!(service.artifacts.is_none());
        assert!(service.drawings.is_some());
        assert!(service.reports.is_some());
        assert!(service.work_orders.is_some());
        assert!(service.printing.is_some());
        assert!(service.work_order_printing.is_some());
        assert!(service.blocks_sidecar());
        std::fs::write(root.join("pilot/enrollment.json"), value.to_string()).unwrap();
        assert_eq!(
            RemoteState::load(Mode::Pilot, Some(&root)).context()["enrolled"],
            false
        );
        // Preserve these synthetic enrollment/store roots for independent review.
    }

    #[cfg(windows)]
    #[test]
    fn group_recovery_accepts_only_a_closed_explicit_request() {
        let request = json!({"group_id":"11111111-1111-4111-8111-111111111111",
            "device_id":"22222222-2222-4222-8222-222222222222",
            "selection":{"context":{"instance_id":"33333333-3333-4333-8333-333333333333","actor_sid":"S-1-5-21-1-2-3-1001"},
                "job_id":"44444444444444448444444444444444", "artifact":{"version":1,
                    "artifact_id":"55555555555545558555555555555555","sha256":"a".repeat(64),
                    "byte_length":100,"page_count":1,"page_sizes":[[612,792]]}},
            "printer_name":"Fixture queue","copies":1,"staple":"None","direct_pdf_confirmed":true,
            "replaces":null,"replaces_revision":null,"duplicate_risk_confirmed":false});
        let valid =
            json!({"request":request,"expected_revision":3,"remaining_risk_confirmed":false});
        assert!(serde_json::from_value::<GroupResume>(valid.clone()).is_ok());
        for extra in ["path", "packet_ids", "bytes", "resume_all"] {
            let mut changed = valid.clone();
            changed[extra] = json!("caller selected");
            assert!(serde_json::from_value::<GroupResume>(changed).is_err());
            let mut changed = valid.clone();
            changed["request"][extra] = json!("caller selected");
            assert!(serde_json::from_value::<GroupResume>(changed).is_err());
        }
        for required in ["expected_revision", "remaining_risk_confirmed"] {
            let mut changed = valid.clone();
            changed.as_object_mut().unwrap().remove(required);
            assert!(serde_json::from_value::<GroupResume>(changed).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn policy_edits_have_independent_bounded_workers_while_planning_uses_both_short_slots() {
        let state = RemoteState::load(Mode::Service, None);
        let request = |method: &str, path: &str| {
            serde_json::from_value::<pcmrp_pilot_client::Request>(json!({
                "method":method,"path":path,"contract":"companion-v1","commandId":"","cursor":"",
                "contentType":"","body":""
            }))
            .unwrap()
        };
        let inventory = request("POST", "/inventory/query");
        let read = request("GET", "/policy");
        let write = request("POST", "/policy/classifications");
        let _inventory = state.http_capacity(&inventory).try_acquire_many(2).unwrap();
        let _old_read = state.http_capacity(&read).try_acquire().unwrap();
        let save = state.http_capacity(&write).try_acquire().unwrap();
        assert!(state.http_capacity(&write).try_acquire().is_err());
        assert!(state.http_capacity(&read).try_acquire().is_err());
        assert!(state
            .http_capacity(&request("POST", "/policy/type-default"))
            .try_acquire()
            .is_err());
        drop(save);
        assert!(state.http_capacity(&write).try_acquire().is_ok());
        let pilot = RemoteState::load(Mode::Pilot, None);
        assert!(Arc::ptr_eq(pilot.http_capacity(&read), &pilot.short));
        assert!(Arc::ptr_eq(pilot.http_capacity(&write), &pilot.short));
    }

    #[cfg(windows)]
    #[test]
    fn a_lost_print_waiter_keeps_actual_capacity_without_blocking_reads_or_files() {
        let print = Arc::new(tokio::sync::Semaphore::new(1));
        let ordinary = Arc::new(tokio::sync::Semaphore::new(2));
        let files = Arc::new(tokio::sync::Semaphore::new(1));
        let (entered, ready) = std::sync::mpsc::channel();
        let (release, held) = std::sync::mpsc::channel();
        let owner = print.clone();
        let task = tauri::async_runtime::spawn(async move {
            tokio::time::timeout(
                std::time::Duration::from_millis(50),
                blocking(&owner, move || {
                    entered.send(()).map_err(|_| "Fixture stopped")?;
                    held.recv_timeout(std::time::Duration::from_secs(5))
                        .map_err(|_| "Fixture deadline")?;
                    Ok(json!({"completed":true}))
                }),
            )
            .await
        });
        ready
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        tauri::async_runtime::block_on(async {
            assert!(task.await.unwrap().is_err());
            assert!(
                blocking(&print, || panic!("Occupied print work cannot dispatch"))
                    .await
                    .is_err()
            );
            assert_eq!(
                blocking(&ordinary, || Ok(json!("read"))).await.unwrap(),
                json!("read")
            );
            assert_eq!(
                blocking(&files, || Ok(json!("file"))).await.unwrap(),
                json!("file")
            );
            release.send(()).unwrap();
            let permit = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                print.clone().acquire_owned(),
            )
            .await
            .unwrap()
            .unwrap();
            drop(permit);
            assert_eq!(
                blocking(&print, || Ok(json!("next explicit action")))
                    .await
                    .unwrap(),
                json!("next explicit action")
            );
        });
    }
}
