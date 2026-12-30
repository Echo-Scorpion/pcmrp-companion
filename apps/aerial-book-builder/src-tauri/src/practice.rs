//! The practice launcher can reach one signed private child via inherited pipes.
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::{fs::MetadataExt, fs::OpenOptionsExt, process::CommandExt};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

mod job;

const NO_WINDOW: u32 = 0x08000000;
// A retained original drawing may be 64 MiB, transported as padded base64.
const DRAWING_REPLY_LIMIT: usize = 90 * 1024 * 1024;
const REPLY_LIMIT: usize = 24 * 1024 * 1024;
const AUTHENTICODE: &str =
    include_str!("../../../../scripts/release/companion/ReleaseAuthenticode.ps1");
const CHECK: &str = r#"
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
function Get-CompanionCertificatePin($Certificate) {
    $sha=[Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($Certificate.RawData)).Replace('-','') }
    finally { $sha.Dispose() }
}
$self=(Get-AuthenticodeSignature -LiteralPath $env:COMPANION_PRACTICE_PARENT).SignerCertificate
if (-not $self) { exit 1 }
$pin=Get-CompanionCertificatePin $self
Assert-CompanionAuthenticode $env:COMPANION_PRACTICE_PARENT $pin
Assert-CompanionAuthenticode $env:COMPANION_PRACTICE_CHILD $pin
"#;

#[derive(Default, Clone)]
pub(crate) struct Practice {
    worker: Arc<Mutex<Option<Worker>>>,
    closed: Arc<AtomicBool>,
}

struct Worker {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    job: Option<job::DocumentJob>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl Worker {
    fn shutdown(&mut self) {
        self.shutdown_until(std::time::Instant::now() + std::time::Duration::from_secs(45));
    }

