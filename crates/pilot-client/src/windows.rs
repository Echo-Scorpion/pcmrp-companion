//! One worker sequences asynchronous WinHTTP operations. Its bounded event wait
//! can cancel pending I/O; callback-owned buffers and permits survive cancellation.
use crate::{Enrollment, Request, Surface};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::io;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use windows_sys::Win32::Networking::WinHttp::*;
use windows_sys::Win32::Security::Cryptography::*;

fn failure(message: &str) -> io::Error {
    io::Error::other(message)
}
fn check(value: i32) -> io::Result<()> {
    if value == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

enum Event {
    Sent,
    Headers,
    Available(u32),
    Read(Vec<u8>),
    Failed,
}

struct Context {
    // A pending request keeps its parents alive through HANDLE_CLOSING, even
    // when the endpoint or the worker has already been dropped.
    _transport: Arc<Transport>,
    expected: Option<[u8; 32]>,
    checked: AtomicBool,
    rejected: AtomicBool,
    closed: AtomicBool,
    events: mpsc::SyncSender<Event>,
    // Native writes only during one pending ReadData. The completion callback
    // copies that finished region before notifying the owner. Never resized.
    buffer: Mutex<Box<[u8; 8192]>>,
    body: Box<[u8]>,
    headers: Vec<u16>,
    // Kept until both the owner and the final HANDLE_CLOSING callback release
    // their references. An unverified close cannot free native capacity.
    _capacity: Option<Box<dyn Send + Sync>>,
}

struct Handle {
    raw: *mut c_void,
    state: Option<Arc<Context>>,
}
impl Handle {
    fn new(raw: *mut c_void) -> io::Result<Self> {
        if raw.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self { raw, state: None })
        }
    }
    fn option(&self, name: u32, value: u32) -> io::Result<()> {
        // SAFETY: valid owned handle and live aligned DWORD; synchronous call.
        check(unsafe { WinHttpSetOption(self.raw, name, (&value as *const u32).cast(), 4) })
    }
    fn install(&mut self, state: Arc<Context>) -> io::Result<()> {
        // SAFETY: callback has the required ABI. Its retained Arc is released
        // only by HANDLE_CLOSING, after the last possible callback.
        let old = unsafe {
            WinHttpSetStatusCallback(
                self.raw,
                Some(status_callback),
                WINHTTP_CALLBACK_STATUS_SENDING_REQUEST
                    | WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING
                    | WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE
                    | WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE
                    | WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE
                    | WINHTTP_CALLBACK_STATUS_READ_COMPLETE
                    | WINHTTP_CALLBACK_STATUS_REQUEST_ERROR,
                0,
            )
        };
        if old.is_some_and(|callback| callback as usize == usize::MAX) {
            return Err(io::Error::last_os_error());
        }
        let context = Arc::into_raw(state.clone()) as usize;
        // SAFETY: WinHTTP copies the pointer-sized context value; the pointed-to
        // Arc remains live through the final HANDLE_CLOSING callback.
        let result = check(unsafe {
            WinHttpSetOption(
                self.raw,
                WINHTTP_OPTION_CONTEXT_VALUE,
                (&context as *const usize).cast(),
                std::mem::size_of::<usize>() as u32,
            )
        });
        if let Err(error) = result {
            // SAFETY: failed SetOption did not install this context; reclaim its
            // one raw strong reference. Any closing callback has context zero.
            unsafe {
                drop(Arc::from_raw(context as *const Context));
            }
            return Err(error);
        }
        self.state = Some(state);
        Ok(())
    }
    fn pin_valid(&self) -> io::Result<()> {
        if self.state.as_ref().is_some_and(|state| {
            state.rejected.load(Ordering::Acquire)
                || (state.expected.is_some() && !state.checked.load(Ordering::Acquire))
        }) {
            return Err(failure("Pilot certificate verification failed"));
        }
        Ok(())
    }
    fn context(&self) -> usize {
        self.state
            .as_ref()
            .map_or(0, |state| Arc::as_ptr(state) as usize)
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        if self
            .state
            .as_ref()
            .is_some_and(|state| state.closed.swap(true, Ordering::AcqRel))
        {
            return;
        }
        // SAFETY: single owner, every initiating API call has returned. WinHTTP
        // permits closing a pending asynchronous operation. A rejecting callback
        // sets closed first so this owner cannot close the same handle again.
        unsafe {
            WinHttpCloseHandle(self.raw);
        }
    }
}

