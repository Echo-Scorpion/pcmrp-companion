//! Dedicated synchronous WinHTTP handles on a bounded blocking worker. Three fixed origins,
//! no proxy auto-detection, authentication, redirects, caller headers, POSTs or cookies.
use super::{LIMIT, RATE_LIMIT, SERVICE};
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows_sys::Win32::Networking::WinHttp::*;

static NEXT: Mutex<Option<Instant>> = Mutex::new(None);
const PAGE_BYTES: usize = 384 * 1024;
const BUDGET: Duration = Duration::from_secs(18);

pub(super) fn cooldown(seconds: u64) {
    if let Ok(mut after) = NEXT.lock() {
        if let Some(until) = Instant::now().checked_add(Duration::from_secs(seconds)) {
            *after = Some(after.map_or(until, |previous| previous.max(until)));
        }
    }
}

fn backoff(value: Option<&str>) -> u64 {
    let Some(raw) = value else {
        return 60;
    };
    if let Ok(seconds) = raw.parse::<u32>() {
        return u64::from(seconds).max(60);
    }
    let timestamp = chrono::DateTime::parse_from_rfc2822(raw)
        .ok()
        .map(|date| date.timestamp());
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs() as i64);
    match (timestamp, now) {
        (Some(until), Some(now)) if until > now => (until - now).max(60) as u64,
        _ => 60,
    }
}

fn check(code: i32) -> Result<(), &'static str> {
    if code == 0 {
        Err(SERVICE)
    } else {
        Ok(())
    }
}
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

struct Handle(*mut c_void);
impl Handle {
    fn new(raw: *mut c_void) -> Result<Self, &'static str> {
        if raw.is_null() {
            Err(SERVICE)
        } else {
            Ok(Self(raw))
        }
    }
    fn option(&self, key: u32, value: u32) -> Result<(), &'static str> {
        // SAFETY: a non-null, exclusively owned handle and a live aligned DWORD.
        check(unsafe { WinHttpSetOption(self.0, key, (&value as *const u32).cast(), 4) })
    }
    fn status(&self) -> Result<u32, &'static str> {
        let mut status = 0u32;
        let mut size = 4u32;
        // SAFETY: request has completed header receipt. The output is one writable DWORD.
        check(unsafe {
            WinHttpQueryHeaders(
                self.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                (&mut status as *mut u32).cast(),
                &mut size,
                null_mut(),
            )
        })?;
        Ok(status)
    }
    fn header(&self, key: &str) -> Result<Option<String>, &'static str> {
        let name = wide(key);
        let mut index = 0u32;
        let mut result = None;
        for _ in 0..2 {
            let mut buffer = [0u16; 512];
            let mut length = std::mem::size_of_val(&buffer) as u32;
            // SAFETY: request and NUL-terminated name remain live, lengths are bytes. The
            // synchronous API fills this array and advances index to the next matching field.
            let ok = unsafe {
                WinHttpQueryHeaders(
                    self.0,
                    WINHTTP_QUERY_CUSTOM,
                    name.as_ptr(),
                    buffer.as_mut_ptr().cast(),
                    &mut length,
                    &mut index,
                )
            };
            if ok == 0 {
                let error = std::io::Error::last_os_error();
                return if error.raw_os_error() == Some(ERROR_WINHTTP_HEADER_NOT_FOUND as i32) {
                    Ok(result)
                } else {
                    Err(SERVICE)
                };
            }
            if length as usize > std::mem::size_of_val(&buffer) || length & 1 != 0 {
                return Err(SERVICE);
            }
            let text = String::from_utf16(&buffer[..length as usize / 2]).map_err(|_| SERVICE)?;
            result = Some(text.trim_end_matches('\0').trim().to_owned());
        }
        Err(SERVICE)
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: synchronous operations are complete. This is the sole owner of a valid handle.
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}

pub(super) struct Transport {
    session: Handle,
    started: Instant,
}