    fn shutdown_until(&mut self, deadline: std::time::Instant) {
        // EOF lets the signed worker close its session, document coordinator
        // and database pool. Fall back only for our own unresponsive child.
        if self.input.take().is_none() {
            return;
        }
        // Refresh drainage (3 s), document cleanup and coordinator join
        // (15 s each), plus the DB pools and one-file bootstrap teardown.
        while std::time::Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Err(_) => break,
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            }
        }
        // Closing the owned job also covers the inner Python process.
        drop(self.job.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn local(path: &Path) -> Result<(), String> {
    let system = std::env::var_os("SystemDrive").ok_or("Missing system drive")?;
    let root = PathBuf::from(system).join("\\");
    if !path.starts_with(root)
        || !path.is_absolute()
        || path.components().any(|x| matches!(x, Component::ParentDir))
    {
        return Err("Practice requires its local Windows profile".into());
    }
    for parent in path.ancestors() {
        if fs::symlink_metadata(parent)
            .map_err(|_| "Practice is not installed")?
            .file_attributes()
            & 0x0400
            != 0
        {
            return Err("The practice directory is redirected".into());
        }
    }
    Ok(())
}

fn verify_preview_image(exe: &Path, installed: &Path) -> Result<(), String> {
    // Check both paths before resolution so traversal or a reparse point
    // cannot alias the enrolled location. Let Windows resolve actual casing.
    local(exe)?;
    local(installed)?;
    let actual = fs::canonicalize(exe).map_err(|_| "Cannot resolve the running preview")?;
    let expected =
        fs::canonicalize(installed).map_err(|_| "Cannot resolve the installed preview")?;
    if actual != expected {
        return Err("Open the installed detached preview on this computer.".into());
    }
    Ok(())
}

#[cfg(test)]
mod preview_location_tests {
    use super::{fs, verify_preview_image};

    #[test]
    fn closing_practice_allows_the_worker_to_finish_before_exit() {
        use super::{BufReader, Command, CommandExt, Stdio, Worker, NO_WINDOW};
        use std::io::Read;
        // Run just this test in a child to simulate the signed worker's EOF
        // loop. No company data, database service or installed worker is used.
        const CHILD: &str = "COMPANION_PRACTICE_EOF_TEST";
        if std::env::var_os(CHILD).is_some() {
            let mut buffer = Vec::new();
            std::io::stdin().read_to_end(&mut buffer).unwrap();
            assert!(buffer.is_empty());
            println!("closed cleanly");
            return;
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "practice::preview_location_tests::closing_practice_allows_the_worker_to_finish_before_exit",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(NO_WINDOW)
            .spawn()
            .unwrap();
        let mut worker = Worker {
            input: child.stdin.take(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            job: None,
        };
        worker.shutdown();
        assert!(worker.child.wait().unwrap().success());
        let mut result = String::new();
        worker.output.read_to_string(&mut result).unwrap();
        assert!(result.contains("closed cleanly"));
        worker.shutdown();
    }

    #[test]
    fn closing_a_practice_window_prevents_a_late_read_reopening_its_worker() {
        let practice = super::Practice::default();
        let other = practice.clone();
        let in_flight = practice.worker.lock().unwrap();
        practice.close();
        assert!(other.closed.load(std::sync::atomic::Ordering::Acquire));
        assert!(in_flight.is_none());
        drop(in_flight);
        other.close();
        assert!(practice.worker.lock().unwrap().is_none());
    }

    #[test]
    fn launcher_without_documents_identifies_itself_to_the_worker() {
        let mut command = std::process::Command::new("never-launched");
        command.env("COMPANION_PRACTICE_JOB", "inherited");
        assert!(super::job::DocumentJob::prepare(&mut command, false)
            .unwrap()
            .is_none());
        let marker = command
            .get_envs()
            .find(|(key, _)| *key == "COMPANION_PRACTICE_JOB")
            .and_then(|(_, value)| value)
            .and_then(|s| s.to_str());
        assert_eq!(marker, Some("without-documents"));
    }

    #[test]
    fn exit_waits_for_admitted_work_but_keeps_a_deadline() {
        use std::time::Duration;
        let desktop = super::Practice::default();
        let copy = desktop.clone();
        let admitted = desktop.worker.lock().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let closing = std::thread::spawn(move || {
            copy.finish_closing(Duration::from_secs(3));
            tx.send(()).unwrap();
        });
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !desktop.closed.load(std::sync::atomic::Ordering::Acquire) {
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
        assert_eq!(
            rx.recv_timeout(Duration::from_millis(50)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        );
        drop(admitted);
        rx.recv_timeout(Duration::from_secs(1)).unwrap();
        closing.join().unwrap();
        let _stalled = desktop.worker.lock().unwrap();
        let now = std::time::Instant::now();
        desktop.finish_closing(Duration::from_millis(25));
        assert!(now.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_close_just_before_admission_drains_an_existing_worker() {
        use super::{BufReader, Command, CommandExt, Stdio, Worker, NO_WINDOW};
        let practice = super::Practice::default();
        let mut active = practice.worker.lock().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg("practice::preview_location_tests::closing_practice_allows_the_worker_to_finish_before_exit")
            .env("COMPANION_PRACTICE_EOF_TEST", "1")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .creation_flags(NO_WINDOW).spawn().unwrap();
        *active = Some(Worker {
            input: child.stdin.take(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            job: None,
        });
        practice.close();
        assert!(practice.check_open(&mut active).is_err());
        assert!(active.is_none());
    }

    #[test]
    fn document_job_closes_only_the_owned_child_and_its_descendants() {
        use super::{Command, CommandExt, Stdio, NO_WINDOW};
        use std::io::Read;
        const ROLE: &str = "COMPANION_PRACTICE_TREE_TEST";
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact",
            "practice::preview_location_tests::document_job_closes_only_the_owned_child_and_its_descendants",
            "--nocapture",
        ]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(NO_WINDOW);
        if let Some(role) = std::env::var_os(ROLE) {
            // Our parent signals only after assigning the process to the job.
            let mut one = [0; 1];
            std::io::stdin().read_exact(&mut one).unwrap();
            if role == "nested" {
                println!("nested ready");
                std::thread::sleep(std::time::Duration::from_secs(12));
                println!("nested finished");
                return;
            }
            let mut nested = command
                .env(ROLE, "nested")
                .stdout(Stdio::inherit())
                .spawn()
                .unwrap();
            std::io::Write::write_all(nested.stdin.as_mut().unwrap(), b"x").unwrap();
            let _ = nested.wait();
            return;
        }
        let job = super::job::DocumentJob::prepare(&mut command, true)
            .unwrap()
            .unwrap();
        let mut child = command.env(ROLE, "wrapper").spawn().unwrap();
        job.attach(&child).unwrap();
        std::io::Write::write_all(child.stdin.as_mut().unwrap(), b"x").unwrap();
        let mut output = std::io::BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        while !line.contains("nested ready") {
            assert_ne!(
                std::io::BufRead::read_line(&mut output, &mut line).unwrap(),
                0
            );
        }
        assert!(child.try_wait().unwrap().is_none());
        let start = std::time::Instant::now();
        drop(job);
        // Windows can report exit code zero on job closure. The wrapper
        // must exit and the inherited pipe must close before the sleeper
        // can finish. Reaping only the wrapper would keep the pipe open.
        child.wait().unwrap();
        let mut remaining = String::new();
        output.read_to_string(&mut remaining).unwrap();
        assert!(!remaining.contains("nested finished"));
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn preview_accepts_windows_case_changes_only_for_the_installed_image() {
        // Windows may report all-lowercase components even when the signed
        // file and its containing folder were created with mixed case.
        let root = std::env::temp_dir().join(format!("Companion-Preview-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let installed = root.join("PCMRP-Companion.exe");
        let other = root.join("another.exe");
        fs::write(&installed, b"sample").unwrap();
        fs::write(&other, b"sample").unwrap();
        let alias = std::env::temp_dir()
            .join(format!("companion-preview-{}", std::process::id()))
            .join("pcmrp-companion.exe");
        let exact = verify_preview_image(&installed, &installed);
        let from_shell = verify_preview_image(&alias, &installed);
        let wrong = verify_preview_image(&other, &installed);
        let traversal = verify_preview_image(
            &root
                .join("..")
                .join(root.file_name().unwrap())
                .join("PCMRP-Companion.exe"),
            &installed,
        );
        fs::remove_file(&installed).unwrap();
        fs::remove_file(&other).unwrap();
        fs::remove_dir(&root).unwrap();
        assert!(exact.is_ok(), "The enrolled file must work");
        assert!(
            from_shell.is_ok(),
            "Windows launch changed filename case: {from_shell:?}"
        );
        assert!(wrong.is_err(), "A different image must stay blocked");
        assert!(
            traversal.is_err(),
            "Do not normalize away directory traversal"
        );
        assert!(verify_preview_image(&installed, &installed).is_err());
    }
}

fn practice_home() -> Result<PathBuf, String> {
    let profile =
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Missing local Windows profile")?);
    if cfg!(feature = "detached-preview") {
        let preview = profile.join(r"PCMRPCompanion\Rehearsals\Companion-Preview");
        let exe = std::env::current_exe().map_err(|_| "Cannot locate the detached preview")?;
        verify_preview_image(&exe, &preview.join("PCMRP-Companion.exe"))?;
        return Ok(preview.join("Home"));
    }
    Ok(profile)
}

fn installed_path() -> Result<PathBuf, String> {
    let directory =
        practice_home()?.join(r"PCMRPCompanion\Rehearsals\engineering-bom-970p\walkthrough");
    let exe = directory.join("CompanionPractice.exe");
    local(&exe)?;
    Ok(exe)
}

pub(crate) fn available() -> bool {
    installed_path().is_ok()
}

pub(crate) fn launch() -> Result<(), String> {
    installed_path()?;
    let exe = std::env::current_exe().map_err(|_| "Cannot find the installed Companion")?;
    Command::new(&exe)
        .arg("--utem-practice")
        .current_dir(exe.parent().ok_or("Missing Companion directory")?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Could not open UTEM-Practice")?;
    Ok(())
}

impl Worker {
    fn open() -> Result<Self, String> {
        let exe = installed_path()?;
        let directory = exe.parent().ok_or("Missing practice directory")?;
        // Permit image reads, deny replacement or mutation through signing and launch.
        let _locked = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&exe)
            .map_err(|_| "Cannot open the installed practice worker")?;
        let powershell = PathBuf::from(
            std::env::var_os("SystemRoot").ok_or("Missing Windows system directory")?,
        )
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let status = Command::new(&powershell)
            .env(
                "PSModulePath",
                powershell
                    .parent()
                    .ok_or("Missing Windows PowerShell")?
                    .join("Modules"),
            )
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!("{AUTHENTICODE}\n{CHECK}"),
            ])
            .env(
                "COMPANION_PRACTICE_PARENT",
                std::env::current_exe().map_err(|_| "Unknown practice launcher")?,
            )
            .env("COMPANION_PRACTICE_CHILD", &exe)
            .current_dir(&directory)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(NO_WINDOW)
            .status()
            .map_err(|_| "Cannot verify the practice publisher")?;
        if !status.success() {
            return Err("The installed practice worker publisher could not be verified".into());
        }
        let mut command = Command::new(&exe);
        let documents = cfg!(feature = "detached-preview")
            && directory
                .join("backend/practice-documents.json")
                .try_exists()
                .map_err(|_| "Cannot check practice document enrollment")?;
        let job = job::DocumentJob::prepare(&mut command, documents)?;
        let mut child = command
            .env("LOCALAPPDATA", practice_home()?)
            .current_dir(directory)
            .env_remove("PCMRP_DATA_PATH")
            .env_remove("PYTHONPATH")
            .env_remove("PYTHONHOME")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(NO_WINDOW)
            .spawn()
            .map_err(|_| "Cannot launch the signed practice worker")?;
        if let Some(owner) = &job {
            if let Err(error) = owner.attach(&child) {
                drop(child.stdin.take());
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        }
        let input = child.stdin.take().ok_or("Missing practice request pipe")?;
        let output = BufReader::new(child.stdout.take().ok_or("Missing practice reply pipe")?);
        Ok(Self {
            child,
            input: Some(input),
            output,
            job,
        })
    }

    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let message = serde_json::to_vec(&serde_json::json!({"method":method,"params":params}))
            .map_err(|_| "Invalid practice request")?;
        if message.len() > 2 * 1024 * 1024 {
            return Err("Practice request is too large".into());
        }
        let input = self.input.as_mut().ok_or("Practice session is closed")?;
        input
            .write_all(&message)
            .and_then(|_| input.write_all(b"\n"))
            .and_then(|_| input.flush())
            .map_err(|_| "The practice worker disconnected")?;
        let limit = if method == "service.drawing.preview" {
            DRAWING_REPLY_LIMIT
        } else {
            REPLY_LIMIT
        };
        let mut reply = Vec::new();
        self.output
            .by_ref()
            .take(limit as u64 + 1)
            .read_until(b'\n', &mut reply)
            .map_err(|_| "Cannot read the practice response")?;
        if reply.last() != Some(&b'\n') || reply.len() > limit {
            return Err("Incomplete practice response".into());
        }
        let mut response: Value =
            serde_json::from_slice(&reply).map_err(|_| "Invalid practice response")?;
        if let Some(error) = response["error"].as_str() {
            return Err(error.to_owned());
        }
        response
            .get_mut("result")
            .map(Value::take)
            .ok_or_else(|| "Missing practice result".into())
    }
}

impl Practice {
    fn check_open(&self, active: &mut Option<Worker>) -> Result<(), String> {
        if self.closed.load(Ordering::Acquire) {
            *active = None;
            return Err("Practice session is closed".into());
        }
        Ok(())
    }

    // The main window may have been destroyed during a blocking request.
    // At process exit, wait for that owner to drop its pipes and job, or
    // stop at the deadline so a stalled child cannot strand the desktop.
    #[cfg(any(feature = "detached-preview", test))]
    pub(crate) fn finish_closing(&self, timeout: std::time::Duration) {
        self.closed.store(true, Ordering::Release);
        let until = std::time::Instant::now() + timeout;
        loop {
            let mut active = match self.worker.try_lock() {
                Ok(guard) => guard,
                Err(std::sync::TryLockError::Poisoned(error)) => error.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    let left = until.saturating_duration_since(std::time::Instant::now());
                    if left.is_zero() {
                        return;
                    }
                    std::thread::sleep(left.min(std::time::Duration::from_millis(25)));
                    continue;
                }
            };
            if let Some(mut worker) = active.take() {
                worker.shutdown_until(until);
            }
            return;
        }
    }

    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        // Do not block the desktop on a live request. Its owner will release
        // the worker as soon as it has received the final reply.
        if let Ok(mut active) = self.worker.try_lock() {
            // Keep the lock until shutdown finishes. The final exit hook
            // must also wait for cleanup already in progress.
            *active = None;
        }
    }

    pub(crate) async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        if method == "service.stream.read" {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        let this = self.clone();
        let method = method.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            let mut session = this
                .worker
                .lock()
                .map_err(|_| "Practice session is unavailable")?;
            this.check_open(&mut session)?;
            if session.is_none() {
                *session = Some(Worker::open()?);
            }
            this.check_open(&mut session)?;
            let w = session.as_mut().ok_or("Missing practice worker")?;
            let result = w.call(&method, params);
            // A later request can restart a dead worker. Never replay a write.
            if this.closed.load(Ordering::Acquire)
                || (result.is_err() && !matches!(w.child.try_wait(), Ok(None)))
            {
                *session = None;
            }
            drop(session);
            // Cover a close racing the last check while the lock was held.
            if this.closed.load(Ordering::Acquire) {
                this.close();
            }
            result
        })
        .await
        .map_err(|_| "Practice session stopped")?
    }
}
