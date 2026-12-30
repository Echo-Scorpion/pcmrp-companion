use crate::{windows, Enrollment, HttpLane, Reply, Request, Surface};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[cfg(test)]
#[path = "client/installed_drawing_tests.rs"]
mod installed_drawing_tests;

struct Permit(Arc<AtomicUsize>);
impl Permit {
    fn acquire(count: &Arc<AtomicUsize>) -> Result<Self, &'static str> {
        Self::acquire_up_to(count, 2)
    }

    fn acquire_up_to(count: &Arc<AtomicUsize>, limit: usize) -> Result<Self, &'static str> {
        count
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                (value < limit).then_some(value + 1)
            })
            .map_err(|_| "Pilot request capacity occupied")?;
        Ok(Self(count.clone()))
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

enum StreamFailure {
    Refused(u16),
    Unavailable,
}
type Message = Result<Option<Vec<u8>>, StreamFailure>;
struct Stream {
    owner: String,
    cancelled: Arc<AtomicBool>,
    receiver: Mutex<mpsc::Receiver<Message>>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}
#[derive(Default)]
struct Registry {
    streams: HashMap<Uuid, Arc<Stream>>,
    closed_windows: HashSet<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    pub body_base64: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
}

pub struct Client {
    enrollment: Enrollment,
    endpoint: windows::Endpoint,
    short: Arc<AtomicUsize>,
    employee_account: Arc<AtomicUsize>,
    content: Arc<AtomicUsize>,
    policy_read: Arc<AtomicUsize>,
    classification: Arc<AtomicUsize>,
    streaming: Arc<AtomicUsize>,
    registry: Mutex<Registry>,
}