// Configured once for one enrolled endpoint in one Windows logon session.
// Fields drop in order: connection before its parent session.
struct Transport {
    connection: Handle,
    _session: Handle,
}

// SAFETY: these parent handles have no callbacks or mutable request state.
// WinHttpOpenRequest may create independent requests concurrently on the same
// connection. Arc ownership prevents closing either parent during any request,
// including its final asynchronous callback. Options are set before publication.
unsafe impl Send for Transport {}
// SAFETY: same invariant as Send; only request creation uses shared parents.
unsafe impl Sync for Transport {}

impl Transport {
    fn new(host: &str, port: u16) -> io::Result<Arc<Self>> {
        let agent = wide("PCMRP-Pilot/1");
        let host = wide(host);
        // SAFETY: NUL-terminated strings live across synchronous calls. Every
        // returned handle immediately has one RAII owner, including error paths.
        let session = Handle::new(unsafe {
            WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                null(),
                null(),
                WINHTTP_FLAG_ASYNC,
            )
        })?;
        // SAFETY: owned live session; configuration precedes all requests.
        check(unsafe { WinHttpSetTimeouts(session.raw, 1000, 1000, 1000, 1000) })?;
        session.option(
            WINHTTP_OPTION_SECURE_PROTOCOLS,
            WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2,
        )?;
        session.option(WINHTTP_OPTION_CONNECT_RETRIES, 0)?;
        // SAFETY: live session and NUL-terminated fixed enrolled host.
        let connection =
            Handle::new(unsafe { WinHttpConnect(session.raw, host.as_ptr(), port, 0) })?;
        Ok(Arc::new(Self {
            connection,
            _session: session,
        }))
    }
}

unsafe extern "system" fn status_callback(
    handle: *mut c_void,
    context: usize,
    status: u32,
    information: *mut c_void,
    length: u32,
) {
    if context == 0 {
        return;
    }
    if status == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING {
        // SAFETY: the last callback releases exactly the raw strong reference
        // installed with the handle. The ordinary owner may retain another Arc.
        unsafe {
            drop(Arc::from_raw(context as *const Context));
        }
        return;
    }
    // SAFETY: the retained callback reference lasts until HANDLE_CLOSING.
    let state = unsafe { &*(context as *const Context) };
    if status == WINHTTP_CALLBACK_STATUS_SENDING_REQUEST {
        if state
            .expected
            .is_some_and(|pin| verify_peer(handle, &pin).is_err())
        {
            state.rejected.store(true, Ordering::Release);
            if !state.closed.swap(true, Ordering::AcqRel) {
                // SAFETY: WinHTTP permits close from an informational callback.
                // No request bytes/Windows credentials may pass a rejected pin.
                unsafe {
                    WinHttpCloseHandle(handle);
                }
            }
        } else {
            state.checked.store(true, Ordering::Release);
        }
        return;
    }
    let event = match status {
        WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE => Event::Sent,
        WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE => Event::Headers,
        WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE if length == 4 && !information.is_null() => {
            // SAFETY: WinHTTP provides a DWORD valid for this completion callback.
            Event::Available(unsafe { information.cast::<u32>().read_unaligned() })
        }
        WINHTTP_CALLBACK_STATUS_READ_COMPLETE
            if length <= 8192 && (length == 0 || !information.is_null()) =>
        {
            // SAFETY: completed read, bounded region valid throughout callback.
            Event::Read(if length == 0 {
                Vec::new()
            } else {
                // SAFETY: WinHTTP reports this completed region for this callback.
                unsafe { std::slice::from_raw_parts(information.cast::<u8>(), length as usize) }
                    .to_vec()
            })
        }
        WINHTTP_CALLBACK_STATUS_REQUEST_ERROR
        | WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE
        | WINHTTP_CALLBACK_STATUS_READ_COMPLETE => Event::Failed,
        // WinHTTP also supplies paired informational notifications (for example
        // REQUEST_SENT with SENDING_REQUEST). They are not operation completion.
        _ => return,
    };
    if state.events.try_send(event).is_err() {
        state.rejected.store(true, Ordering::Release);
    }
}

