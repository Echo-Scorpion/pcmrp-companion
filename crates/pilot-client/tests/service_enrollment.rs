//! Validate a detached desktop enrollment without connecting to any address.

use pcmrp_pilot_client::Enrollment;
use serde_json::json;
use uuid::Uuid;

fn accepted(host: &str, pin: &str) -> bool {
    let record = json!({
        "version": 2,
        "contract": "companion-v1",
        "instanceId": Uuid::new_v4(),
        "host": host,
        "port": 18450,
        "certificateSha256": pin,
    });
    Enrollment::parse_service(&serde_json::to_vec(&record).unwrap()).is_ok()
}

#[test]
fn service_enrollment_requires_a_canonical_private_ipv4_address() {
    let pin = "AB".repeat(32);
    for host in ["10.5.0.9", "172.16.0.1", "172.31.255.254", "192.168.2.8"] {
        assert!(accepted(host, &pin), "{host}");
    }
    for host in [
        "172.15.255.254",
        "172.32.0.1",
        "203.0.113.15",
        "company.example",
        "https://192.168.2.8",
        "192.168.002.8",
        "192.168.2.8:18450",
        "192.168.2.8 ",
        "::ffff:192.168.2.8",
    ] {
        assert!(!accepted(host, &pin), "{host}");
    }
}

#[test]
fn service_enrollment_requires_a_complete_uppercase_certificate_fingerprint() {
    let host = "192.168.2.8";
    assert!(accepted(host, &"1A".repeat(32)));
    for pin in [
        String::new(),
        "1A".repeat(31),
        "1A".repeat(33),
        "1a".repeat(32),
        "1G".repeat(32),
    ] {
        assert!(!accepted(host, &pin), "{pin}");
    }
}
