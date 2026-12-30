//! Synchronous WinHTTP on the reserved background job. Only a public GET,
//! plus one explicit redirect for this exact pinned repository and file.
//! No system proxy discovery, authentication, cookies or URL from the WebView.
use super::{running, Emit, Pin, Result, CHUNK, DOWNLOAD, REVISION};
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};
use windows_sys::Win32::Networking::WinHttp::*;

const HUB: &str = "huggingface.co";
const CDN: &str = "us.aws.cdn.hf.co";
const REPO: &str = "Nextcloud-AI/madlad400-3b-mt-ct2-int8";
const XET: &str = "/xet-bridge-us/6691255a9a81e594687b6795/";
const MAX_URL: usize = 8192;
const TIMEOUT: Duration = Duration::from_secs(7200);

fn source(pin: &Pin) -> String {
    format!("/{REPO}/resolve/{REVISION}/{}?download=true", pin.name)
}

fn redirect<'a>(pin: &Pin, location: &'a str) -> Result<(&'static str, &'a str)> {
    if location.len() > MAX_URL
        || !location
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'#' | b'\\'))
    {
        return Err(DOWNLOAD);
    }
    let (host, path) = if let Some(path) = location.strip_prefix("https://us.aws.cdn.hf.co/") {
        (CDN, &location[location.len() - path.len() - 1..])
    } else {
        (
            HUB,
            location
                .strip_prefix("https://huggingface.co")
                .unwrap_or(location),
        )
    };
    let relative = path.split('?').next().ok_or(DOWNLOAD)?;
    let expected = match (host, pin.xet) {
        (CDN, Some(key)) => format!("{XET}{key}"),
        (HUB, None) => format!("/api/resolve-cache/models/{REPO}/{REVISION}/{}", pin.name),
        _ => return Err(DOWNLOAD),
    };
    if relative != expected {
        return Err(DOWNLOAD);
    }
    Ok((host, path))
}

fn check(code: i32) -> Result<()> {
    if code == 0 {
        Err(DOWNLOAD)
    } else {
        Ok(())
    }
}
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