fn wait_event(
    receiver: &mpsc::Receiver<Event>,
    state: &Context,
    cancelled: &AtomicBool,
    deadline: Instant,
) -> io::Result<Event> {
    loop {
        if cancelled.load(Ordering::Acquire)
            || state.rejected.load(Ordering::Acquire)
            || state.closed.load(Ordering::Acquire)
            || Instant::now() >= deadline
        {
            return Err(failure("Pilot request cancelled or expired"));
        }
        match receiver.recv_timeout(
            deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(25)),
        ) {
            Ok(Event::Failed) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(failure("Pilot I/O failed"))
            }
            Ok(event) => return Ok(event),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
}

fn verify_peer(handle: *mut c_void, expected: &[u8; 32]) -> io::Result<()> {
    let mut certificate: *mut CERT_CONTEXT = null_mut();
    let mut size = std::mem::size_of_val(&certificate) as u32;
    // SAFETY: callback supplies a live handle, sized pointer output is writable.
    check(unsafe {
        WinHttpQueryOption(
            handle,
            WINHTTP_OPTION_SERVER_CERT_CONTEXT,
            (&mut certificate as *mut *mut CERT_CONTEXT).cast(),
            &mut size,
        )
    })?;
    if certificate.is_null() {
        return Err(failure("Missing TLS certificate"));
    }
    let mut actual = [0u8; 32];
    size = 32;
    // SAFETY: duplicated certificate context and fixed-size writable hash buffer.
    let result = check(unsafe {
        CertGetCertificateContextProperty(
            certificate,
            CERT_SHA256_HASH_PROP_ID,
            actual.as_mut_ptr().cast(),
            &mut size,
        )
    });
    // SAFETY: the returned certificate context and its CERT_INFO remain live.
    // WinHTTP caches chain validation within a session; do not let connection
    // reuse hide a certificate's expiration between requests.
    let time_valid = unsafe { CertVerifyTimeValidity(null(), (*certificate).pCertInfo) } == 0;
    // SAFETY: release the WinHTTP-returned context exactly once.
    unsafe {
        CertFreeCertificateContext(certificate);
    }
    result?;
    if size != 32 || actual != *expected || !time_valid {
        return Err(failure("TLS pin differs from enrollment"));
    }
    Ok(())
}