impl Client {
    pub fn new(bytes: &[u8]) -> Result<Self, &'static str> {
        Self::enrolled(Enrollment::parse(bytes)?)
    }

    pub fn new_service(bytes: &[u8]) -> Result<Self, &'static str> {
        Self::enrolled(Enrollment::parse_service(bytes)?)
    }

    fn enrolled(enrollment: Enrollment) -> Result<Self, &'static str> {
        let endpoint = windows::Endpoint::enrolled(&enrollment)?;
        Ok(Self {
            enrollment,
            endpoint,
            short: Arc::new(AtomicUsize::new(0)),
            employee_account: Arc::new(AtomicUsize::new(0)),
            content: Arc::new(AtomicUsize::new(0)),
            policy_read: Arc::new(AtomicUsize::new(0)),
            classification: Arc::new(AtomicUsize::new(0)),
            streaming: Arc::new(AtomicUsize::new(0)),
            registry: Mutex::new(Registry::default()),
        })
    }

    pub fn instance_id(&self) -> Uuid {
        self.enrollment.instance_id
    }

    #[cfg(test)]
    pub(crate) fn service_fixture(port: u16, instance: Uuid) -> Self {
        let enrollment = serde_json::to_vec(&serde_json::json!({"version":2,"contract":"companion-v1",
            "instanceId":instance,"host":"192.168.1.8","port":18450,"certificateSha256":"AB".repeat(32)})).unwrap();
        let mut client = Self::new_service(&enrollment).unwrap();
        client.endpoint = windows::Endpoint::service_loopback(port);
        client
    }

    #[cfg(test)]
    pub(crate) fn employee_fixture(port: u16, instance: Uuid) -> Self {
        let mut client = Self::service_fixture(port, instance);
        client.endpoint = windows::Endpoint::employee_loopback(port, instance);
        client
    }

    /// Call on a blocking worker. The permit belongs to actual WinHTTP work,
    /// never the UI waiter: losing that waiter cannot make a third slot available.
    pub fn http(&self, request: Request) -> Result<Reply, &'static str> {
        if request.path.starts_with("/auth/") {
            return Err("Use the employee account dialog");
        }
        self.http_inner(request)
    }

    pub(crate) fn http_inner(&self, request: Request) -> Result<Reply, &'static str> {
        request.validate_for(self.enrollment.surface)?;
        if request.is_stream() {
            return Err("Use the bounded stream interface");
        }
        let lane = request.http_lane(self.enrollment.surface == Surface::Companion);
        let count = match lane {
            HttpLane::Ordinary if request.path.starts_with("/auth/") => &self.employee_account,
            HttpLane::Ordinary => &self.short,
            HttpLane::OriginalContent => &self.content,
            HttpLane::PolicyRead => &self.policy_read,
            HttpLane::Classification => &self.classification,
        };
        let permit = Permit::acquire_up_to(count, lane.limit()).map_err(|error| match lane {
            HttpLane::Ordinary => error,
            _ => "Native service capacity occupied",
        })?;
        let mut status = 0;
        let mut headers = BTreeMap::new();
        let mut content = Vec::new();
        self.endpoint
            .exchange(
                &request,
                &AtomicBool::new(false),
                Some(Box::new(permit)),
                |code, metadata| {
                    status = code;
                    headers = metadata;
                    Ok(())
                },
                |bytes| {
                    content.extend_from_slice(bytes);
                    Ok(())
                },
            )
            .map_err(|_| "Pilot service request failed; no automatic retry")?;
        if request.path.ends_with("/artifact") && status == 200 {
            verify_artifact(&headers, &content)?;
        } else if serde_json::from_slice::<serde_json::Value>(&content).is_err() {
            return Err("Pilot response is not valid JSON");
        }
        Ok(Reply {
            status,
            headers,
            body_base64: STANDARD.encode(content),
        })
    }

    /// Registration returns before network work. The caller can immediately
    /// cancel the opaque subscription while WinHTTP is opening its connection.
    pub fn open(&self, owner: &str, request: Request) -> Result<Uuid, &'static str> {
        request.validate_for(self.enrollment.surface)?;
        if !request.is_stream() || owner.is_empty() {
            return Err("Invalid pilot subscription");
        }
        let permit = Permit::acquire(&self.streaming)?;
        let (sender, receiver) = mpsc::sync_channel(1);
        let cancelled = Arc::new(AtomicBool::new(false));
        let stream = Arc::new(Stream {
            owner: owner.into(),
            cancelled: cancelled.clone(),
            receiver: Mutex::new(receiver),
        });
        let identity = Uuid::new_v4();
        {
            let mut registry = self
                .registry
                .lock()
                .map_err(|_| "Pilot registry unavailable")?;
            if registry.closed_windows.contains(owner) {
                return Err("Pilot window has closed");
            }
            let streams = &mut registry.streams;
            // A completed worker can still hold an unread authorization refusal.
            // Keep the bounded handle until its owner reads the terminal result
            // or closes it; another window must not erase that evidence.
            if streams.len() >= 2 {
                return Err("Pilot stream registry occupied");
            }
            streams.insert(identity, stream);
        }
        let endpoint = self.endpoint.clone();
        let spawn = std::thread::Builder::new()
            .name("pilot-events".into())
            .spawn(move || {
                let mut refusal = None;
                let result = endpoint.exchange(
                    &request,
                    &cancelled,
                    Some(Box::new(permit)),
                    |status, _| {
                        if status == 200 {
                            Ok(())
                        } else {
                            refusal = Some(status);
                            Err(io::Error::other("Pilot stream was refused"))
                        }
                    },
                    |bytes| send(&sender, Ok(Some(bytes.to_vec())), &cancelled),
                );
                let end = result.map(|()| None).map_err(|_| {
                    refusal.map_or(StreamFailure::Unavailable, StreamFailure::Refused)
                });
                let _ = send(&sender, end, &cancelled);
            });
        if spawn.is_err() {
            self.registry
                .lock()
                .map_err(|_| "Pilot registry unavailable")?
                .streams
                .remove(&identity);
            return Err("Pilot stream worker unavailable");
        }
        Ok(identity)
    }

    pub fn read(&self, owner: &str, identity: Uuid) -> Result<Chunk, &'static str> {
        let stream = {
            let registry = self
                .registry
                .lock()
                .map_err(|_| "Pilot registry unavailable")?;
            let stream = registry
                .streams
                .get(&identity)
                .ok_or("Pilot subscription ended")?;
            if stream.owner != owner {
                return Err("Pilot subscription belongs to another window");
            }
            stream.clone()
        };
        // Concurrent reads of one subscription are rejected, not queued.
        let receiver = stream
            .receiver
            .try_lock()
            .map_err(|_| "Pilot stream read already active")?;
        if stream.cancelled.load(Ordering::Acquire) {
            return Err("Pilot subscription ended");
        }
        let message = receiver.recv_timeout(Duration::from_secs(5));
        match message {
            Ok(Ok(Some(bytes))) => Ok(Chunk {
                body_base64: STANDARD.encode(bytes),
                done: false,
                status: None,
            }),
            Ok(Ok(None)) => {
                self.close(owner, identity)?;
                Ok(Chunk {
                    body_base64: String::new(),
                    done: true,
                    status: None,
                })
            }
            Ok(Err(StreamFailure::Refused(status))) => {
                self.close(owner, identity)?;
                Ok(Chunk {
                    body_base64: String::new(),
                    done: true,
                    status: Some(status),
                })
            }
            _ => {
                self.close(owner, identity)?;
                Err("Pilot stream ended; reload canonical state")
            }
        }
    }

    pub fn close(&self, owner: &str, identity: Uuid) -> Result<(), &'static str> {
        let mut registry = self
            .registry
            .lock()
            .map_err(|_| "Pilot registry unavailable")?;
        let streams = &mut registry.streams;
        if let Some(stream) = streams.get(&identity) {
            if stream.owner != owner {
                return Err("Pilot subscription belongs to another window");
            }
            stream.cancelled.store(true, Ordering::Release);
            streams.remove(&identity);
        }
        Ok(())
    }

    pub fn close_window(&self, owner: &str) {
        if let Ok(mut registry) = self.registry.lock() {
            registry.closed_windows.insert(owner.into());
            registry.streams.retain(|_, stream| {
                if stream.owner == owner {
                    stream.cancelled.store(true, Ordering::Release);
                    false
                } else {
                    true
                }
            });
        }
    }
}
impl Drop for Client {
    fn drop(&mut self) {
        if let Ok(registry) = self.registry.lock() {
            for stream in registry.streams.values() {
                stream.cancelled.store(true, Ordering::Release);
            }
        }
    }
}

