//! Local display information and the per-user session guard. Only the existing
//! signed scheduled updater can select, authenticate or apply an installer.
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

pub(crate) mod windows;

pub(crate) fn waiting(running: &str) -> bool {
    status(running).is_some_and(|record| record.state == CheckState::Waiting)
}

fn updates_directory() -> io::Result<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Missing Windows user profile"))?;
    Ok(PathBuf::from(local).join("PCMRPCompanion").join("Updates"))
}

fn session_lock(directory: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(3) // FILE_SHARE_READ | FILE_SHARE_WRITE admits other Companion windows.
        .open(directory.join("activity.lock"))
}

fn hidden_powershell(script: &str) -> io::Result<Command> {
    let windows = std::env::var_os("SystemRoot").ok_or_else(|| {
        io::Error::new(io::ErrorKind::NotFound, "Missing Windows system directory")
    })?;
    let directory = PathBuf::from(windows).join(r"System32\WindowsPowerShell\v1.0");
    let mut command = Command::new(directory.join("powershell.exe"));
    command
        // As in the practice worker, use the modules shipped with this shell.
        // A desktop started by pwsh can inherit incompatible versions first.
        .env("PSModulePath", directory.join("Modules"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
        ])
        .arg(script)
        .creation_flags(0x08000000); // CREATE_NO_WINDOW
    Ok(command)
}