struct Handle(*mut c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the sole owner closes this synchronous handle after its children.
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}
impl Handle {
    fn new(raw: *mut c_void) -> Result<Self> {
        if raw.is_null() {
            Err(DOWNLOAD)
        } else {
            Ok(Self(raw))
        }
    }
    fn option(&self, key: u32, value: u32) -> Result<()> {
        // SAFETY: all options used here take a DWORD, live through the call.
        check(unsafe { WinHttpSetOption(self.0, key, (&value as *const u32).cast(), 4) })
    }
    fn header(&self, key: &str) -> Result<Option<String>> {
        let name = wide(key);
        let mut words = vec![0u16; MAX_URL + 1];
        let mut index = 0;
        let mut result = None;
        for _ in 0..2 {
            let mut size = (words.len() * 2) as u32;
            // SAFETY: live received request, NUL-terminated field name, output
            // capacity in bytes. The index advances to the next matching header.
            let ok = unsafe {
                WinHttpQueryHeaders(
                    self.0,
                    WINHTTP_QUERY_CUSTOM,
                    name.as_ptr(),
                    words.as_mut_ptr().cast(),
                    &mut size,
                    &mut index,
                )
            };
            if ok == 0 {
                return if std::io::Error::last_os_error().raw_os_error()
                    == Some(ERROR_WINHTTP_HEADER_NOT_FOUND as i32)
                {
                    Ok(result)
                } else {
                    Err(DOWNLOAD)
                };
            }
            if size % 2 != 0 || size as usize > MAX_URL * 2 {
                return Err(DOWNLOAD);
            }
            let value = String::from_utf16(&words[..size as usize / 2]).map_err(|_| DOWNLOAD)?;
            result = Some(value);
        }
        // Never guess which of two redirect targets or lengths is authoritative.
        Err(DOWNLOAD)
    }
    fn status(&self) -> Result<u32> {
        let mut code = 0u32;
        let mut size = 4u32;
        // SAFETY: the request has a response and the destination is one DWORD.
        check(unsafe {
            WinHttpQueryHeaders(
                self.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                (&mut code as *mut u32).cast(),
                &mut size,
                null_mut(),
            )
        })?;
        Ok(code)
    }
    fn send(&self, path: &str) -> Result<Handle> {
        let verb = wide("GET");
        let path = wide(path);
        // SAFETY: parent connection remains open, path and verb are terminated,
        // no referrer, caller headers or credentials are passed.
        let req = Handle::new(unsafe {
            WinHttpOpenRequest(
                self.0,
                verb.as_ptr(),
                path.as_ptr(),
                null(),
                null(),
                null(),
                WINHTTP_FLAG_SECURE | WINHTTP_FLAG_ESCAPE_DISABLE_QUERY,
            )
        })?;
        req.option(
            WINHTTP_OPTION_DISABLE_FEATURE,
            WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS,
        )?;
        req.option(
            WINHTTP_OPTION_REDIRECT_POLICY,
            WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
        )?;
        req.option(
            WINHTTP_OPTION_AUTOLOGON_POLICY,
            WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH,
        )?;
        req.option(WINHTTP_OPTION_ENABLE_FEATURE, WINHTTP_ENABLE_SSL_REVOCATION)?;
        req.option(WINHTTP_OPTION_MAX_RESPONSE_HEADER_SIZE, 32 * 1024)?;
        req.option(WINHTTP_OPTION_MAX_HTTP_STATUS_CONTINUE, 1)?;
        // SAFETY: synchronous empty GET with no headers, body or context.
        check(unsafe { WinHttpSendRequest(req.0, null(), 0, null(), 0, 0, 0) })?;
        // SAFETY: send completed. The reserved argument must be null.
        check(unsafe { WinHttpReceiveResponse(req.0, null_mut()) })?;
        Ok(req)
    }
    fn receive(
        &self,
        pin: &Pin,
        stop: &AtomicBool,
        emit: &mut Emit<'_>,
        start: Instant,
    ) -> Result<()> {
        if self.header("Location")?.is_some()
            || self.header("Content-Encoding")?.is_some()
            || self.header("Content-Range")?.is_some()
            || self
                .header("Content-Length")?
                .is_some_and(|len| len.parse::<u64>() != Ok(pin.size))
        {
            return Err(DOWNLOAD);
        }
        let mut buffer = vec![0u8; CHUNK];
        loop {
            running(stop)?;
            if start.elapsed() > TIMEOUT {
                return Err(DOWNLOAD);
            }
            let mut count = 0u32;
            // SAFETY: synchronous bounded read into a live buffer and count.
            check(unsafe {
                WinHttpReadData(
                    self.0,
                    buffer.as_mut_ptr().cast(),
                    buffer.len() as u32,
                    &mut count,
                )
            })?;
            if count == 0 {
                return Ok(());
            }
            emit(buffer.get(..count as usize).ok_or(DOWNLOAD)?)?;
        }
    }
}

pub(super) fn download(pin: &Pin, stop: &AtomicBool, emit: &mut Emit<'_>) -> Result<()> {
    if cfg!(test) {
        return Err(DOWNLOAD);
    }
    from_hub(pin, stop, emit)
}

// No choice of repository or path is exposed to the application. The
// connected diagnostic below exercises this same fixed transport.
fn from_hub(pin: &Pin, stop: &AtomicBool, emit: &mut Emit<'_>) -> Result<()> {
    running(stop)?;
    let start = Instant::now();
    let agent = wide("UTEM-Companion-Language-Pack/1");
    // SAFETY: fixed mode and static public agent text, no proxy or bypass list.
    let session = Handle::new(unsafe {
        WinHttpOpen(
            agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            null(),
            null(),
            0,
        )
    })?;
    // SAFETY: synchronous session and finite timeouts in milliseconds.
    check(unsafe { WinHttpSetTimeouts(session.0, 5000, 5000, 5000, 12000) })?;
    session.option(
        WINHTTP_OPTION_SECURE_PROTOCOLS,
        WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2,
    )?;
    session.option(WINHTTP_OPTION_CONNECT_RETRIES, 1)?;
    let mut path = source(pin);
    let mut host = HUB;
    for hop in 0..=1 {
        running(stop)?;
        let server = wide(host);
        // SAFETY: only the two literal HTTPS origins above, HTTPS port, live session.
        let connection =
            Handle::new(unsafe { WinHttpConnect(session.0, server.as_ptr(), 443, 0) })?;
        let req = connection.send(&path)?;
        match req.status()? {
            200 => return req.receive(pin, stop, emit, start),
            302 | 307 if hop == 0 => {
                let value = req.header("Location")?.ok_or(DOWNLOAD)?;
                let (next, target) = redirect(pin, &value)?;
                host = next;
                path = target.to_owned();
            }
            _ => return Err(DOWNLOAD),
        }
    }
    Err(DOWNLOAD)
}