fn send(
    sender: &mpsc::SyncSender<Message>,
    mut value: Message,
    cancelled: &AtomicBool,
) -> io::Result<()> {
    let started = Instant::now();
    loop {
        if cancelled.load(Ordering::Acquire) || started.elapsed() >= Duration::from_secs(1) {
            return Err(io::Error::other("Pilot subscriber stopped consuming"));
        }
        match sender.try_send(value) {
            Ok(()) => return Ok(()),
            Err(mpsc::TrySendError::Full(unsent)) => value = unsent,
            Err(mpsc::TrySendError::Disconnected(_)) => {
                return Err(io::Error::other("Pilot subscriber disconnected"))
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub(crate) fn verify_artifact(
    headers: &BTreeMap<String, String>,
    content: &[u8],
) -> Result<(), &'static str> {
    let expected = headers
        .get("X-PCMRP-Artifact-Sha256")
        .ok_or("Missing artifact hash")?;
    let pages = headers
        .get("X-PCMRP-Artifact-Pages")
        .ok_or("Missing artifact page count")?;
    let length = headers
        .get("Content-Length")
        .ok_or("Missing artifact length")?;
    if content.is_empty()
        || content.len() > 1_048_576
        || !content.starts_with(b"%PDF-")
        || length != &content.len().to_string()
        || !matches!(pages.as_str(), "1" | "2" | "3" | "4")
        || expected != &format!("{:x}", Sha256::digest(content))
    {
        return Err("Pilot artifact verification failed");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_server;
    use std::io::Write;

    fn client(port: u16) -> Arc<Client> {
        let bytes = serde_json::to_vec(&serde_json::json!({"version":1,
            "instanceId":Uuid::new_v4(), "host":"192.168.1.8", "port":18448,
            "certificateSha256":"AB".repeat(32)}))
        .unwrap();
        let mut client = Client::new(&bytes).unwrap();
        client.endpoint = windows::Endpoint::loopback(port);
        Arc::new(client)
    }

    fn request(path: &str) -> Request {
        Request {
            method: "GET".into(),
            path: path.into(),
            contract: "pilot-v2".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: String::new(),
            body: String::new(),
        }
    }

    #[test]
    fn classification_dispatches_once_with_two_inventory_reads_and_a_policy_read_in_flight() {
        let (arrived, incoming) = mpsc::channel();
        let (finished, done) = mpsc::channel();
        let (port, server) = test_server::serve_until_finished(done, move |mut socket, input| {
            let (release, wait) = mpsc::channel();
            arrived.send((input, release)).unwrap();
            wait.recv_timeout(Duration::from_secs(4)).unwrap();
            test_server::json(&mut socket);
        });
        let client = Client::service_fixture(port, Uuid::new_v4());
        let policy = Request {
            contract: "companion-v1".into(),
            ..request("/policy")
        };
        let inventory = Request {
            path: "/inventory/query".into(),
            method: "POST".into(),
            content_type: "application/json".into(),
            body: "{}".into(),
            ..policy.clone()
        };
        let save = Request {
            path: "/policy/classifications".into(),
            command_id: Uuid::new_v4().to_string(),
            ..inventory.clone()
        };
        std::thread::scope(|scope| {
            let client = &client;
            let mut releases = Vec::new();
            let mut workers = Vec::new();
            for expected in [&inventory, &inventory, &policy, &save] {
                workers.push(scope.spawn(move || client.http(expected.clone())));
                let (input, release) = incoming.recv_timeout(Duration::from_secs(3)).unwrap();
                assert!(input.starts_with(&format!("{} {} ", expected.method, expected.path)));
                if !expected.command_id.is_empty() {
                    assert!(input.to_ascii_lowercase().contains(&expected.command_id));
                }
                releases.push(release);
            }
            assert_eq!(
                client.http(inventory.clone()).err(),
                Some("Pilot request capacity occupied")
            );
            assert_eq!(
                client.http(policy.clone()).err(),
                Some("Native service capacity occupied")
            );
            assert_eq!(
                client.http(save.clone()).err(),
                Some("Native service capacity occupied")
            );
            for release in releases {
                release.send(()).unwrap();
            }
            for worker in workers {
                assert_eq!(worker.join().unwrap().unwrap().status, 200);
            }
        });
        finished.send(()).unwrap();
        server.join().unwrap();
        assert!(
            incoming.try_recv().is_err(),
            "No rejected request reached the server"
        );
    }

    #[test]
    fn settled_reads_reuse_the_enrolled_clients_connection_across_workers() {
        let (port, server) = test_server::persistent(3);
        let client = client(port);
        for _ in 0..3 {
            let worker = client.clone();
            let reply = std::thread::spawn(move || worker.http(request("/policy")))
                .join()
                .unwrap()
                .unwrap();
            assert_eq!(reply.status, 200);
        }
        assert_eq!(server.join().unwrap(), 1, "settled reads reopened TCP");
    }

    #[test]
    fn service_response_bound_is_separate_from_the_pilot_limit() {
        let (port, server) = test_server::serve(2, |mut socket, _| {
            let body = serde_json::json!({"synthetic":"x".repeat(20_000)}).to_string();
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
            let _ = socket.write_all(body.as_bytes());
        });
        let bytes=serde_json::to_vec(&serde_json::json!({"version":2,"contract":"companion-v1",
            "instanceId":Uuid::new_v4(),"host":"192.168.1.8","port":18450,"certificateSha256":"AB".repeat(32)})).unwrap();
        let mut service = Client::new_service(&bytes).unwrap();
        service.endpoint = windows::Endpoint::service_loopback(port);
        let input = Request {
            contract: "companion-v1".into(),
            ..request("/policy")
        };
        assert!(service.http(request("/policy")).is_err());
        assert_eq!(service.http(input).unwrap().status, 200);
        assert!(client(port).http(request("/policy")).is_err());
        server.join().unwrap();
    }

    #[test]
    fn drawing_tcp_interruption_preserves_partial_evidence_and_existing_copy() {
        use crate::{DrawingSelection, DrawingStore};
        use serde_json::{json, Value};
        use std::fs;
        use std::io::Read;

        let instance = Uuid::new_v4();
        let resource = Uuid::new_v4();
        let context = json!({"instance_id":instance,"actor_sid":"S-1-5-21-1-2-3-1001"});
        let chunk = 8 * 1024 * 1024;
        let original = vec![37u8; chunk + 23];
        let selection = |item: &str, bytes: &[u8]| {
            serde_json::from_value::<DrawingSelection>(json!({"context":context,
                "resource_id":resource,"generation_id":"a".repeat(64),"item_id":item,
                "sha256":format!("{:x}",Sha256::digest(bytes)),"byte_length":bytes.len()}))
            .unwrap()
        };
        let selected = selection("interrupted-original", &original);
        let prior_bytes = b"already verified original";
        let prior = selection("retained-original", prior_bytes);
        let response = |selected: &DrawingSelection, bytes: &[u8], offset: usize| {
            let end = (offset + chunk).min(bytes.len());
            json!({"contract":"companion-v1","context":selected.context,
                "resource_id":selected.resource_id,"generation_id":selected.generation_id,
                "item_id":selected.item_id,"sha256":selected.sha256,"byte_length":selected.byte_length,
                "offset":offset,"next_offset":(end < bytes.len()).then_some(end),
                "data_base64":STANDARD.encode(&bytes[offset..end])})
            .to_string()
        };
        let responses = [
            (prior.clone(), 0, response(&prior, prior_bytes, 0)),
            (selected.clone(), 0, response(&selected, &original, 0)),
            (
                selected.clone(),
                chunk,
                response(&selected, &original, chunk),
            ),
        ];
        let calls = Arc::new(AtomicUsize::new(0));
        let observed = calls.clone();
        let (finished, completion) = mpsc::channel();
        let (port, server) = test_server::serve_until_finished(
            completion,
            move |mut socket, input| {
                let index = observed.fetch_add(1, Ordering::SeqCst);
                assert!(index < responses.len(), "unexpected drawing retry");
                let (expected, offset, response) = &responses[index];
                assert!(input.starts_with("POST /library/content "));
                let (headers, received) = input.split_once("\r\n\r\n").unwrap();
                let length: usize = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse().unwrap())
                    })
                    .unwrap();
                let mut body = received.as_bytes().to_vec();
                let received = body.len();
                body.resize(length, 0);
                socket.read_exact(&mut body[received..]).unwrap();
                let request: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(request["item_id"], expected.item_id);
                assert_eq!(request["generation_id"], expected.generation_id);
                assert_eq!(request["sha256"], expected.sha256);
                assert_eq!(request["offset"], *offset);
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",response.len()).unwrap();
                let sent = if index == 2 {
                    // A real native WinHTTP read receives an incomplete body after
                    // a complete first PDF chunk, rather than an injected error.
                    &response.as_bytes()[..response.len() / 2]
                } else {
                    response.as_bytes()
                };
                socket.write_all(sent).unwrap();
                socket.flush().unwrap();
            },
        );
        let enrollment = serde_json::to_vec(&json!({"version":2,"contract":"companion-v1",
            "instanceId":instance,"host":"192.168.1.8","port":18450,
            "certificateSha256":"AB".repeat(32)}))
        .unwrap();
        let mut client = Client::new_service(&enrollment).unwrap();
        // The fixed test-only endpoint disables authentication and TLS. No
        // credentials or trust changes are involved in this loopback test.
        client.endpoint = windows::Endpoint::service_loopback(port);
        let root = std::env::temp_dir().join(format!("pcmrp-drawing-tcp-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        {
            let store = DrawingStore::new(&root, instance).unwrap();
            store.retain(&client, &prior).unwrap();
            assert!(store.retain(&client, &selected).is_err());
            finished.send(()).unwrap();
            server.join().unwrap();
            assert_eq!(calls.load(Ordering::SeqCst), 3);
            assert_eq!(client.short.load(Ordering::Acquire), 0);
            assert!(!store.available(&selected).unwrap());
            assert!(store.open(&selected, true).is_err());
            assert!(store.available(&prior).unwrap());
            // A verified old copy remains reusable without a live peer.
            store.retain(&client, &prior).unwrap();
            let directory = root.join("service/drawings").join(instance.to_string());
            let pending: Vec<_> = fs::read_dir(&directory)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| {
                    path.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("pending-")
                })
                .collect();
            assert_eq!(pending.len(), 1);
            assert_eq!(
                fs::metadata(pending[0].join("drawing.pdf")).unwrap().len(),
                chunk as u64
            );
            assert!(!pending[0].join("manifest.json").exists());
        }
        assert_eq!(root.parent(), Some(std::env::temp_dir().as_path()));
        assert!(root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("pcmrp-drawing-tcp-"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn completion_fixture_keeps_accepting_beyond_three_expected_requests() {
        let (finished, completion) = mpsc::channel();
        let count = Arc::new(AtomicUsize::new(0));
        let observed = count.clone();
        let (port, server) = test_server::serve_until_finished(completion, move |mut socket, _| {
            observed.fetch_add(1, Ordering::SeqCst);
            test_server::json(&mut socket);
        });
        let client = client(port);
        for _ in 0..4 {
            assert!(client.http(request("/policy")).is_ok());
        }
        finished.send(()).unwrap();
        server.join().unwrap();
        assert_eq!(count.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn service_drawing_download_uses_native_transport_and_preserves_original() {
        use crate::library::{DrawingContext, DrawingSelection, DrawingStore};
        use std::io::Read;
        let instance = Uuid::new_v4();
        let bytes = vec![29u8; 8 * 1024 * 1024 + 37];
        let selected = DrawingSelection {
            context: DrawingContext {
                instance_id: instance.to_string(),
                actor_sid: "S-1-5-21-1-2-3-1001".into(),
            },
            resource_id: Uuid::new_v4().to_string(),
            generation_id: "a".repeat(64),
            item_id: "fixture-item".into(),
            sha256: format!("{:x}", Sha256::digest(&bytes)),
            byte_length: bytes.len() as u64,
        };
        let expected = selected.clone();
        let (port, server) = test_server::serve(2, move |mut socket, input| {
            let (headers, body) = input.split_once("\r\n\r\n").unwrap();
            assert!(headers.starts_with("POST /library/content "));
            let length: usize = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length: ")
                        .map(str::to_owned)
                })
                .unwrap()
                .parse()
                .unwrap();
            let mut body = body.as_bytes().to_vec();
            let mut remaining = vec![0; length - body.len()];
            socket.read_exact(&mut remaining).unwrap();
            body.extend(remaining);
            let query: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(query["generation_id"], expected.generation_id);
            assert_eq!(query["sha256"], expected.sha256);
            let offset = query["offset"].as_u64().unwrap() as usize;
            assert!(offset == 0 || offset == 8 * 1024 * 1024);
            let end = (offset + 8 * 1024 * 1024).min(bytes.len());
            let body=serde_json::json!({"contract":"companion-v1","context":expected.context,
                "resource_id":expected.resource_id,"generation_id":expected.generation_id,"item_id":expected.item_id,
                "sha256":expected.sha256,"byte_length":bytes.len(),"offset":offset,
                "next_offset":(end<bytes.len()).then_some(end),"data_base64":STANDARD.encode(&bytes[offset..end])}).to_string();
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
            socket.write_all(body.as_bytes()).unwrap();
        });
        let enrollment=serde_json::to_vec(&serde_json::json!({"version":2,"contract":"companion-v1",
            "instanceId":instance,"host":"192.168.1.8","port":18450,"certificateSha256":"AB".repeat(32)})).unwrap();
        let mut service = Client::new_service(&enrollment).unwrap();
        service.endpoint = windows::Endpoint::service_loopback(port);
        let root = std::env::temp_dir().join(format!("pcmrp-native-drawing-{}", Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        {
            let store = DrawingStore::new(&root, instance).unwrap();
            store.retain(&service, &selected).unwrap();
            assert!(store.available(&selected).unwrap());
            assert!(store.retain(&client(port), &selected).is_err());
        }
        server.join().unwrap();
        assert_eq!(root.parent(), Some(std::env::temp_dir().as_path()));
        assert!(root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("pcmrp-native-drawing-"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn two_live_streams_do_not_block_reads_and_only_the_owner_can_cancel() {
        let (arrived, arrivals) = mpsc::channel();
        let (port, server) = test_server::serve(3, move |mut socket, input| {
            if input.starts_with("GET /events ") {
                socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: heartbeat\n\n").unwrap();
                arrived.send(()).unwrap();
                // Keep the response open until the client's socket timeout.
                std::thread::sleep(Duration::from_millis(1400));
            } else {
                test_server::json(&mut socket);
            }
        });
        let client = client(port);
        let a = client.open("one", request("/events")).unwrap();
        let b = client.open("two", request("/events")).unwrap();
        for _ in 0..2 {
            arrivals.recv_timeout(Duration::from_secs(3)).unwrap();
        }
        assert!(client.open("three", request("/events")).is_err());
        assert!(client.read("two", a).is_err());
        assert!(client.close("two", a).is_err());
        assert_eq!(client.http(request("/policy")).unwrap().status, 200);
        assert!(!client.read("one", a).unwrap().done);
        let reader = client.clone();
        let reading = std::thread::spawn(move || reader.read("one", a));
        std::thread::sleep(Duration::from_millis(30));
        let began = Instant::now();
        client.close("one", a).unwrap();
        assert!(reading.join().unwrap().is_err());
        assert!(began.elapsed() < Duration::from_secs(2));
        client.close_window("two");
        assert!(client.read("two", b).is_err());
        server.join().unwrap();
        let cleanup_deadline = Instant::now() + Duration::from_secs(2);
        while client.streaming.load(Ordering::Acquire) != 0 {
            assert!(
                Instant::now() < cleanup_deadline,
                "owned worker did not stop"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(client.streaming.load(Ordering::Acquire), 0);
        assert_eq!(
            client.open("two", request("/events")),
            Err("Pilot window has closed")
        );
    }

    #[test]
    fn refused_stream_retains_http_status_and_closes_its_handle() {
        for status in [401, 403, 426, 503] {
            let (port, server) = test_server::serve(1, move |mut socket, _| {
                write!(socket, "HTTP/1.1 {status} Refused\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}")
                    .unwrap();
            });
            let client = client(port);
            let stream = client.open("one", request("/events")).unwrap();
            let chunk = client.read("one", stream).unwrap();
            assert_eq!(chunk.status, Some(status));
            assert!(chunk.done && chunk.body_base64.is_empty());
            assert!(client.read("one", stream).is_err());
            server.join().unwrap();
        }
    }

    #[test]
    fn opening_another_stream_cannot_evict_an_unread_refusal() {
        let (port, server) = test_server::serve(2, |mut socket, _| {
            socket.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let client = client(port);
        let first = client.open("one", request("/events")).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while client.streaming.load(Ordering::Acquire) != 0 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        let second = client.open("two", request("/events")).unwrap();
        assert_eq!(client.read("one", first).unwrap().status, Some(403));
        assert_eq!(client.read("two", second).unwrap().status, Some(403));
        server.join().unwrap();
    }

    #[test]
    fn a_slow_consumer_loses_its_worker_without_unbounded_buffering() {
        let (port, server) = test_server::serve(1, |mut socket, _| {
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").unwrap();
            let _ = socket.write_all(&vec![b'x'; 65_536]);
        });
        let client = client(port);
        let stream = client.open("one", request("/events")).unwrap();
        let deadline = Instant::now() + Duration::from_secs(4);
        while client.streaming.load(Ordering::Acquire) != 0 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        // At most one bounded chunk survived, then the dead worker is explicit.
        assert!(
            STANDARD
                .decode(client.read("one", stream).unwrap().body_base64)
                .unwrap()
                .len()
                <= 8192
        );
        assert!(client.read("one", stream).is_err());
        server.join().unwrap();
    }
    #[test]
    fn artifacts_require_exact_bytes_length_hash_and_page_bound() {
        let pdf = b"%PDF-1.4\nsynthetic";
        let headers = BTreeMap::from([
            ("Content-Length".into(), pdf.len().to_string()),
            ("X-PCMRP-Artifact-Pages".into(), "1".into()),
            (
                "X-PCMRP-Artifact-Sha256".into(),
                format!("{:x}", Sha256::digest(pdf)),
            ),
        ]);
        assert!(verify_artifact(&headers, pdf).is_ok());
        assert!(verify_artifact(&headers, b"%PDF-1.4\nchanged").is_err());
        let mut wrong = headers.clone();
        wrong.insert("X-PCMRP-Artifact-Pages".into(), "5".into());
        assert!(verify_artifact(&wrong, pdf).is_err());
    }
    #[test]
    fn independent_lanes_hold_their_permits_until_work_releases_them() {
        let short = Arc::new(AtomicUsize::new(0));
        let streams = Arc::new(AtomicUsize::new(0));
        let first = Permit::acquire(&short).unwrap();
        let _second = Permit::acquire(&short).unwrap();
        assert!(Permit::acquire(&short).is_err());
        let _stream = Permit::acquire(&streams).unwrap();
        drop(first);
        assert!(Permit::acquire(&short).is_ok());
    }

    #[test]
    fn mixed_document_downloads_leave_actual_inventory_transport_available() {
        let released = Arc::new(AtomicBool::new(false));
        let peer_release = released.clone();
        let (entered, observed) = mpsc::channel();
        let (finished, done) = mpsc::channel();
        let (port, server) = test_server::serve_until_finished(done, move |mut socket, request| {
            if request.starts_with("POST /reports/pdf-content ")
                || request.starts_with("POST /work-orders/pdf-content ")
            {
                entered.send(()).unwrap();
                let deadline = Instant::now() + Duration::from_secs(3);
                while !peer_release.load(Ordering::Acquire) {
                    assert!(Instant::now() < deadline, "original read was not released");
                    std::thread::sleep(Duration::from_millis(5));
                }
            } else {
                assert!(request.starts_with("POST /inventory/query "));
            }
            test_server::json(&mut socket);
        });
        let bytes = serde_json::to_vec(&serde_json::json!({"version":2,"contract":"companion-v1",
            "instanceId":Uuid::new_v4(),"host":"192.168.1.8","port":18450,"certificateSha256":"AB".repeat(32)})).unwrap();
        let mut enrolled = Client::new_service(&bytes).unwrap();
        enrolled.endpoint = windows::Endpoint::service_loopback(port);
        let service = Arc::new(enrolled);
        let original = Request {
            method: "POST".into(),
            path: "/reports/pdf-content".into(),
            contract: "companion-v1".into(),
            command_id: String::new(),
            cursor: String::new(),
            content_type: "application/json".into(),
            body: "{}".into(),
        };
        let readers: Vec<_> = (0..2)
            .map(|index| {
                let service = service.clone();
                let request = Request {
                    path: if index == 0 {
                        "/reports/pdf-content"
                    } else {
                        "/work-orders/pdf-content"
                    }
                    .into(),
                    ..original.clone()
                };
                std::thread::spawn(move || service.http(request))
            })
            .collect();
        observed.recv_timeout(Duration::from_secs(3)).unwrap();
        observed.recv_timeout(Duration::from_secs(3)).unwrap();
        let excess = service.http(Request {
            path: "/work-orders/pdf-content".into(),
            ..original.clone()
        });
        let lookup = service.http(Request {
            path: "/inventory/query".into(),
            ..original.clone()
        });
        released.store(true, Ordering::Release);
        let replies: Vec<_> = readers
            .into_iter()
            .map(|reader| reader.join().unwrap())
            .collect();
        let resumed = service.http(original);
        finished.send(()).unwrap();
        server.join().unwrap();
        assert!(excess.is_err(), "a third original read bypassed capacity");
        assert_eq!(
            lookup.map(|reply| reply.status),
            Ok(200),
            "original reads occupied Inventory transport"
        );
        assert!(replies
            .into_iter()
            .all(|reply| reply.is_ok_and(|value| value.status == 200)));
        assert_eq!(resumed.map(|reply| reply.status), Ok(200));
    }
    #[test]
    fn cancelled_consumer_does_not_wait_for_a_full_channel() {
        let (sender, _receiver) = mpsc::sync_channel(1);
        sender.send(Ok(Some(vec![1]))).unwrap();
        let started = Instant::now();
        assert!(send(&sender, Ok(None), &AtomicBool::new(true)).is_err());
        assert!(started.elapsed() < Duration::from_millis(100));
    }
}
