use base64::{engine::general_purpose::STANDARD, Engine};
use pcmrp_pilot_client::{Client, Enrollment, Reply, Request};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    schema: String,
    synthetic: bool,
    enrollment: Value,
    expected_actor_sid: String,
    expected_revision: String,
    expected_days: u64,
    next_days: u64,
    run_id: Uuid,
}

impl Manifest {
    fn validate(&self) -> Result<()> {
        let revision = self
            .expected_revision
            .parse::<i64>()
            .map_err(|_| "Invalid revision")?;
        if self.schema != "pilot-observed-load-1"
            || !self.synthetic
            || self.run_id.is_nil()
            || revision < 1
            || revision.to_string() != self.expected_revision
            || self.expected_days > 3650
            || self.next_days > 3650
            || self.expected_days == self.next_days
            || !valid_account_sid(&self.expected_actor_sid)
        {
            return Err("Unexpected synthetic workload manifest".into());
        }
        Enrollment::parse(
            &serde_json::to_vec(&self.enrollment).map_err(|_| "Invalid enrollment")?,
        )?;
        Ok(())
    }

    fn context(&self) -> Value {
        json!({"instance_id": self.enrollment["instanceId"], "actor_sid": self.expected_actor_sid})
    }
}

fn valid_account_sid(sid: &str) -> bool {
    let Some(suffix) = sid.strip_prefix("S-1-5-21-") else {
        return false;
    };
    let values: Vec<_> = suffix.split('-').collect();
    values.len() == 4
        && values.iter().all(|value| {
            value
                .parse::<u32>()
                .is_ok_and(|number| number.to_string() == *value)
        })
}

fn read_json(path: &Path) -> Result<Value> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "Missing proof input")?
        .take(8193)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read proof input")?;
    if bytes.len() > 8192 {
        return Err("Proof input exceeds limit".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid proof JSON".into())
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| "Cannot create fresh proof evidence")?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Cannot retain proof evidence".into())
}

fn evidence(root: &Path, name: &str, value: &Value) -> Result<()> {
    write_new(
        &root.join(name),
        &serde_json::to_vec_pretty(value).map_err(|_| "Cannot encode evidence")?,
    )
}

fn utc_ms() -> Result<u128> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Invalid workstation clock")?
        .as_millis())
}

fn reads_within_limit(policy: Duration, report: Duration) -> bool {
    policy <= Duration::from_secs(2) && report <= Duration::from_secs(2)
}

