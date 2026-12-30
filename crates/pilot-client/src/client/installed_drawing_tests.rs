//! Explicit real-service acceptance; no credentials or operational paths in source.
use super::*;
use crate::{test_server, DrawingSelection, DrawingStore};
use serde::Deserialize;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

fn wait_for_cleanup(client: &Client) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while client.short.load(Ordering::Acquire) != 0
        || client.policy_read.load(Ordering::Acquire) != 0
    {
        assert!(
            Instant::now() < deadline,
            "native request capacity did not release"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn body_consumer_failure_interrupts_real_native_read_and_releases_capacity() {
    let body = serde_json::to_vec(&serde_json::json!({"data":"x".repeat(32768)})).unwrap();
    let length = body.len();
    let (port, server) = test_server::serve(1, move |mut socket, _| {
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
        socket.write_all(&body).unwrap();
    });
    let enrollment = Enrollment::parse_service(br#"{"version":2,"instanceId":"11111111-1111-4111-8111-111111111111","host":"192.168.1.8","port":18449,"certificateSha256":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","contract":"companion-v1"}"#).unwrap();
    let observed = Arc::new(AtomicUsize::new(0));
    let count = observed.clone();
    let mut endpoint = windows::Endpoint::service_loopback(port);
    endpoint.observe_body_for_test(Arc::new(move |status, bytes| {
        assert_eq!(status, 200);
        assert!(!bytes.is_empty());
        count.fetch_add(bytes.len(), Ordering::AcqRel);
        Err(io::Error::new(
            io::ErrorKind::Interrupted,
            "acceptance read cancellation",
        ))
    }));
    let client = Client {
        enrollment,
        endpoint,
        short: Arc::new(AtomicUsize::new(0)),
        employee_account: Arc::new(AtomicUsize::new(0)),
        content: Arc::new(AtomicUsize::new(0)),
        policy_read: Arc::new(AtomicUsize::new(0)),
        classification: Arc::new(AtomicUsize::new(0)),
        streaming: Arc::new(AtomicUsize::new(0)),
        registry: Mutex::new(Registry::default()),
    };
    let request = Request {
        method: "GET".into(),
        path: "/policy".into(),
        contract: "companion-v1".into(),
        body: String::new(),
        command_id: String::new(),
        cursor: String::new(),
        content_type: String::new(),
    };
    assert_eq!(
        client.http(request).err(),
        Some("Pilot service request failed; no automatic retry")
    );
    wait_for_cleanup(&client);
    server.join().unwrap();
    assert!(observed.load(Ordering::Acquire) > 0 && observed.load(Ordering::Acquire) < length);
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InstalledConfig {
    enrollment_json: String,
    baseline: DrawingSelection,
    candidate: DrawingSelection,
    evidence_root: PathBuf,
}

fn selection_key(selected: &DrawingSelection) -> String {
    format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(selected).unwrap())
    )
}

fn sha(path: &Path) -> String {
    format!("{:x}", Sha256::digest(fs::read(path).unwrap()))
}

#[test]
#[ignore = "requires reviewed PCMRP_INSTALLED_DRAWING_READ_CONFIG and current enrolled Windows credentials"]
fn installed_authenticated_drawing_read_cancellation_preserves_verified_copy() {
    let config_path = std::env::var_os("PCMRP_INSTALLED_DRAWING_READ_CONFIG")
        .expect("reviewed private acceptance configuration");
    assert!(fs::metadata(&config_path).unwrap().len() <= 16384);
    let config: InstalledConfig = serde_json::from_slice(&fs::read(config_path).unwrap()).unwrap();
    assert!(config.enrollment_json.len() <= 4096);
    assert_eq!(config.baseline.context, config.candidate.context);
    assert_eq!(config.baseline.resource_id, config.candidate.resource_id);
    assert_eq!(
        config.baseline.generation_id,
        config.candidate.generation_id
    );
    assert_ne!(
        selection_key(&config.baseline),
        selection_key(&config.candidate)
    );
    assert!(config.baseline.byte_length > 0 && config.baseline.byte_length <= 1048576);
    assert!(config.candidate.byte_length > 8192 && config.candidate.byte_length <= 1048576);
    assert!(config.evidence_root.is_absolute());
    assert!(config
        .evidence_root
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("installed-drawing-read-"));
    // Create only a new isolated evidence root. Never clean up a failed attempt
    // or touch this user's ordinary verified-copy cache or source documents.
    fs::create_dir(&config.evidence_root).unwrap();
    let mut client = Client::new_service(config.enrollment_json.as_bytes()).unwrap();
    let store = DrawingStore::new(&config.evidence_root, client.instance_id()).unwrap();
    store.retain(&client, &config.baseline).unwrap();
    assert!(store.available(&config.baseline).unwrap());
    let directory = config
        .evidence_root
        .join("service/drawings")
        .join(client.instance_id().to_string());
    let original = directory.join(selection_key(&config.baseline));
    let pdf_before = sha(&original.join("drawing.pdf"));
    let manifest_before = sha(&original.join("manifest.json"));
    assert_eq!(pdf_before, config.baseline.sha256);
    let calls = Arc::new(AtomicUsize::new(0));
    let bytes_read = Arc::new(AtomicUsize::new(0));
    let call_observer = calls.clone();
    let byte_observer = bytes_read.clone();
    client
        .endpoint
        .observe_body_for_test(Arc::new(move |status, bytes| {
            // Unauthorized IIS pages cannot masquerade as a successful interruption.
            assert_eq!(status, 200, "real enrolled request was not authorized");
            assert!(!bytes.is_empty());
            call_observer.fetch_add(1, Ordering::AcqRel);
            byte_observer.fetch_add(bytes.len(), Ordering::AcqRel);
            Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "acceptance read cancellation",
            ))
        }));
    assert_eq!(
        store.retain(&client, &config.candidate),
        Err("Pilot service request failed; no automatic retry")
    );
    wait_for_cleanup(&client);
    assert_eq!(calls.load(Ordering::Acquire), 1);
    let count = bytes_read.load(Ordering::Acquire);
    assert!(count > 0 && count < config.candidate.byte_length as usize);
    assert!(!store.available(&config.candidate).unwrap());
    assert!(store.available(&config.baseline).unwrap());
    // The still-failing body consumer proves reuse needs no successful fetch.
    store.retain(&client, &config.baseline).unwrap();
    assert_eq!(calls.load(Ordering::Acquire), 1);
    assert_eq!(sha(&original.join("drawing.pdf")), pdf_before);
    assert_eq!(sha(&original.join("manifest.json")), manifest_before);
    let pending: Vec<_> = fs::read_dir(&directory)
        .unwrap()
        .map(Result::unwrap)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with("pending-"))
        .collect();
    assert_eq!(pending.len(), 1);
    assert_eq!(
        fs::metadata(pending[0].path().join("drawing.pdf"))
            .unwrap()
            .len(),
        0
    );
    assert!(!pending[0].path().join("manifest.json").exists());
    let receipt = serde_json::json!({"schema":"companion-installed-read-cancellation-1",
        "authenticatedStatus":200,"wireBodyBytesBeforeCancellation":count,"bodyObserverCalls":1,
        "candidatePartialBytes":0,"candidateManifestAbsent":true,"candidateUnavailable":true,
        "verifiedOriginalSha256":pdf_before,"verifiedManifestSha256":manifest_before,
        "verifiedOriginalReusableOffline":true,"nativeCapacityReleased":true,
        "instanceId":client.instance_id(),"resourceId":config.candidate.resource_id,
        "generationId":config.candidate.generation_id,"certificateChecksUnchanged":true,
        "scope":"Real installed TLS/Windows-authenticated read; test-only fallible body consumer cancels after a nonempty successful response prefix. No server fault or desktop UI interruption is claimed."});
    let file = File::options()
        .create_new(true)
        .write(true)
        .open(config.evidence_root.join("result.json"))
        .unwrap();
    serde_json::to_writer_pretty(file, &receipt).unwrap();
    println!("{}", receipt);
}
