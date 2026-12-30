//! Owned, finite loopback fixture. Authentication is disabled on the client.
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub(crate) fn serve(
    count: usize,
    respond: impl Fn(TcpStream, String) + Send + Sync + 'static,
) -> (u16, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let respond = std::sync::Arc::new(respond);
    let task = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut children = Vec::new();
        while children.len() < count {
            match listener.accept() {
                Ok((socket, _)) => children.push(respond_task(socket, respond.clone())),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "fixture connection deadline");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("{error}"),
            }
        }
        for child in children {
            child.join().unwrap();
        }
    });
    (port, task)
}

fn respond_task(
    mut socket: TcpStream,
    respond: Arc<impl Fn(TcpStream, String) + Send + Sync + 'static>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        // Winsock can inherit the listener's nonblocking mode. Each accepted
        // request uses its own finite blocking read/write deadlines instead.
        socket.set_nonblocking(false).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        socket
            .set_write_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut input = [0u8; 8192];
        let mut size = 0;
        while !input[..size].windows(4).any(|part| part == b"\r\n\r\n") {
            let n = socket.read(&mut input[size..]).unwrap();
            assert!(n > 0);
            size += n;
        }
        let request = String::from_utf8(input[..size].to_vec()).unwrap();
        assert!(!request.to_ascii_lowercase().contains("authorization:"));
        respond(socket, request);
    })
}

/// Keep accepting unexpected requests until the synchronous client has returned.
pub(crate) fn serve_until_finished(
    finished: mpsc::Receiver<()>,
    respond: impl Fn(TcpStream, String) + Send + Sync + 'static,
) -> (u16, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let respond = Arc::new(respond);
    let task = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut children = Vec::new();
        let mut done = false;
        loop {
            done |= finished.try_recv().is_ok();
            match listener.accept() {
                Ok((socket, _)) => {
                    assert!(children.len() < 8, "fixture request bound");
                    children.push(respond_task(socket, respond.clone()));
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    // Drain already queued requests even after completion.
                    if done {
                        break;
                    }
                    assert!(Instant::now() < deadline, "fixture completion deadline");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("{error}"),
            }
        }
        for child in children {
            child.join().unwrap();
        }
    });
    (port, task)
}

pub(crate) fn json(socket: &mut TcpStream) {
    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
}

#[test]
fn accepted_nonblocking_socket_waits_for_delayed_request() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let (socket, _) = listener.accept().unwrap();
    // Reproduce the mode inherited from the fixture's nonblocking listener.
    socket.set_nonblocking(true).unwrap();
    let worker = respond_task(
        socket,
        Arc::new(|mut socket: TcpStream, request: String| {
            assert!(request.starts_with("GET /policy "));
            json(&mut socket);
        }),
    );
    thread::sleep(Duration::from_millis(50));
    client
        .write_all(b"GET /policy HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .unwrap();
    let mut response = Vec::new();
    client.read_to_end(&mut response).unwrap();
    worker.join().unwrap();
    assert!(response.starts_with(b"HTTP/1.1 200 OK\r\n"));
}

/// A persistent peer returns the number of TCP connections used for finite reads.
pub(crate) fn persistent(count: usize) -> (u16, JoinHandle<usize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut received = 0;
        let mut connections = 0;
        while received < count {
            assert!(Instant::now() < deadline, "persistent fixture deadline");
            let mut socket = match listener.accept() {
                Ok((socket, _)) => socket,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                }
                Err(error) => panic!("{error}"),
            };
            connections += 1;
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            while received < count {
                let mut input = Vec::new();
                let mut byte = [0];
                while !input.ends_with(b"\r\n\r\n") {
                    match socket.read(&mut byte) {
                        Ok(0) => break,
                        Ok(_) => input.push(byte[0]),
                        Err(error)
                            if matches!(
                                error.kind(),
                                std::io::ErrorKind::ConnectionReset
                                    | std::io::ErrorKind::TimedOut
                                    | std::io::ErrorKind::WouldBlock
                            ) =>
                        {
                            break
                        }
                        Err(error) => panic!("{error}"),
                    }
                    assert!(input.len() < 8192, "fixture header limit");
                }
                if input.is_empty() {
                    break;
                }
                assert!(input.ends_with(b"\r\n\r\n"));
                let text = String::from_utf8(input).unwrap().to_ascii_lowercase();
                assert!(text.starts_with("get /policy ") && !text.contains("authorization:"));
                socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\n{}").unwrap();
                received += 1;
            }
        }
        connections
    });
    (port, task)
}