fn header(request: &Handle, name: &str) -> io::Result<Option<String>> {
    let name = wide(name);
    let mut buffer = [0u16; 4096];
    let mut bytes = std::mem::size_of_val(&buffer) as u32;
    let mut index = 0;
    // SAFETY: synchronous header query into a bounded writable UTF16 buffer.
    let result = unsafe {
        WinHttpQueryHeaders(
            request.raw,
            WINHTTP_QUERY_CUSTOM,
            name.as_ptr(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
            &mut index,
        )
    };
    if result == 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_WINHTTP_HEADER_NOT_FOUND as i32) {
            return Ok(None);
        }
        return Err(error);
    }
    if bytes as usize > std::mem::size_of_val(&buffer) || bytes & 1 != 0 {
        return Err(failure("Invalid HTTP header"));
    }
    let value = String::from_utf16(&buffer[..bytes as usize / 2])
        .map_err(|_| failure("Invalid HTTP header"))?;
    // A security-relevant field must have one meaning. Do not silently select
    // the first of contradictory content types, sizes or artifact descriptions.
    bytes = std::mem::size_of_val(&buffer) as u32;
    // SAFETY: same live request, bounded writable buffer and WinHTTP's next index.
    let duplicate = unsafe {
        WinHttpQueryHeaders(
            request.raw,
            WINHTTP_QUERY_CUSTOM,
            name.as_ptr(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
            &mut index,
        )
    };
    if duplicate != 0 {
        return Err(failure("Duplicate pilot response metadata"));
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() != Some(ERROR_WINHTTP_HEADER_NOT_FOUND as i32) {
        return Err(error);
    }
    Ok(Some(value.trim_end_matches('\0').to_owned()))
}

#[derive(Clone)]
pub(crate) struct Endpoint {
    transport: Arc<Transport>,
    surface: Surface,
    #[cfg(test)]
    host: String,
    pin: Option<[u8; 32]>,
    windows_identity: bool,
    employee_instance: Option<uuid::Uuid>,
    #[cfg(test)]
    ignore_test_chain: bool,
    #[cfg(test)]
    body_observer: Option<TestBodyObserver>,
}

#[cfg(test)]
type TestBodyObserver = Arc<dyn Fn(u16, &[u8]) -> io::Result<()> + Send + Sync>;

impl Endpoint {
    pub(crate) fn enrolled(enrollment: &Enrollment) -> Result<Self, &'static str> {
        let mut pin = [0u8; 32];
        for (index, byte) in pin.iter_mut().enumerate() {
            *byte =
                u8::from_str_radix(&enrollment.certificate_sha256[index * 2..index * 2 + 2], 16)
                    .map_err(|_| "Invalid enrollment pin")?;
        }
        Ok(Self {
            // The asynchronous session captures this signed-in client's Windows
            // context. Tauri creates one client at startup, never impersonates,
            // and never changes its enrollment or credentials in place.
            transport: Transport::new(&enrollment.host, enrollment.port)
                .map_err(|_| "Cannot initialize enrolled Windows transport")?,
            surface: enrollment.surface,
            #[cfg(test)]
            host: enrollment.host.clone(),
            pin: Some(pin),
            windows_identity: true,
            employee_instance: (enrollment.surface == Surface::Companion).then_some(enrollment.instance_id),
            #[cfg(test)]
            ignore_test_chain: false,
            #[cfg(test)]
            body_observer: None,
        })
    }

    #[cfg(test)]
    pub(crate) fn loopback(port: u16) -> Self {
        Self {
            transport: Transport::new("127.0.0.1", port).unwrap(),
            surface: Surface::Pilot,
            host: "127.0.0.1".into(),
            pin: None,
            windows_identity: false,
            employee_instance: None,
            ignore_test_chain: false,
            body_observer: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn service_loopback(port: u16) -> Self {
        Self {
            surface: Surface::Companion,
            ..Self::loopback(port)
        }
    }

    #[cfg(test)]
    pub(crate) fn employee_loopback(port: u16, instance: uuid::Uuid) -> Self {
        Self {
            employee_instance: Some(instance),
            ..Self::service_loopback(port)
        }
    }

    /// Instrument only test binaries after normal TLS, status and body admission.
    /// A failing consumer exercises the real active-request close/error path.
    #[cfg(test)]
    pub(crate) fn observe_body_for_test(&mut self, observer: TestBodyObserver) {
        self.body_observer = Some(observer);
    }

    pub(crate) fn exchange(
        &self,
        request: &Request,
        cancelled: &AtomicBool,
        capacity: Option<Box<dyn Send + Sync>>,
        start: impl FnMut(u16, BTreeMap<String, String>) -> io::Result<()>,
        bytes: impl FnMut(&[u8]) -> io::Result<()>,
    ) -> io::Result<()> {
        #[cfg(test)]
        if let Some(observer) = &self.body_observer {
            let status = std::cell::Cell::new(0u16);
            let mut start = start;
            let mut bytes = bytes;
            return exchange_target(
                self,
                request,
                cancelled,
                capacity,
                |code, metadata| {
                    status.set(code);
                    start(code, metadata)
                },
                |content| {
                    observer(status.get(), content)?;
                    bytes(content)
                },
            );
        }
        exchange_target(self, request, cancelled, capacity, start, bytes)
    }
}

fn bound_receive(
    request: &Handle,
    began: Instant,
    budget: Duration,
    headers: bool,
) -> io::Result<()> {
    let remaining = budget.saturating_sub(began.elapsed()).as_millis();
    if remaining < 2 {
        return Err(failure("Pilot request deadline expired"));
    }
    let remaining = remaining.min(u32::MAX as u128) as u32;
    if headers {
        // Defense in depth: complete-header and inactivity timers are separate.
        // The observed header timer alone did not stop a trickling peer. Our
        // asynchronous wait enforces the actual deadline and cancellation.
        let inactivity = (remaining / 2).min(1000);
        request.option(WINHTTP_OPTION_RECEIVE_TIMEOUT, inactivity)?;
        request.option(
            WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT,
            (remaining - inactivity).min(1000),
        )
    } else {
        request.option(WINHTTP_OPTION_RECEIVE_TIMEOUT, remaining.min(1000))
    }
}

fn exchange_target(
    target: &Endpoint,
    input: &Request,
    cancelled: &AtomicBool,
    capacity: Option<Box<dyn Send + Sync>>,
    mut start: impl FnMut(u16, BTreeMap<String, String>) -> io::Result<()>,
    mut bytes: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    input.validate_for(target.surface).map_err(failure)?;
    let began = Instant::now();
    let budget = Duration::from_secs(if input.is_stream() { 30 } else { 8 });
    let deadline = began + budget;
    let allowed = || {
        if cancelled.load(Ordering::Acquire) || began.elapsed() >= budget {
            Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Pilot request ended",
            ))
        } else {
            Ok(())
        }
    };
    allowed()?;
    let method = wide(&input.method);
    let auth = crate::employee::route(target.employee_instance, &input.path).map_err(failure)?;
    let windows_identity = target.windows_identity && !auth.employee;
    let path = wide(&auth.path);
    // SAFETY: live shared parents and NUL-terminated strings. WinHTTP permits
    // concurrent creation of separate request handles on one connection.
    let mut request = Handle::new(unsafe {
        WinHttpOpenRequest(
            target.transport.connection.raw,
            method.as_ptr(),
            path.as_ptr(),
            null(),
            null(),
            null(),
            if target.pin.is_some() {
                WINHTTP_FLAG_SECURE
            } else {
                0
            },
        )
    })?;
    request.option(
        WINHTTP_OPTION_DISABLE_FEATURE,
        WINHTTP_DISABLE_COOKIES
            | WINHTTP_DISABLE_REDIRECTS
            | if !windows_identity {
                WINHTTP_DISABLE_AUTHENTICATION
            } else {
                0
            },
    )?;
    request.option(
        WINHTTP_OPTION_REDIRECT_POLICY,
        WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
    )?;
    request.option(WINHTTP_OPTION_MAX_RESPONSE_HEADER_SIZE, 8192)?;
    request.option(WINHTTP_OPTION_MAX_HTTP_STATUS_CONTINUE, 1)?;
    bound_receive(&request, began, budget, true)?;
    request.option(
        WINHTTP_OPTION_AUTOLOGON_POLICY,
        if windows_identity {
            WINHTTP_AUTOLOGON_SECURITY_LEVEL_LOW
        } else {
            WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH
        },
    )?;
    if target.pin.is_some() {
        request.option(WINHTTP_OPTION_ENABLE_FEATURE, WINHTTP_ENABLE_SSL_REVOCATION)?;
    }
    #[cfg(test)]
    if target.ignore_test_chain {
        assert!(!target.windows_identity && target.host == "127.0.0.1");
        request.option(
            WINHTTP_OPTION_SECURITY_FLAGS,
            SECURITY_FLAG_IGNORE_UNKNOWN_CA,
        )?;
    }
    let mut headers = format!("X-PCMRP-Contract: {}\r\n", input.contract);
    if let Some(token) = auth.token {
        headers.push_str(&format!("X-Companion-Session: {token}\r\n"));
    }
    if !input.command_id.is_empty() {
        headers.push_str(&format!("X-PCMRP-Command-Id: {}\r\n", input.command_id));
    }
    if !input.cursor.is_empty() {
        headers.push_str(&format!("Last-Event-ID: {}\r\n", input.cursor));
    }
    if !input.content_type.is_empty() {
        headers.push_str("Content-Type: application/json\r\n");
    }
    let (sender, receiver) = mpsc::sync_channel(2);
    let state = Arc::new(Context {
        _transport: target.transport.clone(),
        expected: target.pin,
        checked: AtomicBool::new(false),
        rejected: AtomicBool::new(false),
        closed: AtomicBool::new(false),
        events: sender,
        buffer: Mutex::new(Box::new([0; 8192])),
        body: input.body.as_bytes().into(),
        headers: wide(&headers),
        _capacity: capacity,
    });
    request.install(state.clone())?;
    // SAFETY: headers/body are owned by the callback context through final close,
    // including cancellation while asynchronous sending remains pending.
    check(unsafe {
        WinHttpSendRequest(
            request.raw,
            state.headers.as_ptr(),
            u32::MAX,
            state.body.as_ptr().cast(),
            state.body.len() as u32,
            state.body.len() as u32,
            request.context(),
        )
    })?;
    if !matches!(
        wait_event(&receiver, &state, cancelled, deadline)?,
        Event::Sent
    ) {
        return Err(failure("Unexpected pilot send completion"));
    }
    request.pin_valid()?;
    allowed()?;
    bound_receive(&request, began, budget, true)?;
    // SAFETY: sending returned and its completion was observed. This owner alone
    // initiates the next operation, then waits without calling another API.
    check(unsafe { WinHttpReceiveResponse(request.raw, null_mut()) })?;
    if !matches!(
        wait_event(
            &receiver,
            &state,
            cancelled,
            deadline.min(Instant::now() + Duration::from_secs(2))
        )?,
        Event::Headers
    ) {
        return Err(failure("Unexpected pilot header completion"));
    }
    request.pin_valid()?;
    allowed()?;
    let mut status = 0u32;
    let mut size = 4;
    // SAFETY: valid handle and aligned DWORD outputs, no concurrent request use.
    check(unsafe {
        WinHttpQueryHeaders(
            request.raw,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&mut status as *mut u32).cast(),
            &mut size,
            null_mut(),
        )
    })?;
    if !matches!(status, 200 | 202 | 400 | 401 | 403 | 404 | 409 | 422 | 426 | 429 | 503) {
        return Err(failure("Unexpected pilot status"));
    }
    for forbidden in ["Location", "Set-Cookie", "Content-Encoding"] {
        if header(&request, forbidden)?.is_some() {
            return Err(failure("Unexpected pilot response metadata"));
        }
    }
    if status == 401 || status == 403 {
        // IIS rejection pages are not application data and never enter the UI.
        let code = if status == 401 {
            "unauthorized"
        } else {
            "forbidden"
        };
        start(
            status as u16,
            BTreeMap::from([("Content-Type".into(), "application/json".into())]),
        )?;
        return bytes(format!("{{\"error\":\"{code}\"}}").as_bytes());
    }
    let artifact = input.path.ends_with("/artifact") && status == 200;
    let streaming = input.is_stream() && status == 200;
    let limit = if artifact {
        1_048_576
    } else if streaming || input.path == "/events/poll" {
        65_536
    } else if target.surface == Surface::Companion {
        17 * 1024 * 1024
    } else {
        8192
    };
    let expected = if artifact {
        "application/pdf"
    } else if streaming {
        "text/event-stream"
    } else {
        "application/json"
    };
    if header(&request, "Content-Type")?.as_deref() != Some(expected) {
        return Err(failure("Unexpected pilot content type"));
    }
    let mut response_headers = BTreeMap::from([("Content-Type".into(), expected.into())]);
    let length = header(&request, "Content-Length")?
        .map(|value| value.parse::<usize>())
        .transpose()
        .map_err(|_| failure("Invalid pilot content length"))?;
    if length.is_some_and(|value| value > limit) {
        return Err(failure("Pilot response exceeds limit"));
    }
    if artifact {
        if length.is_none() {
            return Err(failure("Missing artifact length"));
        }
        response_headers.insert("Content-Length".into(), length.unwrap_or(0).to_string());
        for name in ["X-PCMRP-Artifact-Sha256", "X-PCMRP-Artifact-Pages"] {
            response_headers.insert(
                name.into(),
                header(&request, name)?.ok_or_else(|| failure("Missing artifact metadata"))?,
            );
        }
    }
    start(status as u16, response_headers)?;
    let mut total = 0usize;
    loop {
        allowed()?;
        bound_receive(&request, began, budget, false)?;
        // SAFETY: no other request operation is pending; asynchronous output is
        // supplied by its callback, so the DWORD output pointer must be null.
        check(unsafe { WinHttpQueryDataAvailable(request.raw, null_mut()) })?;
        let available = match wait_event(&receiver, &state, cancelled, deadline)? {
            Event::Available(value) => value,
            _ => return Err(failure("Unexpected pilot availability completion")),
        };
        allowed()?;
        bound_receive(&request, began, budget, false)?;
        let requested = available.clamp(1, 8192);
        let buffer = state
            .buffer
            .lock()
            .map_err(|_| failure("Pilot buffer unavailable"))?
            .as_mut_ptr();
        // SAFETY: callback-owned fixed allocation survives cancellation through
        // HANDLE_CLOSING. Only this pending operation writes it. The completion
        // copies bytes before another read is initiated; async count is null.
        check(unsafe { WinHttpReadData(request.raw, buffer.cast(), requested, null_mut()) })?;
        let content = match wait_event(&receiver, &state, cancelled, deadline)? {
            Event::Read(content) => content,
            _ => return Err(failure("Unexpected pilot read completion")),
        };
        if content.is_empty() {
            break;
        }
        total += content.len();
        if total > limit {
            return Err(failure("Pilot response exceeds limit"));
        }
        bytes(&content)?;
    }
    if length.is_some_and(|value| value != total) {
        return Err(failure("Incomplete pilot response"));
    }
    drop(request);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::process::{Child, Command, Stdio};

    struct Fixture {
        child: Child,
        output: mpsc::Receiver<String>,
        reader: Option<std::thread::JoinHandle<()>>,
    }
    impl Fixture {
        fn start(command: &mut Command) -> Self {
            let mut child = command
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap();
            let stdout = child.stdout.take().unwrap();
            let (sender, output) = mpsc::channel();
            let reader = std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    if sender.send(line.unwrap()).is_err() {
                        break;
                    }
                }
            });
            Self {
                child,
                output,
                reader: Some(reader),
            }
        }
        fn read(&self, seconds: u64) -> serde_json::Value {
            serde_json::from_str(
                &self
                    .output
                    .recv_timeout(Duration::from_secs(seconds))
                    .unwrap(),
            )
            .unwrap()
        }
        fn finish(&mut self) {
            assert!(self.child.wait().unwrap().success());
            self.reader.take().unwrap().join().unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            if let Some(reader) = self.reader.take() {
                let _ = reader.join();
            }
        }
    }

    #[test]
    #[ignore = "requires PILOT_TEST_PWSH (PowerShell 7.3+) and current Windows NTLM credentials"]
    fn authenticated_settled_reads_reuse_one_handshake() {
        let mut fixture = Fixture::start(
            Command::new(std::env::var_os("PILOT_TEST_PWSH").expect("PowerShell 7 path")).args([
                "-NoProfile",
                "-File",
                concat!(env!("CARGO_MANIFEST_DIR"), "/tests/ntlm_fixture.ps1"),
            ]),
        );
        let info = fixture.read(10);
        let target = Endpoint {
            windows_identity: true,
            ..Endpoint::loopback(info["port"].as_u64().unwrap() as u16)
        };
        for _ in 0..3 {
            let input = Request {
                method: "GET".into(),
                path: "/policy".into(),
                contract: "pilot-v2".into(),
                body: String::new(),
                command_id: String::new(),
                cursor: String::new(),
                content_type: String::new(),
            };
            let mut status = 0;
            target
                .exchange(
                    &input,
                    &AtomicBool::new(false),
                    None,
                    |code, _| {
                        status = code;
                        Ok(())
                    },
                    |_| Ok(()),
                )
                .unwrap();
            assert_eq!(status, 200);
        }
        let evidence = fixture.read(5);
        assert_eq!(
            evidence,
            serde_json::json!({"requests":3,"connections":1,"handshakes":1})
        );
        fixture.finish();
    }

    #[test]
    fn trickling_headers_cannot_extend_receipt_or_hold_a_cancelled_worker() {
        for cancel in [false, true] {
            let (arrived, arrival) = std::sync::mpsc::channel();
            let (port, server) = crate::test_server::serve(1, move |mut socket, _| {
                socket.write_all(b"HTTP/1.1 200 OK\r\nX-Pad: ").unwrap();
                arrived.send(()).unwrap();
                for _ in 0..50 {
                    std::thread::sleep(Duration::from_millis(200));
                    if socket.write_all(b"x").is_err() {
                        return;
                    }
                }
                let _ = socket.write_all(b"\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
            });
            let cancelled = Arc::new(AtomicBool::new(false));
            let signal = cancelled.clone();
            let worker = std::thread::spawn(move || {
                Endpoint::loopback(port).exchange(
                    &Request {
                        method: "GET".into(),
                        path: "/policy".into(),
                        contract: "pilot-v2".into(),
                        body: String::new(),
                        command_id: String::new(),
                        cursor: String::new(),
                        content_type: String::new(),
                    },
                    &signal,
                    None,
                    |_, _| Ok(()),
                    |_| Ok(()),
                )
            });
            arrival.recv_timeout(Duration::from_secs(3)).unwrap();
            std::thread::sleep(Duration::from_millis(100));
            let began = Instant::now();
            if cancel {
                cancelled.store(true, Ordering::Release);
            }
            let result = worker.join().unwrap();
            let elapsed = began.elapsed();
            server.join().unwrap();
            assert!(result.is_err(), "trickled headers must time out");
            assert!(
                elapsed < Duration::from_secs(if cancel { 1 } else { 9 }),
                "request deadline/cancellation exceeded its bounded allowance: {elapsed:?}"
            );
        }
    }

    fn loopback(response: &'static [u8]) -> io::Result<Vec<u8>> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut input = [0u8; 4096];
            let mut count = 0;
            while !input[..count].windows(4).any(|part| part == b"\r\n\r\n") {
                let read = socket.read(&mut input[count..]).unwrap();
                assert!(read > 0);
                count += read;
            }
            let text = String::from_utf8_lossy(&input[..count]).to_ascii_lowercase();
            assert!(text.contains("x-pcmrp-contract: pilot-v2\r\n"));
            assert!(!text.contains("authorization:") && !text.contains("actor"));
            socket.write_all(response).unwrap();
        });
        let target = Endpoint::loopback(port);
        let request = Request {
            method: "GET".into(),
            path: "/policy".into(),
            contract: "pilot-v2".into(),
            body: String::new(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: String::new(),
        };
        let mut content = Vec::new();
        let result = exchange_target(
            &target,
            &request,
            &AtomicBool::new(false),
            None,
            |_, _| Ok(()),
            |bytes| {
                content.extend_from_slice(bytes);
                Ok(())
            },
        );
        server.join().unwrap();
        result.map(|_| content)
    }

    #[test]
    fn native_socket_preserves_bytes_and_rejects_redirect_or_wrong_type() {
        assert_eq!(loopback(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap(), b"{}");
        assert!(loopback(b"HTTP/1.1 302 Found\r\nLocation: https://example.invalid/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").is_err());
        assert!(loopback(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").is_err());
        assert!(loopback(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{}").is_err());
        assert!(loopback(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 8193\r\nConnection: close\r\n\r\n{}").is_err());
        assert!(loopback(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").is_err());
    }

    #[test]
    #[ignore = "requires PILOT_TEST_PYTHON with the isolated cryptography dependency"]
    fn tls_pin_rejects_before_request_bytes_and_normal_chain_checks_remain_enabled() {
        for (ignore_test_chain, wrong_pin, success, reuse) in [
            (false, false, false, false),
            (true, false, true, false),
            (true, true, false, false),
            (true, false, true, true),
        ] {
            let mut fixture = Fixture::start(
                Command::new(std::env::var_os("PILOT_TEST_PYTHON").expect("isolated Python path"))
                    .arg("-I")
                    .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tls_fixture.py"))
                    .arg(if reuse { "--reuse" } else { "--once" }),
            );
            let info = fixture.read(10);
            let text = info["pin"].as_str().unwrap();
            let mut pin = [0; 32];
            for (i, byte) in pin.iter_mut().enumerate() {
                *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).unwrap();
            }
            if wrong_pin {
                pin[0] ^= 1;
            }
            let target = Endpoint {
                pin: Some(pin),
                ignore_test_chain,
                ..Endpoint::loopback(info["port"].as_u64().unwrap() as u16)
            };
            let request = Request {
                method: "POST".into(),
                path: "/policy".into(),
                contract: "pilot-v2".into(),
                command_id: uuid::Uuid::new_v4().to_string(),
                content_type: "application/json".into(),
                cursor: String::new(),
                body: "{\"synthetic\":true}".into(),
            };
            let result = target.exchange(
                &request,
                &AtomicBool::new(false),
                None,
                |_, _| Ok(()),
                |_| Ok(()),
            );
            if reuse {
                assert!(result.is_ok());
                target
                    .exchange(
                        &request,
                        &AtomicBool::new(false),
                        None,
                        |_, _| Ok(()),
                        |_| Ok(()),
                    )
                    .unwrap();
                pin[0] ^= 1;
                let rejected = Endpoint {
                    pin: Some(pin),
                    ..target.clone()
                };
                assert!(rejected
                    .exchange(
                        &request,
                        &AtomicBool::new(false),
                        None,
                        |_, _| Ok(()),
                        |_| Ok(())
                    )
                    .is_err());
            }
            let evidence = fixture.read(5);
            assert_eq!(
                evidence["requestsReceived"],
                if reuse { 2 } else { usize::from(success) }
            );
            assert_eq!(
                result.is_ok(),
                success,
                "TLS case: ignore CA={ignore_test_chain}, bad pin={wrong_pin}: {result:?}"
            );
            assert_eq!(
                evidence["requestBytes"].as_u64().unwrap() > 0,
                success,
                "rejected peer received bytes"
            );
            assert_eq!(evidence["authorization"], false);
            fixture.finish();
        }
    }
}
