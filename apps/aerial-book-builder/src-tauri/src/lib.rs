use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

#[cfg(windows)]
mod card_image;
mod data_watcher;
#[cfg(windows)]
mod engineering_pdf;
#[cfg(windows)]
mod excel;
#[cfg(windows)]
mod library;
#[cfg(windows)]
mod practice;
#[cfg(windows)]
mod procedure_archive;
#[cfg(windows)]
mod purchasing_find;
mod remote;
#[cfg(windows)]
mod sop_word;
#[cfg(all(
    windows,
    feature = "companion-service-release",
    not(feature = "detached-preview")
))]
mod update_activity;
#[cfg(windows)]
mod vault;
#[cfg(windows)]
mod webview_visibility;
mod window_placement;
use tokio::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

struct SidecarProcess {
    child: Child,
    reader: BufReader<ChildStdout>,
    writer: BufWriter<ChildStdin>,
    response_buf: String,
}

impl Drop for SidecarProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct SidecarState {
    watcher: std::sync::mpsc::Sender<data_watcher::Message>,
    process: Mutex<Option<SidecarProcess>>,
    health: Mutex<SidecarHealth>,
}

struct SidecarHealth {
    connected: bool,
    auto_restart_count: u32,
    start_attempted: bool,
}

/// Payload emitted via the `sidecar-status` Tauri event.
#[derive(Clone, Serialize, Deserialize)]
struct SidecarStatusPayload {
    /// "connected" | "disconnected" | "reconnecting" | "failed"
    status: String,
    /// Number of auto-restart attempts so far
    restart_count: u32,
}

const MAX_AUTO_RESTARTS: u32 = 3;

impl Drop for SidecarState {
    fn drop(&mut self) {
        let _ = self.watcher.send(data_watcher::Message::Shutdown);
    }
}

impl SidecarState {
    fn new(watcher: std::sync::mpsc::Sender<data_watcher::Message>) -> Self {
        Self {
            watcher,
            process: Mutex::new(None),
            health: Mutex::new(SidecarHealth {
                connected: false,
                auto_restart_count: 0,
                start_attempted: false,
            }),
        }
    }
}

fn spawn_sidecar(
    app_handle: &tauri::AppHandle,
) -> Result<(SidecarProcess, Option<ChildStderr>), String> {
    let resource_dir = app_handle
        .path()
        .resource_dir()
        .map_err(|e| format!("Failed to resolve resource dir: {}", e))?;

    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?;
    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data dir: {}", e))?;
    let db_path = app_data_dir.join("overrides.db");

    let mut cmd = if cfg!(debug_assertions) {
        let repo_root = resource_dir
            .ancestors()
            .find(|p| p.join("python").is_dir())
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| resource_dir.parent().unwrap_or(&resource_dir).to_path_buf());

        let python = if cfg!(target_os = "windows") {
            repo_root.join("python/.venv/Scripts/python.exe")
        } else {
            repo_root.join("python/.venv/bin/python")
        };
        let main_py = repo_root.join("python/book_builder/main.py");
        log::info!("DEV sidecar: {} {}", python.display(), main_py.display());

        let mut c = Command::new(&python);
        c.arg(&main_py).current_dir(&repo_root);
        c
    } else {
        let sidecar_exe = resource_dir.join("sidecar.exe");
        log::info!("RELEASE sidecar: {}", sidecar_exe.display());

        let mut c = Command::new(&sidecar_exe);
        c.current_dir(&app_data_dir);
        c
    };

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env(
            "PCMRP_DATA_PATH",
            std::env::var("PCMRP_DATA_PATH").unwrap_or_default(),
        )
        .env("OVERRIDE_DB_PATH", db_path.to_string_lossy().to_string())
        .env(
            "SNAPSHOT_DB_PATH",
            app_data_dir
                .join("snapshot.db")
                .to_string_lossy()
                .to_string(),
        );

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if !cfg!(debug_assertions) {
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn sidecar: {}", e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or("Failed to capture sidecar stdout")?;
    let stdin = child
        .stdin
        .take()
        .ok_or("Failed to capture sidecar stdin")?;
    let stderr = child.stderr.take();

    log::info!("Sidecar started (pid={})", child.id());

    Ok((
        SidecarProcess {
            child,
            reader: BufReader::new(stdout),
            writer: BufWriter::new(stdin),
            response_buf: String::with_capacity(4096),
        },
        stderr,
    ))
}

