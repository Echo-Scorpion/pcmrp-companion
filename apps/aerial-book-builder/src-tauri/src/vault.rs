//! Local read-only metadata bridge. Never relay a Vault call through the shared
//! service. Connect to the user's Vault Explorer or one private signed reader.
#[path = "vault_reader.rs"]
mod reader;
use serde_json::{json, Value};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
};

type Result<T> = std::result::Result<T, &'static str>;

fn token(value: Option<&Value>) -> bool {
    matches!(value.and_then(Value::as_str),Some(s) if s.len()==32 && s.bytes().all(|b| b.is_ascii_digit() || matches!(b,b'a'..=b'f')))
}

fn positive_id(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|s| {
        s.len() <= 19
            && s.parse::<i64>()
                .is_ok_and(|id| id > 0 && id.to_string() == s)
    })
}

fn valid(input: &Value) -> bool {
    let Some(object) = input.as_object() else {
        return false;
    };
    let action = input.get("action").and_then(Value::as_str);
    if action == Some("connect") {
        return object.len() == 1;
    }
    if matches!(action, Some("connect_direct" | "cancel_direct")) {
        return object.len() == 2 && token(input.get("attempt"));
    }
    if !token(input.get("session")) {
        return false;
    }
    match action {
        Some("check" | "disconnect") => object.len() == 2,
        Some("folder" | "versions") if object.len() == 3 => positive_id(input.get("id")),
        Some("versions") if object.len() == 4 => {
            positive_id(input.get("id")) && positive_id(input.get("iteration"))
        }
        Some("file_detail" | "item_detail") => {
            let section = input.get("section").and_then(Value::as_str);
            let fields = match input.get("view") {
                None => 4,
                Some(view)
                    if action == Some("item_detail")
                        && matches!(section, Some("uses" | "parents"))
                        && matches!(view.as_str(), Some("current" | "saved")) =>
                {
                    5
                }
                _ => return false,
            };
            let shape = match input.get("cursor") {
                Some(cursor) => object.len() == fields + 1 && token(Some(cursor)),
                None => object.len() == fields,
            };
            let permitted = match section {
                Some("uses" | "parents" | "properties") => true,
                Some("items") => action == Some("file_detail"),
                Some("files" | "versions") => action == Some("item_detail"),
                _ => false,
            };
            shape && permitted && positive_id(input.get("id"))
        }
        Some("more") => object.len() == 3 && token(input.get("cursor")),
        Some("search" | "item_search") if object.len() == 3 => {
            input.get("text").and_then(Value::as_str).is_some_and(|s| {
                let terms = s
                    .split('&')
                    .filter(|v| !v.trim_matches([' ', '*']).is_empty())
                    .count();
                (1..=8).contains(&terms)
                    && s.encode_utf16().count() <= 120
                    && !s.chars().any(char::is_control)
            })
        }
        _ => false,
    }
}

fn reply_size(length: u32) -> Result<usize> {
    if (1..=2_097_152).contains(&length) {
        Ok(length as usize)
    } else {
        Err("unavailable")
    }
}

fn autodesk_client(directory: &Path, actual: &str) -> bool {
    ["Connectivity.VaultPro.exe", "Connectivity.Vault.exe"]
        .iter()
        .any(|file| {
            directory
                .join(r"Autodesk\Vault Client 2027\Explorer")
                .join(file)
                .to_string_lossy()
                .eq_ignore_ascii_case(actual)
        })
}

fn session_id(pid: u32) -> Result<u32> {
    let mut session = 0;
    // SAFETY: ProcessIdToSessionId writes one DWORD through the supplied reference.
    unsafe { ProcessIdToSessionId(pid, &mut session) }.map_err(|_| "unavailable")?;
    Ok(session)
}

