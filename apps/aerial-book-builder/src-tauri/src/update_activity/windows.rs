//! A release main window marks itself only after taking the update guard.
//! Discover matching windows on this desktop without reading any captions.
//! A marker is merely a hint. Verify the process image, interactive session
//! and exact logon independently, including when returning to a window.
use ::windows::core::{w, BOOL, PCWSTR, PWSTR};
use ::windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM};
use ::windows::Win32::Security::{
    GetTokenInformation, TokenStatistics, TOKEN_QUERY, TOKEN_STATISTICS,
};
use ::windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use ::windows::Win32::System::Threading::{
    OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

use ::windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetPropW, GetWindowThreadProcessId, IsIconic, SetForegroundWindow, SetPropW,
    ShowWindowAsync, SW_RESTORE,
};

const LIMIT: usize = 32;
const PROPERTY: PCWSTR = w!("PCMRPCompanion.Main.UpdateActivity.v1");
static MARKER: OnceLock<usize> = OnceLock::new();
static SCAN: Mutex<()> = Mutex::new(());

pub(crate) fn mark(window: HWND, practice: bool) {
    let marker = MARKER.get_or_init(|| {
        let random = Uuid::new_v4().as_u128() as usize;
        ((random | 2) & !1) | practice as usize
    });
    // SAFETY: owned Tauri window, static NUL-terminated property, non-pointer marker.
    // Failure only suppresses the optional list. Windows removes properties at teardown.
    unsafe {
        let _ = SetPropW(window, PROPERTY, Some(HANDLE(*marker as _)));
    }
}

#[derive(PartialEq, Eq)]
struct Owner {
    session: u32,
    logon: (u32, i32),
    image: Vec<u16>,
}

fn identify(process: HANDLE, session: u32) -> Option<Owner> {
    let mut image = vec![0_u16; 1024];
    let mut length = image.len() as u32;
    let mut token = HANDLE::default();
    let mut stats = TOKEN_STATISTICS::default();
    let size = std::mem::size_of::<TOKEN_STATISTICS>() as u32;
    let mut written = 0;
    // SAFETY: the live process handle is borrowed. The image and statistics
    // buffers have the supplied sizes. Close the read-only token on every path.
    unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(image.as_mut_ptr()),
            &mut length,
        )
        .ok()?;
        image.truncate(length as usize);
        OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
        let result = GetTokenInformation(
            token,
            TokenStatistics,
            Some((&mut stats as *mut TOKEN_STATISTICS).cast()),
            size,
            &mut written,
        );
        let _ = CloseHandle(token);
        result.ok()?;
    }
    let id = stats.AuthenticationId;
    (written == size && !image.is_empty() && (id.LowPart != 0 || id.HighPart != 0)).then_some(
        Owner {
            session,
            logon: (id.LowPart, id.HighPart),
            image,
        },
    )
}

fn owner(pid: u32) -> Option<Owner> {
    let mut session = 0;
    // SAFETY: native handles are opened for limited queries and closed locally.
    unsafe {
        ProcessIdToSessionId(pid, &mut session).ok()?;
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let result = identify(process, session);
        let _ = CloseHandle(process);
        result
    }
}

#[derive(Default)]
struct Candidates {
    windows: Vec<(HWND, usize)>,
}

unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
    // SAFETY: EnumWindows invokes this callback synchronously with the same
    // unique borrow for the duration of the call. No handles are dereferenced.
    unsafe {
        let marker = GetPropW(window, PROPERTY).0 as usize;
        if marker != 0 {
            let entries = &mut *(data.0 as *mut Candidates);
            if entries.windows.len() >= LIMIT {
                return BOOL(0);
            }
            entries.windows.push((window, marker));
        }
    }
    BOOL(1)
}

fn verified(window: HWND, marker: usize, expected: &Owner) -> bool {
    let mut pid = 0;
    // SAFETY: Windows validates the opaque handle; pid is a writable DWORD.
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut pid)) != 0
            && pid != 0
            && owner(pid).as_ref() == Some(expected)
            && GetPropW(window, PROPERTY).0 as usize == marker
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Focus {
    token: String,
}

pub(crate) fn query(current: isize, focus: bool, params: Value) -> Option<Value> {
    let _scan = SCAN.try_lock().ok()?;
    let current = HWND(current as _);
    let wanted = if focus {
        let value = serde_json::from_value::<Focus>(params).ok()?.token;
        if value.len() != 16 || !value.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        Some(value)
    } else if params == json!({}) {
        None
    } else {
        return None;
    };
    let me = owner(std::process::id())?;
    let mut list = Candidates::default();
    // SAFETY: list remains pinned on this stack while the callback borrows it.
    unsafe { EnumWindows(Some(visit), LPARAM((&mut list as *mut Candidates) as isize)) }.ok()?;
    if !list.windows.contains(&(current, *MARKER.get()?)) {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    let mut output = Vec::new();
    let mut selected = None;
    for (window, marker) in list.windows {
        if !verified(window, marker, &me) || !seen.insert(marker) {
            return None;
        }
        let token = format!("{marker:016x}");
        if window != current && wanted.as_ref() == Some(&token) {
            selected = Some((window, marker));
        }
        output.push(json!({
            "current": window == current,
            "mode": if marker & 1 == 1 { "practice" } else { "service" },
            "token": token
        }));
    }
    if !focus {
        return Some(Value::Array(output));
    }
    let (window, marker) = selected?;
    if !verified(window, marker, &me) {
        return None;
    }
    // SAFETY: a newly verified window from this logon, never a caller's handle.
    // Foreground policy may refuse; do not send input or try to bypass it.
    unsafe {
        if IsIconic(window).as_bool() {
            let _ = ShowWindowAsync(window, SW_RESTORE);
        }
        Some(Value::Bool(SetForegroundWindow(window).as_bool()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_different_logon_desktop_or_image_cannot_match() {
        let owner = || Owner {
            image: vec![1, 2],
            session: 7,
            logon: (1, 2),
        };
        assert!(
            owner()
                != Owner {
                    logon: (3, 2),
                    ..owner()
                }
        );
        assert!(
            owner()
                != Owner {
                    session: 8,
                    ..owner()
                }
        );
        assert!(
            owner()
                != Owner {
                    image: vec![1],
                    ..owner()
                }
        );
        assert!(serde_json::from_value::<Focus>(json!({"token":"x","hwnd":1})).is_err());
    }
}
