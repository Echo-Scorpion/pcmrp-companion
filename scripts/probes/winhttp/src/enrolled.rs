//! Finite fixture verification, not a production SSE parser or credential store.
use super::{request, Target, ECHO};
use serde_json::{json, Value};
use std::io::{self, Read};
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Proof {
    Identity,
    PythonBridge,
}

impl Proof {
    fn port(self) -> u16 {
        match self {
            Self::Identity => 18443,
            Self::PythonBridge => 18445,
        }
    }
    fn folder(self) -> &'static str {
        match self {
            Self::Identity => "IdentityProof",
            Self::PythonBridge => "PythonBridgeProof",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Identity => "Identity",
            Self::PythonBridge => "PythonBridge",
        }
    }
}

fn enrollment(value: &Value, proof: Proof) -> io::Result<(Target, String)> {
    if (proof == Proof::PythonBridge || !value["proof"].is_null()) && value["proof"] != proof.name()
    {
        return Err(invalid("enrollment belongs to a different proof"));
    }
    let endpoint = value["endpoint"]
        .as_str()
        .ok_or_else(|| invalid("missing enrollment endpoint"))?;
    let host = endpoint
        .strip_prefix("https://")
        .and_then(|s| s.strip_suffix(&format!(":{}", proof.port())))
        .ok_or_else(|| invalid("expected exact proof HTTPS endpoint"))?;
    let ip: Ipv4Addr = host
        .parse()
        .map_err(|_| invalid("expected enrolled IPv4 address"))?;
    if !ip.is_private() || ip.to_string() != host {
        return Err(invalid("expected private canonical proof address"));
    }
    let sid = value["sid"]
        .as_str()
        .ok_or_else(|| invalid("missing personal SID"))?;
    let segments: Vec<_> = sid.split('-').collect();
    if segments.len() != 8
        || segments[..4] != ["S", "1", "5", "21"]
        || segments[4..].iter().any(|s| s.parse::<u32>().is_err())
    {
        return Err(invalid("expected enrolled personal Windows SID"));
    }
    let hash = value["sha256"]
        .as_str()
        .ok_or_else(|| invalid("missing certificate fingerprint"))?;
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid("invalid certificate fingerprint"));
    }
    let mut certificate_sha256 = [0u8; 32];
    for (index, byte) in certificate_sha256.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hash[index * 2..index * 2 + 2], 16)
            .map_err(|_| invalid("invalid fingerprint"))?;
    }
    Ok((
        Target {
            host: host.into(),
            port: proof.port(),
            certificate_sha256: Some(certificate_sha256),
            windows_sign_in: false,
        },
        sid.into(),
    ))
}

#[derive(Default)]
struct Frames {
    pending: Vec<u8>,
    times: Vec<Instant>,
}

impl Frames {
    fn feed(&mut self, bytes: &[u8], at: Instant) -> io::Result<bool> {
        self.pending.extend_from_slice(bytes);
        let before = self.times.len();
        while let Some(end) = self.pending.windows(2).position(|pair| pair == b"\n\n") {
            let index = self.times.len() + 1;
            let expected = format!("id: {index}\nevent: fixture\ndata: {{\"synthetic\":true}}\n\n");
            if index > 3 || self.pending[..end + 2] != *expected.as_bytes() {
                return Err(invalid(
                    "unexpected, duplicate or out-of-order fixture frame",
                ));
            }
            self.pending.drain(..end + 2);
            self.times.push(at);
        }
        Ok(before == 0 && !self.times.is_empty())
    }
    fn finish(&self) -> io::Result<()> {
        if !self.pending.is_empty() || self.times.len() != 3 {
            return Err(invalid("incomplete fixture response"));
        }
        if self
            .times
            .windows(2)
            .any(|times| times[1].duration_since(times[0]) < Duration::from_millis(100))
        {
            return Err(invalid(
                "incremental timing inconclusive: frames were not observed at distinct intervals",
            ));
        }
        Ok(())
    }
}

fn body(target: &Target, path: &str) -> io::Result<Vec<u8>> {
    let mut result = Vec::new();
    request(target, path, 200, Some("application/json"), |bytes, _at| {
        result.extend_from_slice(bytes);
        Ok(())
    })?;
    Ok(result)
}