fn verify_server(pipe: &NamedPipeClient, session: u32, reader: Option<u32>) -> Result<()> {
    let mut pid = 0;
    // SAFETY: the connected pipe remains borrowed throughout the handle query.
    unsafe { GetNamedPipeServerProcessId(HANDLE(pipe.as_raw_handle()), &mut pid) }
        .map_err(|_| "unavailable")?;
    if pid == 0 || session_id(pid)? != session {
        return Err("unavailable");
    }
    // A child process handle is retained until its response has been consumed.
    // Never allow a direct request to fall back to a different desktop process.
    if let Some(expected) = reader {
        return if pid == expected {
            Ok(())
        } else {
            Err("unverified")
        };
    }
    // SAFETY: read only the process image. The fixed buffer and length are valid
    // until the call completes. The new process handle is closed on every path.
    let mut image = [0u16; 1024];
    let mut len = image.len() as u32;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
            .map_err(|_| "unavailable")?;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(image.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result.map_err(|_| "unavailable")?;
    }
    let name = String::from_utf16(&image[..len as usize]).map_err(|_| "unavailable")?;
    let installed = std::env::var_os("ProgramW6432")
        .or_else(|| std::env::var_os("ProgramFiles"))
        .ok_or("missing")?;
    if !autodesk_client(Path::new(&installed), &name) {
        return Err("unavailable");
    }
    Ok(())
}

async fn exchange(request: &[u8], reader: Option<u32>, opening: bool) -> Result<Value> {
    let session = session_id(std::process::id())?;
    let name = match reader {
        Some(pid) => format!(r"\\.\pipe\UTEM.Companion.Vault.Direct.1.{session}.{pid}"),
        None => format!(r"\\.\pipe\UTEM.Companion.Vault.1.{session}"),
    };
    // Allow the endpoint to identify us without allowing impersonation.
    const SECURITY_IDENTIFICATION: u32 = 0x10000;
    let mut attempts = 0;
    let retries = if opening && reader.is_some() { 250 } else { 5 };
    let mut pipe = loop {
        match ClientOptions::new()
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(&name)
        {
            Ok(p) => break p,
            Err(e) if matches!(e.raw_os_error(), Some(231 | 2)) && attempts < retries => {
                attempts += 1;
                tokio::time::sleep(Duration::from_millis(65)).await;
            }
            Err(e) if e.raw_os_error() == Some(2) => return Err("closed"),
            Err(_) => return Err("unavailable"),
        }
    };
    verify_server(&pipe, session, reader)?;
    pipe.write_u32_le(request.len() as u32)
        .await
        .map_err(|_| "closed")?;
    pipe.write_all(request).await.map_err(|_| "closed")?;
    let count = reply_size(pipe.read_u32_le().await.map_err(|_| "closed")?)?;
    let mut data = vec![0; count];
    pipe.read_exact(&mut data).await.map_err(|_| "closed")?;
    serde_json::from_slice(&data).map_err(|_| "unavailable")
}

