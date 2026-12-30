//! Synthetic transport experiment. Remote credentials require explicit local enrollment.
mod enrolled;

use std::ffi::c_void;
use std::io::{self, Write};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Networking::WinHttp::*;
use windows_sys::Win32::Security::Cryptography::*;

const MAX_BODY_BYTES: usize = 65_536;
const REQUEST_BUDGET: Duration = Duration::from_secs(5);
const ECHO: &[u8] = "{\"message\":\"synthetic café\"}".as_bytes();

struct Handle(*mut c_void);

impl Handle {
    fn new(value: *mut c_void) -> io::Result<Self> {
        if value.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(value))
        }
    }

    fn option(&self, name: u32, value: u32) -> io::Result<()> {
        // SAFETY: the live handle and aligned DWORD remain valid for this synchronous call.
        check(unsafe { WinHttpSetOption(self.0, name, (&value as *const u32).cast(), 4) })
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: each handle has exactly one owner; no callbacks or outstanding async calls exist.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

#[derive(Clone)]
struct Target {
    host: String,
    port: u16,
    certificate_sha256: Option<[u8; 32]>,
    windows_sign_in: bool,
}

fn verify_peer(request: &Handle, expected: &[u8; 32]) -> io::Result<()> {
    let mut certificate: *mut CERT_CONTEXT = null_mut();
    let mut size = std::mem::size_of_val(&certificate) as u32;
    // SAFETY: query writes one pointer into a correctly sized output buffer. WinHTTP
    // duplicates the returned certificate context; this function releases it below.
    check(unsafe {
        WinHttpQueryOption(
            request.0,
            WINHTTP_OPTION_SERVER_CERT_CONTEXT,
            (&mut certificate as *mut *mut CERT_CONTEXT).cast(),
            &mut size,
        )
    })?;
    if certificate.is_null() {
        return Err(io::Error::other("TLS peer certificate unavailable"));
    }
    let mut actual = [0u8; 32];
    let mut size = actual.len() as u32;
    // SAFETY: live duplicated context and writable fixed-size SHA256 buffer.
    let result = check(unsafe {
        CertGetCertificateContextProperty(
            certificate,
            CERT_SHA256_HASH_PROP_ID,
            actual.as_mut_ptr().cast(),
            &mut size,
        )
    });
    // SAFETY: release the context returned by WinHttpQueryOption exactly once.
    unsafe { CertFreeCertificateContext(certificate) };
    result?;
    if size != 32 || &actual != expected {
        return Err(io::Error::other("TLS peer differs from the enrollment"));
    }
    Ok(())
}

fn request(
    target: &Target,
    path: &str,
    expected_status: u32,
    expected_type: Option<&str>,
    mut on_bytes: impl FnMut(&[u8], Instant) -> io::Result<()>,
) -> io::Result<()> {
    let started = Instant::now();
    let agent = wide("PCMRP-Local-Transport-Probe/1");
    let host = wide(&target.host);
    let method = wide(if path == "/echo" { "POST" } else { "GET" });
    let object = wide(path);
    let headers = wide(if path == "/echo" {
        "Content-Type: application/json\r\nX-PCMRP-Probe: 1\r\nX-Windows-Sid: S-1-5-18\r\n"
    } else {
        "X-Windows-Sid: S-1-5-18\r\n"
    });
    // SAFETY: all strings are NUL terminated and outlive the synchronous calls. Null optional
    // pointers have their documented meaning. Handles drop in request/connection/session order.
    let (session, connection, request) = unsafe {
        let session = Handle::new(WinHttpOpen(
            agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            null(),
            null(),
            0,
        ))?;
        check(WinHttpSetTimeouts(session.0, 1_000, 1_000, 1_000, 1_000))?;
        let connection = Handle::new(WinHttpConnect(session.0, host.as_ptr(), target.port, 0))?;
        let request = Handle::new(WinHttpOpenRequest(
            connection.0,
            method.as_ptr(),
            object.as_ptr(),
            null(),
            null(),
            null(),
            if target.certificate_sha256.is_some() {
                WINHTTP_FLAG_SECURE
            } else {
                0
            },
        ))?;
        (session, connection, request)
    };
    request.option(
        WINHTTP_OPTION_DISABLE_FEATURE,
        WINHTTP_DISABLE_COOKIES
            | WINHTTP_DISABLE_REDIRECTS
            | if target.windows_sign_in {
                0
            } else {
                WINHTTP_DISABLE_AUTHENTICATION
            },
    )?;
    request.option(
        WINHTTP_OPTION_AUTOLOGON_POLICY,
        if target.windows_sign_in {
            WINHTTP_AUTOLOGON_SECURITY_LEVEL_LOW
        } else {
            WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH
        },
    )?;
    request.option(
        WINHTTP_OPTION_REDIRECT_POLICY,
        WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
    )?;
    if target.certificate_sha256.is_some() {
        request.option(WINHTTP_OPTION_ENABLE_FEATURE, WINHTTP_ENABLE_SSL_REVOCATION)?;
    }
    let body = if path == "/echo" { ECHO } else { &[] };
    // SAFETY: synchronous request; header and body buffers remain alive through ReceiveResponse.
    unsafe {
        check(WinHttpSendRequest(
            request.0,
            headers.as_ptr(),
            u32::MAX,
            body.as_ptr().cast(),
            body.len() as u32,
            body.len() as u32,
            0,
        ))?;
        check(WinHttpReceiveResponse(request.0, null_mut()))?;
    }
    let mut status = 0u32;
    let mut size = 4u32;
    // SAFETY: numeric query receives exactly one DWORD in a valid aligned output buffer.
    check(unsafe {
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&mut status as *mut u32).cast(),
            &mut size,
            null_mut(),
        )
    })?;
    if let Some(expected) = &target.certificate_sha256 {
        // This supplements normal chain/name validation after ReceiveResponse. It is
        // not a pre-authentication pin; Windows may already have negotiated identity.
        verify_peer(&request, expected)?;
    }
    if status != expected_status {
        return Err(io::Error::other(format!(
            "HTTP status {status}; no retry or redirect"
        )));
    }
    if let Some(expected) = expected_type {
        let mut buffer = [0u16; 256];
        let mut size = std::mem::size_of_val(&buffer) as u32;
        // SAFETY: bounded writable UTF-16 buffer and byte-size parameter.
        check(unsafe {
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_CONTENT_TYPE,
                null(),
                buffer.as_mut_ptr().cast(),
                &mut size,
                null_mut(),
            )
        })?;
        let actual = String::from_utf16_lossy(&buffer[..(size as usize / 2).min(buffer.len())]);
        if !actual
            .trim_end_matches('\0')
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case(expected)
        {
            return Err(io::Error::other("unexpected response content type"));
        }
    }

    let mut received = 0usize;
    let mut buffer = [0u8; 8192];
    loop {
        if started.elapsed() >= REQUEST_BUDGET {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "five-second request budget exceeded",
            ));
        }
        let mut available = 0;
        // SAFETY: live request and valid DWORD output; no other thread touches this handle.
        check(unsafe { WinHttpQueryDataAvailable(request.0, &mut available) })?;
        // A full-buffer synchronous read can wait for future chunks. Consume only bytes currently
        // available. Still use a one-byte read at zero availability to confirm EOF via ReadData.
        let requested = available.clamp(1, buffer.len() as u32);
        let mut count = 0;
        // SAFETY: requested is at most buffer.len(); both output buffers live until return.
        check(unsafe {
            WinHttpReadData(request.0, buffer.as_mut_ptr().cast(), requested, &mut count)
        })?;
        if count == 0 {
            break;
        }
        received += count as usize;
        if received > MAX_BODY_BYTES {
            return Err(io::Error::other("response exceeds 65536-byte probe limit"));
        }
        // Capture time at the read boundary: parsing/output must not create event gaps.
        on_bytes(&buffer[..count as usize], Instant::now())?;
    }
    drop(request);
    drop(connection);
    drop(session);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args == ["--enrolled-proof"] || args == ["--bridge-proof"] {
        let proof = if args == ["--bridge-proof"] {
            enrolled::Proof::PythonBridge
        } else {
            enrolled::Proof::Identity
        };
        if let Err(error) = enrolled::run(proof) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    let parsed = match args.as_slice() {
        [port, path]
            if matches!(
                path.as_str(),
                "/echo" | "/events" | "/redirect" | "/auth" | "/large" | "/stall" | "/trickle"
            ) =>
        {
            port.parse::<u16>()
                .ok()
                .filter(|port| *port > 0)
                .map(|port| (port, path.as_str()))
        }
        _ => None,
    };
    let Some((port, path)) = parsed else {
        eprintln!("Usage: pcmrp-winhttp-probe <loopback-port> </echo|/events|/redirect|/auth|/large|/stall|/trickle>");
        std::process::exit(2);
    };
    let target = Target {
        host: "127.0.0.1".into(),
        port,
        certificate_sha256: None,
        windows_sign_in: false,
    };
    let mut stdout = io::stdout().lock();
    if let Err(error) = request(&target, path, 200, None, |bytes, _at| {
        stdout.write_all(bytes)?;
        stdout.flush()
    }) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn unexpected_content_type_is_rejected_before_emitting_body() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut data = [0u8; 4096];
            let mut received = 0;
            while !data[..received]
                .windows(4)
                .any(|bytes| bytes == b"\r\n\r\n")
            {
                assert!(
                    received < data.len(),
                    "request headers exceeded fixture limit"
                );
                let count = socket.read(&mut data[received..]).unwrap();
                assert!(count > 0, "request closed before complete headers");
                received += count;
            }
            let headers = String::from_utf8_lossy(&data[..received]).to_ascii_lowercase();
            assert!(!headers.contains("content-type:"));
            assert!(!headers.contains("x-pcmrp-probe:"));
            assert!(headers.contains("x-windows-sid: s-1-5-18"));
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let target = Target {
            host: "127.0.0.1".into(),
            port,
            certificate_sha256: None,
            windows_sign_in: false,
        };
        let mut emitted = false;
        let result = request(
            &target,
            "/whoami",
            200,
            Some("application/json"),
            |_bytes, _at| {
                emitted = true;
                Ok(())
            },
        );
        server.join().unwrap();
        assert!(result.unwrap_err().to_string().contains("content type"));
        assert!(!emitted);
    }
}