pub(crate) fn open() -> io::Result<Option<File>> {
    let directory = updates_directory()?;
    fs::create_dir_all(&directory)?;
    match session_lock(&directory) {
        Ok(handle) => Ok(Some(handle)),
        Err(error) if matches!(error.raw_os_error(), Some(32 | 33)) => {
            // The running image must release its Windows file mapping before NSIS can replace it.
            // A separate process retains the requesting user's token even if setup fails or defers.
            hidden_powershell(include_str!("reopen-after-update.ps1"))?
                .env("PCMRP_COMPANION_REOPEN", std::env::current_exe()?)
                .env(
                    "PCMRP_COMPANION_REOPEN_PRACTICE",
                    if std::env::args_os().any(|a| a == "--utem-practice") {
                        "1"
                    } else {
                        "0"
                    },
                )
                .spawn()?;
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CheckRecord {
    installation_id: String,
    channel: String,
    state: String,
    version: String,
    observed_utc: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum CheckState {
    Unchecked,
    Waiting,
    Current,
    Installed,
    Ahead,
    Unpublished,
    Failed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateStatus {
    #[serde(skip)]
    installation_id: String,
    channel: &'static str,
    state: CheckState,
    checked_utc: Option<String>,
    target_version: Option<String>,
}

fn channel() -> Option<&'static str> {
    let value = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\PCMRPCompanion\Updates")
        .and_then(|key| key.get_value::<String, _>("Channel"));
    match value.as_deref() {
        Ok("candidate") => Some("candidate"),
        Ok("stable") => Some("stable"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Some("stable"),
        _ => None,
    }
}

fn read_small(path: &Path, limit: u64) -> Option<String> {
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    let bytes = File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_string(&mut text)
        .ok()?;
    (bytes as u64 <= limit).then_some(text)
}

// Match the publisher's three canonical decimal components, including 1.10 > 1.9.
fn release_version(value: &str) -> Option<[u16; 3]> {
    let mut parts = value.split('.');
    let mut result = [0; 3];
    for number in &mut result {
        let digits = parts.next()?;
        *number = digits.parse().ok()?;
        if *number > 9999 || number.to_string() != digits {
            return None;
        }
    }
    parts.next().is_none().then_some(result)
}

fn utc_stamp(value: &str) -> bool {
    let mask = b"####-##-##T##:##:##.#######Z";
    value.len() == mask.len()
        && value.bytes().zip(mask).all(|(actual, &expected)| {
            if expected == b'#' {
                actual.is_ascii_digit()
            } else {
                actual == expected
            }
        })
        // The Windows round-trip format and the desktop Date parser have no
        // leap-second representation. The parser checks the calendar too.
        && &value[17..19] != "60"
        && OffsetDateTime::parse(value, &Rfc3339).is_ok()
}

fn parse_status(id: &str, channel: &'static str, running: &str, contents: &str) -> UpdateStatus {
    let mut status = UpdateStatus {
        installation_id: id.to_owned(),
        channel,
        state: CheckState::Unchecked,
        checked_utc: None,
        target_version: None,
    };
    let (Ok(record), Some(here)) = (
        serde_json::from_str::<CheckRecord>(contents),
        release_version(running),
    ) else {
        return status;
    };
    if record.installation_id != id || record.channel != channel || !utc_stamp(&record.observed_utc)
    {
        return status;
    }
    status.state = match record.state.as_str() {
        "Downloaded; waiting for Companion to close"
            if release_version(&record.version).is_some_and(|version| version >= here) =>
        {
            status.target_version = Some(record.version);
            CheckState::Waiting
        }
        "Current" if record.version == running => CheckState::Current,
        "Installed" if record.version == running => CheckState::Installed,
        "Newer version already installed" if record.version == running => CheckState::Ahead,
        "No published release" if record.version.is_empty() => CheckState::Unpublished,
        "Update check failed" if record.version.is_empty() => CheckState::Failed,
        _ => return status,
    };
    status.checked_utc = Some(record.observed_utc);
    status
}

fn read_status(directory: &Path, channel: &'static str, running: &str) -> Option<UpdateStatus> {
    let id = read_small(&directory.join("installation.id"), 32)?;
    if id.len() != 32 || !id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let record = read_small(&directory.join("status.json"), 4096).unwrap_or_default();
    Some(parse_status(&id, channel, running, &record))
}

pub(crate) fn status(running: &str) -> Option<UpdateStatus> {
    read_status(&updates_directory().ok()?, channel()?, running)
}

/// The Windows event loop terminates the process without running destructors.
/// Only a pending download needs a short-lived helper to wait for this image
/// to exit. The regular user task remains the fallback for crashes and races.
pub(crate) fn request_after_exit(running: &str) -> io::Result<()> {
    let (Some(host), Some(worker)) = (
        option_env!("PCMRP_RELEASE_HOST_HASH"),
        option_env!("PCMRP_RELEASE_WORKER_HASH"),
    ) else {
        // Local development builds have no enrolled, signed update resources.
        return Ok(());
    };
    let Some(check) = status(running).filter(|check| check.state == CheckState::Waiting) else {
        return Ok(());
    };
    let exe = std::env::current_exe()?;
    if exe.file_name().and_then(|s| s.to_str()) == Some("PCMRP-Companion.exe") {
        hidden_powershell(include_str!("request-after-exit.ps1"))?
            .env("PCMRP_EXIT_PID", std::process::id().to_string())
            .env("PCMRP_EXIT_EXE", exe)
            .env("PCMRP_EXIT_INSTALLATION", check.installation_id)
            .env("PCMRP_EXIT_HOST_HASH", host)
            .env("PCMRP_EXIT_WORKER_HASH", worker)
            .spawn()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const GENERATION: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const NOW: &str = "2026-12-14T04:21:00.0000000Z";

    #[test]
    fn update_helpers_use_their_own_windows_powershell_modules() -> io::Result<()> {
        // Probe an in-memory file through the actual hidden process. No paths,
        // registry, release feed or real task are involved.
        let mut probe = hidden_powershell(
            r#"$ErrorActionPreference = 'Stop'
            $data = [IO.MemoryStream]::new([Text.Encoding]::ASCII.GetBytes('abc'))
            try { (Get-FileHash -InputStream $data -Algorithm SHA256).Hash }
            finally { $data.Dispose() }
            $null = Get-Command Start-Process -ErrorAction Stop"#,
        )?;
        let result = probe.output()?;
        assert!(
            result.status.success(),
            "Windows update helper probe failed"
        );
        assert_eq!(
            String::from_utf8_lossy(&result.stdout).trim(),
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"
        );
        // Keep this regression detectable when the test runner happens to
        // have only Windows PowerShell modules on its own search path.
        let modules = Path::new(probe.get_program()).with_file_name("Modules");
        assert!(probe.get_envs().any(|(key, value)| {
            key.to_string_lossy().eq_ignore_ascii_case("PSModulePath")
                && value == Some(modules.as_os_str())
        }));
        Ok(())
    }

    fn record() -> serde_json::Value {
        json!({
            "installationId": GENERATION,
            "channel":"candidate",
            "observedUtc":NOW,
            "state":"Downloaded; waiting for Companion to close",
            "version":"1.10.3",
        })
    }

    fn inspect(value: &serde_json::Value) -> serde_json::Value {
        let status = parse_status(GENERATION, "candidate", "1.9.4", &value.to_string());
        json!(status)
    }

    #[test]
    fn waiting_is_display_only_and_contains_no_installation_identity() {
        assert_eq!(
            inspect(&record()),
            json!({"channel":"candidate","state":"waiting","checkedUtc":NOW,"targetVersion":"1.10.3"})
        );
        let mut resume = record();
        resume["version"] = json!("1.9.4");
        assert_eq!(inspect(&resume)["state"], "waiting");
    }

    #[test]
    fn calendar_time_is_required_to_request_a_check() {
        let mut input = record();
        for date in [
            "2026-02-31T04:21:00.0000000Z",
            "2026-02-29T04:21:00.0000000Z",
            "2026-13-01T00:00:00.0000000Z",
            "2026-01-01T24:00:00.0000000Z",
            "2026-01-01T00:60:00.0000000Z",
            "2026-06-30T23:59:60.0000000Z",
        ] {
            input["observedUtc"] = json!(date);
            assert_eq!(inspect(&input)["state"], "unchecked", "{date}");
        }
        input["observedUtc"] = json!("2028-02-29T23:59:59.9999999Z");
        assert_eq!(inspect(&input)["state"], "waiting");
    }

    #[test]
    fn unknown_or_stale_results_cannot_trigger_a_check_or_expose_diagnostics() {
        for (key, value) in [
            ("channel", "stable"),
            ("installationId", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
            ("state", "Update check failed. A private directory"),
            ("version", "1.9.2"),
            ("version", "1.9.05"),
            ("version", "junk"),
            ("version", "10.0.0-rc"),
            ("observedUtc", "untrusted message"),
            ("unrecognized", "value"),
        ] {
            let mut input = record();
            input[key] = json!(value);
            assert_eq!(
                inspect(&input),
                json!({"channel":"candidate","state":"unchecked","checkedUtc":null,"targetVersion":null}),
                "{key} {value}"
            );
        }
    }

    #[test]
    fn only_an_actual_download_reports_a_pending_version() {
        for (message, state, version) in [
            ("Newer version already installed", "ahead", "1.9.4"),
            ("Current", "current", "1.9.4"),
            ("Installed", "installed", "1.9.4"),
            ("No published release", "unpublished", ""),
            ("Update check failed", "failed", ""),
            ("Installed", "unchecked", "1.9.3"),
            ("Current", "unchecked", "1.9.5"),
        ] {
            let mut input = record();
            input["state"] = json!(message);
            input["version"] = json!(version);
            let result = inspect(&input);
            assert_eq!(result["state"], state);
            assert_eq!(result["targetVersion"], serde_json::Value::Null);
        }
    }

    #[test]
    fn local_activity_lock_and_bounded_files_guard_the_handoff() -> io::Result<()> {
        let directory = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&directory)?;
        let guard = directory.join("activity.lock");
        let one = session_lock(&directory)?;
        let two = session_lock(&directory)?;
        let exclusive = || OpenOptions::new().write(true).share_mode(0).open(&guard);
        assert!(exclusive().is_err());
        drop(one);
        assert!(exclusive().is_err());
        drop(two);
        let install = exclusive()?;
        assert!(session_lock(&directory).is_err());
        drop(install);
        let marker = directory.join("installation.id");
        let status = directory.join("status.json");
        fs::write(&marker, GENERATION)?;
        fs::write(&status, record().to_string())?;
        let inspect = || read_status(&directory, "candidate", "1.9.4").map(|s| s.state);
        assert_eq!(inspect(), Some(CheckState::Waiting));
        fs::write(&status, " ".repeat(4096) + &record().to_string())?;
        assert_eq!(inspect(), Some(CheckState::Unchecked));
        fs::write(&status, "{")?;
        assert_eq!(inspect(), Some(CheckState::Unchecked));
        fs::write(&marker, "removed")?;
        assert_eq!(inspect(), None);
        for item in [marker, guard, status] {
            fs::remove_file(item)?;
        }
        fs::remove_dir(directory)
    }
}