pub(crate) async fn read(params: Value) -> std::result::Result<Value, String> {
    if !valid(&params) {
        return Err("Invalid Vault browser request".into());
    }
    let request = serde_json::to_vec(&params).map_err(|_| "Invalid Vault browser request")?;
    if request.len() > 2048 {
        return Err("Invalid Vault browser request".into());
    }
    let seconds = match params["action"].as_str() {
        Some("connect_direct") => 180,
        Some("connect") => 90,
        _ => 25,
    };
    let result = tokio::time::timeout(
        Duration::from_secs(seconds),
        reader::dispatch(&params, &request),
    )
    .await;
    Ok(match result {
        Ok(Ok(value)) => value,
        Ok(Err(reason)) => json!({"status":reason}),
        Err(_) => json!({"status":"timeout"}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn vault_allows_only_typed_metadata_reads() {
        let session = "023456789abcdef00123456789abcdef";
        for value in [
            json!({"action":"connect"}),
            json!({"action":"connect_direct","attempt":session}),
            json!({"action":"cancel_direct","attempt":session}),
            json!({"action":"file_detail","session":session,"id":"51","section":"items"}),
            json!({"action":"item_detail","session":session,"id":"9223372036854775807","section":"files","cursor":session}),
            json!({"action":"item_detail","session":session,"id":"17","section":"versions"}),
            json!({"action":"item_detail","session":session,"id":"14","section":"uses","view":"current"}),
            json!({"action":"item_detail","session":session,"id":"18","section":"parents","view":"saved","cursor":session}),
            json!({"action":"file_detail","session":session,"id":"12","section":"parents"}),
            json!({"action":"item_search","session":session,"text":"*valve* & *cab*"}),
            json!({"action":"disconnect","session":session}),
            json!({"action":"check","session":session}),
            json!({"action":"folder","session":session,"id":"9007199254740993"}),
            json!({"action":"versions","session":session,"id":"77"}),
            json!({"action":"versions","session":session,"id":"77","iteration":"901"}),
            json!({"action":"more","session":session,"cursor":session}),
            json!({"action":"search","session":session,"text":"*valve* & *cab*"}),
        ] {
            assert!(valid(&value));
        }
        for value in [
            json!({"action":"search","session":session,"text":"* & *"}),
            json!({"action":"search","session":session,"text":"s".repeat(121)}),
            json!({"action":"search","session":session,"text":"a\nb"}),
            json!({"action":"connect","server":"elsewhere"}),
            json!({"action":"connect_direct","server":"elsewhere"}),
            json!({"action":"connect_direct","password":"unexpected"}),
            json!({"action":"connect_direct"}),
            json!({"action":"connect_direct","attempt":session,"server":"elsewhere"}),
            json!({"action":"cancel_direct","attempt":"no"}),
            json!({"action":"cancel_direct","session":session}),
            json!({"action":"versions","session":session,"id":"77","iteration":"0901"}),
            json!({"action":"folder","session":session,"id":"77","iteration":"901"}),
            json!({"action":"file_detail","session":session,"id":"1","section":"versions"}),
            json!({"action":"item_detail","session":session,"id":"1","section":"items"}),
            json!({"action":"file_detail","session":session,"id":"1","section":"uses","view":"current"}),
            json!({"action":"item_detail","session":session,"id":"1","section":"files","view":"saved"}),
            json!({"action":"item_detail","session":session,"id":"1","section":"uses","view":"extra"}),
            json!({"action":"item_detail","session":session,"id":"1","section":"uses","view":null}),
            json!({"action":"item_detail","session":session,"id":"1","section":"uses","view":"current","edit":true}),
            json!({"action":"item_detail","session":session,"id":"9223372036854775808","section":"files"}),
            json!({"action":"item_detail","session":session,"id":"01","section":"uses"}),
            json!({"action":"file_detail","session":session,"id":"1","section":"properties","text":"hidden"}),
            json!({"action":"file_detail","session":session,"id":"1","section":"properties","cursor":null}),
            json!({"action":"item_search","session":session,"text":"&"}),
            json!({"action":"item_search","session":session,"text":"panel","write":true}),
            json!({"action":"search","session":session.to_uppercase(),"text":"panel"}),
            json!({"action":"connect","user":"another"}),
            json!({"action":"check","session":"invalid"}),
            json!({"action":"more","session":session,"cursor":"/"}),
            json!({"action":"folder","session":session,"id":"003"}),
            json!({"action":"folder","session":session,"id":"-1"}),
            json!({"action":"versions","session":session,"id":"0"}),
            json!({"action":"versions","session":session,"id":"10","download":true}),
            json!({"action":"checkout","session":session}),
            json!({"action":"sign-in","session":session}),
            json!({"action":"search","session":session,"path":"anything"}),
            Value::Null,
        ] {
            assert!(!valid(&value));
        }
    }

    #[test]
    fn vault_response_rejects_empty_and_oversize_frames() {
        assert!(reply_size(0).is_err());
        assert!(reply_size(2_097_153).is_err());
        assert_eq!(reply_size(255), Ok(255));
    }

    #[test]
    fn vault_rejects_an_unrelated_process_even_in_the_same_session() {
        let path = PathBuf::from(r"C:\Program Files");
        assert!(autodesk_client(
            &path,
            r"C:\Program Files\Autodesk\Vault Client 2027\Explorer\Connectivity.VaultPro.exe"
        ));
        assert!(!autodesk_client(
            &path,
            r"C:\Temp\Connectivity.VaultPro.exe"
        ));
        assert!(!autodesk_client(
            &path,
            r"C:\Program Files\Autodesk\Vault Client 2027\Explorer\test.exe"
        ));
    }
}