#[cfg(test)]
mod tests {
    use super::super::PINS;
    use super::*;
    #[test]
    #[ignore = "requires an explicit public language pack transport check, up to 11 MB"]
    fn public_language_data_verifies_complete_small_files_and_cancels_large_transfer() {
        use super::super::{install_to, PACK, PART};
        use std::sync::atomic::{AtomicU64, Ordering};
        assert_eq!(
            std::env::var("COMPANION_TEST_LANGUAGE_FETCH").as_deref(),
            Ok("approved-small-fixtures")
        );
        let tmp = super::super::tests::Scratch::new();
        let stop = AtomicBool::new(false);
        let count = AtomicU64::new(0);
        let result = install_to(&tmp.0, &PINS, &stop, &count, |pin, emit| {
            println!("Checking {}", pin.name);
            from_hub(pin, &stop, &mut |chunk| {
                emit(chunk)?;
                if pin.name == "model.bin" {
                    stop.store(true, Ordering::Release);
                }
                Ok(())
            })
        });
        assert!(
            stop.load(Ordering::Acquire),
            "transfer failed before cancellation {result:?}"
        );
        assert_eq!(result, Err(super::super::FAILED));
        assert!(!tmp.0.join(PART).exists());
        assert!(!tmp.0.join(PACK).join("model.bin").exists());
        let expected: u64 = PINS[..3].iter().map(|p| p.size).sum();
        assert!(count.load(Ordering::Acquire) > expected);
        stop.store(false, Ordering::Release);
        install_to(&tmp.0, &PINS[..3], &stop, &count, |_, _| {
            panic!("re-fetched a verified part")
        })
        .expect("resume with verified small files");
        assert_eq!(count.load(Ordering::Acquire), expected);
    }

    #[test]
    fn only_exact_public_cache_and_cdn_keys_for_the_requested_file_are_allowed() {
        let config = &PINS[0];
        let model = &PINS[3];
        let cache =
            format!("/api/resolve-cache/models/{REPO}/{REVISION}/config.json?download=true");
        let path = format!("{XET}{}?expires=42&signature=test%3A42", model.xet.unwrap());
        let url = format!("https://{CDN}{path}");
        assert_eq!(redirect(config, &cache), Ok((HUB, cache.as_str())));
        assert_eq!(
            redirect(config, &format!("https://{HUB}{cache}")),
            Ok((HUB, cache.as_str()))
        );
        assert_eq!(redirect(model, &url), Ok((CDN, path.as_str())));
        assert!(source(model).ends_with("/model.bin?download=true"));
        for value in [
            format!("https://{CDN}.example.invalid{path}"),
            format!("https://user@{CDN}{path}"),
            format!("https://{CDN}:8443{path}"),
            format!("https://{CDN}/../{path}"),
            format!("http://{CDN}{path}"),
            format!("//{CDN}{path}"),
            format!("{url}#fragment"),
            format!("{url}\\extra"),
            format!("{url}\r\nHeader: value"),
            format!("{url}{}", "x".repeat(MAX_URL)),
            format!("https://{HUB}.example.invalid{cache}"),
            cache.replace(REVISION, "main"),
            cache.replace("config.json", "worker.exe"),
        ] {
            assert!(redirect(config, &value).is_err());
            assert!(redirect(model, &value).is_err());
        }
        assert!(redirect(model, &cache).is_err());
        assert!(redirect(config, &url).is_err());
        assert!(redirect(&PINS[2], &url).is_err());
    }
}
