//! Explicit opt-in. Run the approved local MCP stdio package and the native Windows
//! handoff together. The desktop answers only from agent_native_cases.json.
use super::*;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};

struct Peer {
    process: Child,
    interpreter_id: u32,
    responses: Receiver<String>,
    id: u32,
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Peer {
    fn open() -> Self {
        let executable = std::env::var_os("COMPANION_AGENT_TEST_PYTHON")
            .expect("Provide the approved test interpreter with the locked MCP package");
        assert!(Path::new(&executable).is_absolute());
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        // A Windows venv can start a second process. The launcher's PID cannot
        // identify the server. Record the interpreter's PID on our private test
        // pipe before loading the unmodified stdio entrypoint in that process.
        let mut process = Command::new(executable)
            .args(["-B", "-s", "-u", "-X", "utf8", "-c",
                "import os,runpy;print(os.getpid(),flush=True);runpy.run_module('mcp_server.companion',run_name='__main__')"])
            .current_dir(root.join("python"))
            .env_remove("PYTHONPATH")
            .env_remove("PYTHONHOME")
            .env("PCMRP_DATA_PATH", root.join("tmp/no-data"))
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let (sender, responses) = mpsc::sync_channel(2);
        let stdout = process.stdout.take().unwrap();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        let mut peer = Self {
            process,
            interpreter_id: 0,
            responses,
            id: 0,
        };
        peer.interpreter_id = peer
            .responses
            .recv_timeout(Duration::from_secs(30))
            .expect("bounded interpreter startup")
            .parse()
            .expect("interpreter PID");
        assert_ne!(peer.interpreter_id, 0);
        peer.send(
            "initialize",
            json!({"protocolVersion":"2025-06-18","capabilities":{},
          "clientInfo":{"name":"synthetic-desktop","version":"1"}}),
        );
        assert_eq!(peer.receive()["serverInfo"]["name"], "companion-read-only");
        peer.write(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        peer
    }

    fn write(&mut self, message: Value) {
        let stdin = self.process.stdin.as_mut().unwrap();
        writeln!(stdin, "{message}").unwrap();
        stdin.flush().unwrap();
    }

    fn send(&mut self, method: &str, params: Value) {
        self.id += 1;
        self.write(json!({"jsonrpc":"2.0","method":method,"params":params,"id":self.id}));
    }

    fn receive(&self) -> Value {
        let line = self
            .responses
            .recv_timeout(Duration::from_secs(30))
            .expect("bounded MCP response");
        let response: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(response["id"], self.id);
        assert!(response.get("error").is_none());
        response["result"].clone()
    }

    fn begin(&mut self, query: &Value) {
        let mut args = query.clone();
        let name = args.as_object_mut().unwrap().remove("tool").unwrap();
        self.send("tools/call", json!({"name":name,"arguments":args}));
    }

    fn status(&mut self) -> Value {
        self.begin(&json!({"tool":"connection_info"}));
        self.receive()["structuredContent"].clone()
    }

    fn denied(&self) {
        let result = self.receive();
        assert_eq!(result["isError"], true);
        assert!(result["structuredContent"].is_null());
    }
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires COMPANION_AGENT_TEST_PYTHON and the approved local MCP interpreter"]
async fn real_stdio_process_receives_only_the_eight_scoped_reads_and_stops_on_revocation() {
    let mut peer = Peer::open();
    let cases = examples();
    let desktop = AgentHandoff::default();
    peer.send("tools/list", json!({}));
    let catalog = peer.receive();
    let tools = catalog["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 9);
    assert!(tools
        .iter()
        .all(|tool| tool["annotations"]["readOnlyHint"] == true));
    for case in &cases {
        peer.begin(&case["query"]);
        peer.denied();
    }
    for batch in cases.chunks(4) {
        let info = peer.status();
        let locator = info["locator"].as_str().unwrap();
        assert_eq!(process_id(locator).unwrap(), peer.interpreter_id);
        let id = Uuid::new_v4();
        let scopes = Value::Array(
            batch
                .iter()
                .map(|case| case["query"]["tool"].clone())
                .collect(),
        );
        desktop
            .call(open_request(id, locator, &scopes))
            .await
            .unwrap();
        assert_eq!(peer.status(), json!({"connected":true,"scopes":scopes}));
        for case in &cases {
            let query = &case["query"];
            peer.begin(query);
            if !batch.contains(case) {
                peer.denied();
                continue;
            }
            let incoming = desktop.call(next(id)).await.unwrap();
            assert_eq!(incoming["query"], *query);
            desktop
                .call(reply(id, &incoming["request_id"], &case["answer"], None))
                .await
                .unwrap();
            let result = peer.receive();
            assert_ne!(result["isError"], true);
            assert_eq!(result["structuredContent"], case["answer"]);
            let text: Value =
                serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(text, case["answer"]);
        }
        peer.begin(&json!({"tool":"save_procedure","title":"not permitted"}));
        peer.denied();
        let case = &batch[0];
        peer.begin(&case["query"]);
        let pending = desktop.call(next(id)).await.unwrap();
        assert_eq!(pending["query"], case["query"]);
        desktop
            .call(json!({"action":"close","connection_id":id}))
            .await
            .unwrap();
        assert!(desktop
            .call(reply(id, &pending["request_id"], &case["answer"], None))
            .await
            .is_err());
        peer.denied();
        let after = peer.status();
        assert_eq!(after["connected"], false);
        assert_ne!(after["locator"], locator);
        for prior in batch {
            peer.begin(&prior["query"]);
            peer.denied();
        }
    }
}