/// Spawn a background thread that reads sidecar stderr lines.
/// JSON lines with a "type" field are parsed and emitted as Tauri events.
/// Non-JSON lines (Python logging) are forwarded to the Rust logger.
fn start_stderr_reader(app_handle: tauri::AppHandle, stderr: ChildStderr) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break, // EOF — sidecar exited
                Ok(_) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    // Try to parse as JSON event
                    if trimmed.starts_with('{') {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
                            if let Some(event_type) = value.get("type").and_then(|t| t.as_str()) {
                                if event_type == "source_path" {
                                    if let Some(path) = value
                                        .get("payload")
                                        .and_then(|p| p.get("path"))
                                        .and_then(|p| p.as_str())
                                    {
                                        let state = app_handle.state::<SidecarState>();
                                        let _ = state.watcher.send(data_watcher::Message::Source(
                                            PathBuf::from(path),
                                        ));
                                    }
                                    continue;
                                }
                                let event_name = match event_type {
                                    "db_change" => "db-change",
                                    "db_status" => "db-status",
                                    _ => event_type,
                                };
                                let payload = value
                                    .get("payload")
                                    .cloned()
                                    .unwrap_or(serde_json::Value::Null);
                                let _ = app_handle.emit(event_name, payload);
                                continue;
                            }
                        }
                    }
                    // Non-JSON line — forward as log
                    log::info!("[sidecar] {}", trimmed);
                }
                Err(e) => {
                    log::warn!("Stderr read error: {}", e);
                    break;
                }
            }
        }
        log::info!("Sidecar stderr reader thread exited");
    });
}

/// Emit sidecar status event and update health state.
async fn emit_sidecar_status(app_handle: &tauri::AppHandle, state: &SidecarState, status: &str) {
    let health = state.health.lock().await;
    let payload = SidecarStatusPayload {
        status: status.to_string(),
        restart_count: health.auto_restart_count,
    };
    drop(health);
    let _ = app_handle.emit("sidecar-status", payload);
}

impl SidecarHealth {
    fn begin_start(&mut self, manual: bool) -> Result<(), String> {
        if manual {
            self.auto_restart_count = 0;
        } else if self.start_attempted {
            if self.auto_restart_count >= MAX_AUTO_RESTARTS {
                return Err("Max auto-restarts exceeded".to_string());
            }
            self.auto_restart_count += 1;
        }
        self.start_attempted = true;
        self.connected = false;
        Ok(())
    }
}

/// Every startup path holds the same process lock before checking or spawning.
/// No failed request is replayed: a write may already have reached the sidecar.
async fn start_sidecar_locked(
    app_handle: &tauri::AppHandle,
    state: &SidecarState,
    process: &mut Option<SidecarProcess>,
    manual: bool,
) -> Result<(), String> {
    if app_handle.state::<remote::RemoteState>().blocks_sidecar() {
        return Err("Local domain operations are unavailable in this service mode".into());
    }
    if process.is_some() && !manual {
        return Ok(());
    }
    let allowed = state.health.lock().await.begin_start(manual);
    if let Err(error) = allowed {
        emit_sidecar_status(app_handle, state, "failed").await;
        return Err(error);
    }
    *process = None;
    emit_sidecar_status(app_handle, state, "reconnecting").await;
    match spawn_sidecar(app_handle) {
        Ok((proc, stderr)) => {
            if let Some(se) = stderr {
                start_stderr_reader(app_handle.clone(), se);
            }
            *process = Some(proc);
            state.health.lock().await.connected = true;
            emit_sidecar_status(app_handle, state, "connected").await;
            Ok(())
        }
        Err(error) => {
            let count = state.health.lock().await.auto_restart_count;
            emit_sidecar_status(
                app_handle,
                state,
                if count >= MAX_AUTO_RESTARTS {
                    "failed"
                } else {
                    "disconnected"
                },
            )
            .await;
            log::warn!("Sidecar start failed: {}", error);
            Err(error)
        }
    }
}

