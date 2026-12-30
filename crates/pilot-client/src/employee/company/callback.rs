//! One-use form_post receiver for the native sign-in. No browser cookies, external
//! bind, navigation, assets, provider diagnostics, or code in a URL or page.
use super::{Attempt, CANCELLED, FAILED};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

pub(super) enum Received {
    Code(String),
    Denied,
}

pub(super) fn listener() -> Result<(TcpListener, u16), &'static str> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| FAILED)?;
    listener.set_nonblocking(true).map_err(|_| FAILED)?;
    let port = listener.local_addr().map_err(|_| FAILED)?.port();
    if port < 1024 {
        return Err(FAILED);
    }
    Ok((listener, port))
}

const LIMIT: usize = 16384;

fn parse_post(bytes: &[u8], port: u16) -> Option<usize> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut request = httparse::Request::new(&mut headers);
    if request.parse(bytes).ok()? != httparse::Status::Complete(bytes.len())
        || request.method != Some("POST")
        || request.version != Some(1)
        || request.path != Some("/companion/callback")
    {
        return None;
    }
    let mut length = None;
    let mut form = false;
    let mut host = false;
    let expected = format!("127.0.0.1:{port}");
    for header in request.headers.iter() {
        match header.name.to_ascii_lowercase().as_str() {
            "host" if !host && header.value == expected.as_bytes() => host = true,
            "content-type"
                if !form
                    && header
                        .value
                        .eq_ignore_ascii_case(b"application/x-www-form-urlencoded") =>
            {
                form = true
            }
            "content-length" if length.is_none() && header.value.iter().all(u8::is_ascii_digit) => {
                length = Some(
                    std::str::from_utf8(header.value)
                        .ok()?
                        .parse::<usize>()
                        .ok()?,
                );
            }
            "transfer-encoding" | "content-encoding" | "host" | "content-type"
            | "content-length" | "expect" | "upgrade" => return None,
            _ => {}
        }
    }
    length.filter(|n| host && form && (1..=LIMIT).contains(n))
}

fn parse_form(bytes: &[u8], state: &str) -> Option<Received> {
    // form_urlencoded is tolerant of invalid percent escapes. Refuse malformed
    // fields before decoding, and repeated keys even with different escaping.
    if !bytes.is_ascii()
        || bytes.iter().enumerate().any(|(i, b)| {
            *b == b'%'
                && !bytes
                    .get(i + 1..i + 3)
                    .is_some_and(|s| s.iter().all(u8::is_ascii_hexdigit))
        })
    {
        return None;
    }
    let mut fields = BTreeMap::new();
    for (key, val) in url::form_urlencoded::parse(bytes) {
        if fields.len() >= 12 || key.is_empty() || fields.insert(key, val).is_some() {
            return None;
        }
    }
    if fields.get("state")? != state {
        return None;
    }
    match (fields.get("code"), fields.get("error")) {
        (Some(code), None)
            if (1..=4096).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_graphic()) =>
        {
            Some(Received::Code(code.to_string()))
        }
        (None, Some(_)) => Some(Received::Denied),
        _ => None,
    }
}

pub(super) fn read_form(input: &mut impl Read, port: u16, state: &str) -> Option<Received> {
    let mut data = Vec::with_capacity(2048);
    let mut chunk = [0; 2048];
    let mut previous = 0;
    let end = loop {
        let n = input.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&chunk[..n]);
        if let Some(index) = data[previous..].windows(4).position(|s| s == b"\r\n\r\n") {
            break previous + index + 4;
        }
        if data.len() >= LIMIT {
            return None;
        }
        previous = data.len().saturating_sub(3);
    };
    if end > LIMIT {
        return None;
    }
    let count = parse_post(&data[..end], port)?;
    let done = data.len();
    if done > end + count {
        return None;
    }
    data.resize(end + count, 0);
    input.read_exact(&mut data[done..]).ok()?;
    parse_form(&data[end..], state)
}

// Limit overall input time as well as idle time. One slow connection cannot
// leave the listener open past expiry or hold the sign-in after cancellation.
struct Timed<'a> {
    stream: &'a mut TcpStream,
    until: Instant,
    attempt: &'a Attempt,
}

impl Read for Timed<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if !self.attempt.active() || Instant::now() >= self.until {
            return Ok(0);
        }
        self.stream.read(buf)
    }
}

fn respond(stream: &mut TcpStream, valid: bool) {
    let (status, msg) = if valid {
        ("200 OK", "Return to Companion. You can close this tab.")
    } else {
        (
            "400 Bad Request",
            "This sign-in request is invalid or expired. Return to Companion.",
        )
    };
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    let _=write!(stream,"HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n\r\n{msg}",msg.len());
}

pub(super) fn wait_for_callback(
    server: TcpListener,
    port: u16,
    state: &str,
    attempt: &Attempt,
    deadline: Instant,
) -> Result<String, &'static str> {
    while Instant::now() < deadline && attempt.active() {
        let mut connection = match server.accept() {
            Ok((s, addr)) if addr.ip() == Ipv4Addr::LOCALHOST => s,
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(40));
                continue;
            }
            Err(_) => return Err(FAILED),
        };
        connection.set_nonblocking(false).map_err(|_| FAILED)?;
        connection
            .set_read_timeout(Some(Duration::from_millis(400)))
            .map_err(|_| FAILED)?;
        let mut input = Timed {
            stream: &mut connection,
            until: deadline.min(Instant::now() + Duration::from_secs(2)),
            attempt,
        };
        let received = read_form(&mut input, port, state);
        respond(&mut connection, received.is_some());
        match received {
            Some(Received::Code(code)) if attempt.active() && Instant::now() < deadline => {
                return Ok(code)
            }
            Some(_) => return Err(CANCELLED),
            None => continue,
        }
    }
    Err(if attempt.active() {
        "Company sign-in expired. Please try again."
    } else {
        CANCELLED
    })
}