pub(super) fn run(proof: Proof) -> io::Result<()> {
    let root = PathBuf::from(
        std::env::var_os("USERPROFILE").ok_or_else(|| invalid("user profile unavailable"))?,
    )
    .join(".pcmrp-companion")
    .join(proof.folder());
    let mut bytes = Vec::new();
    std::fs::File::open(root.join("enrollment.json"))?
        .take(8193)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 8192 {
        return Err(invalid("enrollment exceeds size bound"));
    }
    let value: Value =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))?;
    let (mut target, sid) = enrollment(&value, proof)?;
    request(&target, "/whoami", 401, None, |_bytes, _at| Ok(()))?;
    target.windows_sign_in = true;
    let who: Value = serde_json::from_slice(&body(&target, "/whoami")?)?;
    if who["authenticated"] != true || who["synthetic"] != true || who["sid"] != sid {
        return Err(invalid("authenticated identity differs from enrollment"));
    }
    if body(&target, "/echo")? != ECHO {
        return Err(invalid("warm authenticated echo differs"));
    }
    let started = Instant::now();
    let (first_tx, first_rx) = mpsc::channel();
    let streaming_target = target.clone();
    let worker = std::thread::spawn(move || -> io::Result<Frames> {
        let mut frames = Frames::default();
        request(
            &streaming_target,
            "/events",
            200,
            Some("text/event-stream"),
            |bytes, at| {
                if frames.feed(bytes, at)? {
                    let _ = first_tx.send(());
                }
                Ok(())
            },
        )?;
        frames.finish()?;
        Ok(frames)
    });
    let ordinary_result = match first_rx.recv_timeout(Duration::from_secs(8)) {
        Ok(()) => body(&target, "/echo"),
        Err(_) => Err(invalid(
            "no first event observed before the concurrency deadline",
        )),
    };
    let ordinary_finished = Instant::now();
    let frames = worker
        .join()
        .map_err(|_| invalid("stream worker failed"))??;
    if ordinary_result? != ECHO {
        return Err(invalid("concurrent authenticated echo differs"));
    }
    if ordinary_finished >= frames.times[2] {
        return Err(invalid(
            "concurrency timing inconclusive: ordinary response finished after the third event",
        ));
    }
    println!(
        "{}",
        json!({
            "proof": proof.name(),
            "anonymousRejected": true, "personalIdentityMatched": true, "forgedIdentityIgnored": true,
            "incrementalEventsPassed": true, "concurrentEchoPassed": true,
            "frameArrivalMs": frames.times.iter().map(|at| at.duration_since(started).as_millis()).collect::<Vec<_>>(),
            "concurrentEchoFinishedMs": ordinary_finished.duration_since(started).as_millis(),
            "limitation": if proof == Proof::PythonBridge {
                "Finite authenticated bridge proof only; no durable replay, second identity, service recovery or Tauri integration."
            } else {
                "Finite authenticated native proof only; no durable replay, second identity, Python forwarding or Tauri integration."
            }
        })
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(index: u8) -> Vec<u8> {
        format!("id: {index}\nevent: fixture\ndata: {{\"synthetic\":true}}\n\n").into_bytes()
    }
    #[test]
    fn fragmented_frames_keep_read_completion_times() {
        let start = Instant::now();
        let mut frames = Frames::default();
        for index in 1..=3 {
            let raw = frame(index);
            let at = start + Duration::from_millis(index as u64 * 250);
            frames.feed(&raw[..3], at).unwrap();
            frames.feed(&raw[3..], at).unwrap();
        }
        frames.finish().unwrap();
        assert_eq!(frames.times[0], start + Duration::from_millis(250));
    }
    #[test]
    fn coalesced_frames_do_not_gain_fake_timing_from_parsing() {
        let mut frames = Frames::default();
        let all: Vec<_> = (1..=3).flat_map(frame).collect();
        frames.feed(&all, Instant::now()).unwrap();
        assert!(frames.finish().is_err());
    }
    #[test]
    fn duplicate_missing_extra_and_truncated_frames_fail() {
        let mut frames = Frames::default();
        frames.feed(&frame(1), Instant::now()).unwrap();
        assert!(frames.finish().is_err());
        assert!(frames.feed(&frame(1), Instant::now()).is_err());
        let mut extra = Frames::default();
        assert!(extra
            .feed(&(1..=4).flat_map(frame).collect::<Vec<_>>(), Instant::now())
            .is_err());
        let mut truncated = Frames::default();
        truncated.feed(b"id: 1\n", Instant::now()).unwrap();
        assert!(truncated.finish().is_err());
    }
    #[test]
    fn enrollment_rejects_credential_routing_changes() {
        let mut value = json!({"endpoint":"https://192.168.1.2:18443","sid":"S-1-5-21-1-2-3-1001","sha256":"A".repeat(64)});
        assert!(enrollment(&value, Proof::Identity).is_ok());
        for endpoint in [
            "http://192.168.1.2:18443",
            "https://user@192.168.1.2:18443",
            "https://192.168.1.2:443",
            "https://127.0.0.1:18443",
            "https://192.168.1.2:18443/path",
            "https://192.168.1.2:18443?x=1",
        ] {
            value["endpoint"] = endpoint.into();
            assert!(enrollment(&value, Proof::Identity).is_err());
        }
    }
    #[test]
    fn bridge_enrollment_cannot_select_the_old_proof_or_another_port() {
        let mut value = json!({"proof":"PythonBridge", "endpoint":"https://192.168.1.2:18445","sid":"S-1-5-21-1-2-3-1001","sha256":"A".repeat(64)});
        assert!(enrollment(&value, Proof::PythonBridge).is_ok());
        assert!(enrollment(&value, Proof::Identity).is_err());
        for endpoint in [
            "https://192.168.1.2:18443",
            "https://192.168.1.2:18444",
            "https://192.168.1.2:18445/",
        ] {
            value["endpoint"] = endpoint.into();
            assert!(enrollment(&value, Proof::PythonBridge).is_err());
        }
        value["endpoint"] = "https://192.168.1.2:18445".into();
        value["proof"] = Value::Null;
        assert!(enrollment(&value, Proof::PythonBridge).is_err());
        assert_ne!(Proof::Identity.folder(), Proof::PythonBridge.folder());
    }
}