async fn try_restart_sidecar(
    app_handle: &tauri::AppHandle,
    state: &SidecarState,
    is_auto: bool,
) -> Result<(), String> {
    let mut process = state.process.lock().await;
    start_sidecar_locked(app_handle, state, &mut process, !is_auto).await
}

fn encode_request(method: &str, params: &serde_json::Value) -> Result<String, serde_json::Error> {
    #[derive(Serialize)]
    struct Request<'a> {
        id: u8,
        method: &'a str,
        params: &'a serde_json::Value,
    }
    serde_json::to_string(&Request {
        id: 1,
        method,
        params,
    })
}

#[tauri::command]
async fn sidecar_call(
    method: String,
    params: serde_json::Value,
    state: State<'_, SidecarState>,
    remote: State<'_, remote::RemoteState>,
    window: tauri::Window,
    app_handle: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    // Route before taking the domain lock, so streams and reads stay independent.
    if method == "runtime.context" || method.starts_with("pilot.") || method.starts_with("service.")
    {
        let mut value = remote
            .call(&method, params, window.label(), &app_handle, &window)
            .await?;
        // The deployment config overrides Cargo's development version. Practice
        // and the service share the desktop image but have separate data owners.
        if method == "runtime.context"
            && matches!(value["mode"].as_str(), Some("service" | "practice"))
        {
            value["desktopVersion"] =
                serde_json::Value::String(app_handle.package_info().version.to_string());
            #[cfg(feature = "detached-preview")]
            if value["mode"] == "practice" {
                value["detachedPreview"] = serde_json::Value::Bool(true);
            }
        }
        return Ok(value);
    }
    if remote.blocks_sidecar() {
        return Err("Local domain operations are unavailable in this service mode".into());
    }
    let mut lock = state.process.lock().await;

    start_sidecar_locked(&app_handle, &state, &mut lock, false).await?;
    let proc = lock.as_mut().ok_or("Sidecar not running")?;
    let request_line =
        encode_request(&method, &params).map_err(|e| format!("JSON serialization error: {}", e))?;

    // Write request via BufWriter
    let write_result = proc
        .writer
        .write_all(request_line.as_bytes())
        .and_then(|_| proc.writer.write_all(b"\n"))
        .and_then(|_| proc.writer.flush());

    if let Err(e) = write_result {
        log::warn!("Sidecar write error (crash detected): {}", e);
        *lock = None;
        drop(lock);
        // Mark as disconnected and schedule auto-restart
        let mut health = state.health.lock().await;
        health.connected = false;
        drop(health);
        emit_sidecar_status(&app_handle, &state, "disconnected").await;
        schedule_auto_restart(app_handle.clone());
        return Err("Sidecar disconnected".to_string());
    }

    // Read response, reusing buffer
    proc.response_buf.clear();
    let bytes_read = proc
        .reader
        .read_line(&mut proc.response_buf)
        .map_err(|e| format!("Read error: {}", e));

    match bytes_read {
        Ok(0) => {
            log::warn!("Sidecar EOF (crash detected)");
            *lock = None;
            drop(lock);
            let mut health = state.health.lock().await;
            health.connected = false;
            drop(health);
            emit_sidecar_status(&app_handle, &state, "disconnected").await;
            schedule_auto_restart(app_handle.clone());
            return Err("Sidecar disconnected".to_string());
        }
        Err(e) => {
            log::warn!("Sidecar read error (crash detected): {}", e);
            *lock = None;
            drop(lock);
            let mut health = state.health.lock().await;
            health.connected = false;
            drop(health);
            emit_sidecar_status(&app_handle, &state, "disconnected").await;
            schedule_auto_restart(app_handle.clone());
            return Err("Sidecar disconnected".to_string());
        }
        Ok(_) => {}
    }

    let mut response: serde_json::Value = serde_json::from_str(proc.response_buf.trim())
        .map_err(|e| format!("Parse error: {} (raw: {:?})", e, proc.response_buf))?;

    // Check for error
    if let Some(error) = response.get("error") {
        let msg = error
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("Unknown sidecar error");
        return Err(msg.to_string());
    }

    // Move result out instead of cloning
    Ok(response
        .get_mut("result")
        .map(serde_json::Value::take)
        .unwrap_or(serde_json::Value::Null))
}