fn get(path: &str) -> Request {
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

fn post(path: &str, body: Value, command_id: Uuid) -> Request {
    Request {
        method: "POST".into(),
        command_id: command_id.to_string(),
        content_type: "application/json".into(),
        body: body.to_string(),
        ..get(path)
    }
}

trait Transport {
    fn call(&self, request: Request) -> Result<Reply>;
}

impl Transport for Client {
    fn call(&self, request: Request) -> Result<Reply> {
        self.http(request).map_err(str::to_owned)
    }
}

fn json_call(client: &impl Transport, request: Request, expected_status: u16) -> Result<Value> {
    let reply = client.call(request)?;
    if reply.status != expected_status {
        return Err(format!("Unexpected HTTP status {}", reply.status));
    }
    let bytes = STANDARD
        .decode(reply.body_base64)
        .map_err(|_| "Invalid native reply")?;
    serde_json::from_slice(&bytes).map_err(|_| "Invalid service JSON".into())
}

fn check_context(value: &Value, manifest: &Manifest) -> Result<()> {
    if value["contract"] != "pilot-v2" || value["context"] != manifest.context() {
        return Err("Service context differs from the approved synthetic instance/person".into());
    }
    Ok(())
}

fn policy(
    client: &impl Transport,
    manifest: &Manifest,
    revision: &str,
    days: u64,
) -> Result<Value> {
    let value = json_call(client, get("/policy"), 200)?;
    check_context(&value, manifest)?;
    if value["instance_label"] != "Isolated policy trial"
        || value["policy"]["classification"] != "PILOT_FAB"
        || value["policy"]["revision"] != revision
        || value["policy"]["days"] != days
    {
        return Err("Canonical policy differs from the expected revision/value".into());
    }
    Ok(value)
}

fn report(client: &impl Transport, manifest: &Manifest, id: Uuid) -> Result<Value> {
    let value = json_call(client, get(&format!("/reports/{id}")), 200)?;
    check_context(&value, manifest)?;
    if value["report"]["report_id"] != id.to_string()
        || value["report"]["policy_revision"] != manifest.expected_revision
    {
        return Err("Report identity or captured policy changed".into());
    }
    Ok(value)
}

fn prepare(client: &impl Transport, manifest: &Manifest, root: &Path) -> Result<Uuid> {
    let command = Uuid::new_v4();
    let body =
        json!({"policy_revision":manifest.expected_revision,"expected_context":manifest.context()});
    evidence(
        root,
        "prepare-intent.json",
        &json!({"commandId":command,"body":body}),
    )?;
    let value = json_call(client, post("/reports", body, command), 202)?;
    check_context(&value, manifest)?;
    evidence(root, "prepared.json", &value)?;
    let id = value["report"]["report_id"]
        .as_str()
        .ok_or("Missing Report identity")?;
    let parsed = Uuid::parse_str(id).map_err(|_| "Invalid Report identity")?;
    if parsed.to_string() != id || value["report"]["policy_revision"] != manifest.expected_revision
    {
        return Err("Unexpected prepared Report".into());
    }
    Ok(parsed)
}

fn wait_running(client: &impl Transport, manifest: &Manifest, id: Uuid) -> Result<Value> {
    let start = Instant::now();
    loop {
        let value = report(client, manifest, id)?;
        match value["report"]["state"].as_str() {
            Some("running") => return Ok(value),
            Some("queued") if start.elapsed() < Duration::from_secs(10) => {
                thread::sleep(Duration::from_millis(20))
            }
            _ => {
                return Err("No active Report overlap observed; no policy change attempted".into())
            }
        }
    }
}

fn run(client: &impl Transport, manifest: &Manifest, root: &Path) -> Result<Value> {
    let initial = policy(
        client,
        manifest,
        &manifest.expected_revision,
        manifest.expected_days,
    )?;
    evidence(root, "initial-policy.json", &initial)?;
    let old_cursor = initial["policy"]["cursor"]
        .as_str()
        .ok_or("Missing cursor")?
        .parse::<i64>()
        .map_err(|_| "Invalid cursor")?;
    let cursor = old_cursor.checked_add(1).ok_or("Cursor limit")?.to_string();
    let revision = manifest
        .expected_revision
        .parse::<i64>()
        .map_err(|_| "Invalid revision")?
        .checked_add(1)
        .ok_or("Revision limit")?
        .to_string();
    let id = prepare(client, manifest, root)?;
    let command_id = Uuid::new_v4();
    let body = json!({"expected_revision":manifest.expected_revision,"days":manifest.next_days,"expected_context":manifest.context()});
    // Intent is durably retained before the only new policy command.
    evidence(
        root,
        "policy-intent.json",
        &json!({"commandId":command_id,"body":body}),
    )?;
    let running = wait_running(client, manifest, id)?;
    evidence(root, "running-before.json", &running)?;
    let request = post("/policy", body, command_id);
    let started = Instant::now();
    let started_utc = utc_ms()?;
    // Read-only UI observation uses this lower bound on request/commit time.
    // Publication overhead is included, never subtracted from the UI bound.
    evidence(
        root,
        "write-start.json",
        &json!({"runId":manifest.run_id,"unixMs":started_utc,"reportId":id,
        "expectedRevision":revision,"expectedDays":manifest.next_days}),
    )?;
    let first_reply = client.call(request.clone())?;
    if first_reply.status != 200 {
        return Err(format!(
            "Policy command returned HTTP {}; original intent retained",
            first_reply.status
        ));
    }
    // Deliberate caller-side response discard. No wire-loss or Tauri journal claim.
    let response_hash = format!("{:x}", Sha256::digest(first_reply.body_base64.as_bytes()));
    drop(first_reply);
    let canonical = policy(client, manifest, &revision, manifest.next_days)?;
    let canonical_elapsed = started.elapsed();
    let canonical_ms = canonical_elapsed.as_millis();
    if canonical["policy"]["cursor"] != cursor {
        return Err("Policy advanced by an unexpected event count".into());
    }
    let during = report(client, manifest, id)?;
    let read_elapsed = started.elapsed();
    let read_ms = read_elapsed.as_millis();
    evidence(
        root,
        "concurrent-reads.json",
        &json!({"policy":canonical,"report":during,
        "policyReadMs":canonical_ms,"reportReadMs":read_ms,"reportStillRunning":during["report"]["state"]=="running"}),
    )?;
    // This exact replay is the explicit action under test, never an automatic
    // retry after an unclassified request error or a replacement command.
    let replay = client.call(request)?;
    let replay_equal = replay.status == 200
        && response_hash == format!("{:x}", Sha256::digest(replay.body_base64.as_bytes()));
    if !replay_equal {
        return Err("Original command replay differed".into());
    }
    let replay_value: Value = serde_json::from_slice(
        &STANDARD
            .decode(&replay.body_base64)
            .map_err(|_| "Invalid replay bytes")?,
    )
    .map_err(|_| "Invalid replay JSON")?;
    check_context(&replay_value, manifest)?;
    if replay_value["status"] != "applied" || replay_value["policy"] != canonical["policy"] {
        return Err("Replay did not retain the applied policy outcome".into());
    }
    let after_replay = policy(client, manifest, &revision, manifest.next_days)?;
    if after_replay["policy"]["cursor"] != cursor {
        return Err("Replay advanced the event cursor".into());
    }
    evidence(
        root,
        "replay.json",
        &json!({"originalCommandId":command_id,"exactReplyMatched":true,"policy":after_replay}),
    )?;
    let completion_start = Instant::now();
    loop {
        let value = report(client, manifest, id)?;
        match value["report"]["state"].as_str() {
            Some("completed") => {
                evidence(root, "completed.json", &value)?;
                break;
            }
            Some("queued" | "running") if completion_start.elapsed() < Duration::from_secs(25) => {
                thread::sleep(Duration::from_millis(100))
            }
            _ => {
                return Err("Report did not complete normally; retain its recorded identity".into())
            }
        }
    }
    let pdf = client.call(get(&format!("/reports/{id}/artifact")))?;
    if pdf.status != 200 {
        return Err("Report download failed".into());
    }
    let bytes = STANDARD
        .decode(pdf.body_base64)
        .map_err(|_| "Invalid PDF reply")?;
    write_new(&root.join("report.pdf"), &bytes)?;
    Ok(
        json!({"runId":manifest.run_id,"reportId":id,"capturedPolicyRevision":manifest.expected_revision,
        "newPolicyRevision":revision,"newPolicyDays":manifest.next_days,"policyReadMs":canonical_ms,"reportReadMs":read_ms,
        "reportStillRunningDuringReads":during["report"]["state"]=="running","exactReplyReplay":true,
        "nativeReadsWithinTwoSeconds":reads_within_limit(canonical_elapsed, read_elapsed),
        "pdfSha256":format!("{:x}",Sha256::digest(&bytes)),"pdfBytes":bytes.len(),
        "limitation":"Short native workload only; read-only observation of both real Tauri windows supplies separate visibility evidence. Replay deliberately discards a received response, not a network fault."}),
    )
}

pub(super) fn main() -> Result<()> {
    let args: Vec<_> = std::env::args_os().collect();
    if args.len() != 3 {
        return Err("Expected manifest and fresh output directory".into());
    }
    let check_only = args[1] == "--check";
    let manifest: Manifest =
        serde_json::from_value(read_json(Path::new(&args[if check_only { 2 } else { 1 }]))?)
            .map_err(|_| "Invalid workload manifest")?;
    manifest.validate()?;
    if check_only {
        println!("Manifest verified; zero network calls, file writes or trust changes.");
        return Ok(());
    }
    let root = Path::new(&args[2]);
    fs::create_dir(root).map_err(|_| "Output directory must be new")?;
    let result = (|| {
        let client = Client::new(
            &serde_json::to_vec(&manifest.enrollment).map_err(|_| "Invalid enrollment")?,
        )?;
        evidence(
            root,
            "waiting.json",
            &json!({"runId":manifest.run_id,"networkCalls":0,"waitSeconds":600}),
        )?;
        let wait = Instant::now();
        while !root.join("go.json").exists() {
            if wait.elapsed() > Duration::from_secs(600) {
                return Err("Workload was not armed; no server calls made".into());
            }
            thread::sleep(Duration::from_millis(50));
        }
        if read_json(&root.join("go.json"))? != json!({"runId":manifest.run_id}) {
            return Err("Arming identity changed".into());
        }
        run(&client, &manifest, root)
    })();
    evidence(
        root,
        "result.json",
        &match &result {
            Ok(value) => json!({"completed":true,"result":value}),
            Err(error) => json!({"completed":false,"error":error}),
        },
    )?;
    result.map(|_| ())
}

#[cfg(test)]
#[path = "support/tests.rs"]
mod tests;