impl Transport {
    pub(super) fn open(agent: &str) -> Result<Self, &'static str> {
        if cfg!(test) {
            return Err(SERVICE);
        }
        let started = Instant::now();
        {
            let mut next = NEXT.lock().map_err(|_| SERVICE)?;
            if next.is_some_and(|until| until > started) {
                return Err(RATE_LIMIT);
            }
            *next = Some(started + Duration::from_secs(3));
        }
        let agent = wide(agent);
        // SAFETY: fixed options, NUL-terminated agent, no proxy credentials and synchronous mode.
        let session = Handle::new(unsafe {
            WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                null(),
                null(),
                0,
            )
        })?;
        // SAFETY: live session handle and bounded positive timeout values in milliseconds.
        check(unsafe { WinHttpSetTimeouts(session.0, 2000, 2500, 2500, 3500) })?;
        session.option(
            WINHTTP_OPTION_SECURE_PROTOCOLS,
            WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2,
        )?;
        session.option(WINHTTP_OPTION_CONNECT_RETRIES, 1)?;
        Ok(Self { session, started })
    }
    pub(super) fn catalog(&self, path: &str) -> Result<Vec<u8>, &'static str> {
        self.get(
            "commons.wikimedia.org",
            path,
            "application/json",
            PAGE_BYTES,
        )
    }
    pub(super) fn thumbnail(&self, path: &str, mime: &str) -> Result<Vec<u8>, &'static str> {
        // Wikimedia serves resized files from its dedicated thumbnail host.
        // Select between fixed destinations here, never a host from user input.
        let host = if path.starts_with("/wikipedia/commons/thumb/") {
            "thumb.wikimedia.org"
        } else {
            "upload.wikimedia.org"
        };
        self.get(host, path, mime, LIMIT)
    }
    fn remaining(&self) -> Result<u32, &'static str> {
        let left = BUDGET.saturating_sub(self.started.elapsed()).as_millis();
        if left < 50 {
            return Err(SERVICE);
        }
        Ok(left.min(3500) as u32)
    }
    fn get(
        &self,
        host: &str,
        path: &str,
        mime: &str,
        limit: usize,
    ) -> Result<Vec<u8>, &'static str> {
        self.remaining()?;
        let host = wide(host);
        let verb = wide("GET");
        let path = wide(path);
        // SAFETY: session outlives the connection, and host is one of three constant DNS names.
        let connection =
            Handle::new(unsafe { WinHttpConnect(self.session.0, host.as_ptr(), 443, 0) })?;
        // SAFETY: NUL-terminated ASCII path, no referrer, live parent, synchronous HTTPS only.
        let request = Handle::new(unsafe {
            WinHttpOpenRequest(
                connection.0,
                verb.as_ptr(),
                path.as_ptr(),
                null(),
                null(),
                null(),
                WINHTTP_FLAG_SECURE,
            )
        })?;
        request.option(
            WINHTTP_OPTION_DISABLE_FEATURE,
            WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_AUTHENTICATION,
        )?;
        request.option(
            WINHTTP_OPTION_REDIRECT_POLICY,
            WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
        )?;
        request.option(
            WINHTTP_OPTION_AUTOLOGON_POLICY,
            WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH,
        )?;
        request.option(WINHTTP_OPTION_MAX_RESPONSE_HEADER_SIZE, 32 * 1024)?;
        request.option(WINHTTP_OPTION_MAX_HTTP_STATUS_CONTINUE, 1)?;
        request.option(WINHTTP_OPTION_ENABLE_FEATURE, WINHTTP_ENABLE_SSL_REVOCATION)?;
        request.option(WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, self.remaining()?)?;
        request.option(WINHTTP_OPTION_RECEIVE_TIMEOUT, self.remaining()?)?;
        // SAFETY: synchronous GET without a caller-supplied body, context or headers.
        check(unsafe { WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) })?;
        self.remaining()?;
        // SAFETY: send has returned successfully. The reserved parameter must be null.
        check(unsafe { WinHttpReceiveResponse(request.0, null_mut()) })?;
        let status = request.status()?;
        if matches!(status, 429 | 503) {
            cooldown(backoff(
                request.header("Retry-After").ok().flatten().as_deref(),
            ));
            return Err(RATE_LIMIT);
        }
        if status != 200
            || request.header("Location")?.is_some()
            || request.header("Content-Encoding")?.is_some()
        {
            return Err(SERVICE);
        }
        let content = request.header("Content-Type")?.ok_or(SERVICE)?;
        if !content
            .split(';')
            .next()
            .is_some_and(|s| s.trim().eq_ignore_ascii_case(mime))
        {
            return Err(SERVICE);
        }
        let declared = request
            .header("Content-Length")?
            .map(|s| s.parse::<usize>())
            .transpose()
            .map_err(|_| SERVICE)?;
        if declared.is_some_and(|n| n == 0 || n > limit) {
            return Err(SERVICE);
        }
        let mut response = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            request.option(WINHTTP_OPTION_RECEIVE_TIMEOUT, self.remaining()?)?;
            let mut read = 0u32;
            // SAFETY: synchronous read into a live bounded array and valid byte-count pointer.
            check(unsafe {
                WinHttpReadData(
                    request.0,
                    chunk.as_mut_ptr().cast(),
                    chunk.len() as u32,
                    &mut read,
                )
            })?;
            if read == 0 {
                break;
            }
            if read as usize > chunk.len() || response.len() + read as usize > limit {
                return Err(SERVICE);
            }
            response.extend_from_slice(&chunk[..read as usize]);
        }
        if response.is_empty() || declared.is_some_and(|n| n != response.len()) {
            return Err(SERVICE);
        }
        Ok(response)
    }
}

#[cfg(test)]
mod tests {
    use super::backoff;
    #[test]
    fn honors_a_provider_delay_without_automatic_retries() {
        assert_eq!(backoff(Some("120")), 120);
        assert!(backoff(Some("1")) >= 60);
        assert!(backoff(None) >= 60);
        assert_eq!(backoff(Some("bad")), 60);
    }
}