/// Schedule an auto-restart attempt after 5 seconds on a background task.
fn schedule_auto_restart(app_handle: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let state = app_handle.state::<SidecarState>();
        let health = state.health.lock().await;
        // Only auto-restart if still disconnected and under the limit
        if health.connected || health.auto_restart_count >= MAX_AUTO_RESTARTS {
            return;
        }
        drop(health);
        let _ = try_restart_sidecar(&app_handle, &state, true).await;
    });
}

/// Manual restart command invoked from the frontend "Restart" button.
#[tauri::command]
async fn restart_sidecar(
    state: State<'_, SidecarState>,
    app_handle: tauri::AppHandle,
) -> Result<(), String> {
    try_restart_sidecar(&app_handle, &state, false).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(
        windows,
        feature = "companion-service-release",
        not(feature = "detached-preview")
    ))]
    let _session = match update_activity::open() {
        Ok(Some(handle)) => handle,
        Ok(None) => return,
        Err(error) => {
            eprintln!("Cannot open the Companion session lock: {error}");
            return;
        }
    };
    let (watcher_tx, watcher_rx) = std::sync::mpsc::channel();
    let watcher_events = watcher_tx.clone();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "windows")]
    let builder = builder.invoke_system(include_str!("../windows-ipc.js"));
    let placement =
        tauri_plugin_window_state::Builder::default().with_state_flags(window_placement::FLAGS);
    let placement = if cfg!(feature = "companion-service-release") {
        placement.skip_initial_state("main")
    } else {
        placement
    };
    let app = builder
        .manage(SidecarState::new(watcher_tx))
        .invoke_handler(tauri::generate_handler![sidecar_call, restart_sidecar])
        .plugin(tauri_plugin_dialog::init())
        .plugin(placement.build())
        .setup(move |app| {
            if cfg!(feature = "companion-service-release") {
                window_placement::restore_main(app);
            }
            let mode = remote::Mode::requested(std::env::args_os().skip(1))
                .map_err(std::io::Error::other)?;
            #[cfg(windows)]
            if cfg!(feature = "companion-service-release") {
                app.manage(webview_visibility::MainSurface::default());
            }
            #[cfg(windows)]
            if mode == remote::Mode::Service {
                purchasing_find::install(app)?;
            }
            let app_data = app.path().app_data_dir().ok();
            let remote = remote::RemoteState::load(mode, app_data.as_deref());
            let local_domain = !remote.blocks_sidecar();
            app.manage(remote);
            // Eager sidecar spawn -- warm up Python before user interaction
            let handle = app.handle().clone();
            // Spawn in a background task to avoid blocking setup
            if local_domain {
                tauri::async_runtime::spawn(async move {
                    let state = handle.state::<SidecarState>();
                    if let Err(error) = try_restart_sidecar(&handle, &state, true).await {
                        log::warn!("Sidecar pre-warm failed: {}", error);
                        schedule_auto_restart(handle.clone());
                    }
                });
            }

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
                app.handle().plugin(tauri_plugin_mcp_bridge::init())?;
            }

            // File watcher for .dbf data directory auto-refresh
            let watcher_handle = app.handle().clone();
            if local_domain {
                std::thread::spawn(move || {
                    data_watcher::run(&watcher_rx, watcher_events, move || {
                        let _ = watcher_handle.emit("data-changed", ());
                    });
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)
                )
            {
                window_placement::sync_main_surface(window);
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(remote) = window.try_state::<remote::RemoteState>() {
                    remote.close_window(window.label());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|_handle, _event| {
        #[cfg(all(windows, feature = "detached-preview"))]
        if matches!(_event, tauri::RunEvent::Exit) {
            if let Some(remote) = _handle.try_state::<remote::RemoteState>() {
                remote.finish_practice();
            }
        }
        #[cfg(all(
            windows,
            feature = "companion-service-release",
            not(feature = "detached-preview")
        ))]
        if matches!(_event, tauri::RunEvent::Exit) {
            // The periodic task also covers an interrupted or failed handoff.
            let _ =
                update_activity::request_after_exit(&_handle.package_info().version.to_string());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    // Exercise the native asset store without starting a window, session or updater.
    // The recording build verifies the catalog and every chapter in Chromium.
    #[cfg(all(windows, feature = "companion-service-release"))]
    #[test]
    #[ignore = "requires build:companion and the Tauri custom protocol"]
    fn companion_embeds_every_offline_walkthrough_and_poster() {
        use std::collections::BTreeSet;
        use std::fs;

        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        let assets = context.assets();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist/companion-guides");
        let mut expected = BTreeSet::new();
        for entry in fs::read_dir(root).expect("build the full tutorials first") {
            let entry = entry.expect("guide entry");
            assert!(entry.file_type().expect("regular asset").is_file());
            let file = entry.file_name().into_string().expect("guide filename");
            let key = format!("/companion-guides/{file}");
            let actual = assets
                .get(&key.as_str().into())
                .unwrap_or_else(|| panic!("missing embedded {key}"));
            let recorded = fs::read(entry.path()).expect("recorded asset");
            assert!(!recorded.is_empty() && actual.as_ref() == recorded, "{key}");
            expected.insert(key);
        }
        assert!(!expected.is_empty());
        let packaged: BTreeSet<_> = assets
            .iter()
            .filter(|(path, _)| path.starts_with("/companion-guides/"))
            .map(|(path, _)| path.into_owned())
            .collect();
        assert_eq!(packaged, expected);
        for path in &packaged {
            let (base, ext) = path.rsplit_once('.').expect("guide extension");
            let other = match ext {
                "webm" => "jpg",
                "jpg" => "webm",
                _ => panic!("unexpected guide asset {path}"),
            };
            assert!(packaged.contains(&format!("{base}.{other}")), "{path}");
        }
        println!("Verified {} embedded media files", packaged.len());
    }

    #[test]
    fn request_encoding_preserves_method_and_one_line_framing() {
        let method = "quoted\" path\\ and newline\n";
        let params = serde_json::json!({"text": "line one\nline two"});
        let encoded = encode_request(method, &params).expect("encode request");
        assert_eq!(encoded.lines().count(), 1);
        let decoded: serde_json::Value = serde_json::from_str(&encoded).expect("valid JSON");
        assert_eq!(decoded["method"], method);
        assert_eq!(decoded["params"], params);
    }

    #[test]
    fn successful_spawns_do_not_reset_the_crash_budget() {
        let mut health = SidecarHealth {
            connected: false,
            auto_restart_count: 0,
            start_attempted: false,
        };
        health.begin_start(false).expect("initial startup");
        for expected in 1..=MAX_AUTO_RESTARTS {
            health.connected = true;
            health.begin_start(false).expect("retry within budget");
            assert_eq!(health.auto_restart_count, expected);
            assert!(!health.connected);
        }
        assert!(health.begin_start(false).is_err());
        health
            .begin_start(true)
            .expect("manual recovery resets budget");
        assert_eq!(health.auto_restart_count, 0);
        health
            .begin_start(false)
            .expect("automatic recovery after manual restart");
        assert_eq!(health.auto_restart_count, 1);
    }
}
