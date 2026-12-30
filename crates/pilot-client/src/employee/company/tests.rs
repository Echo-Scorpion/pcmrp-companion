use super::*;
use std::{
    io::{Cursor, Write},
    net::TcpStream,
};
const STATE: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PKCE: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const PORT: u16 = 52991;

fn link(port: u16) -> String {
    format!("https://id.example.test/path/login?response_type=code&response_mode=form_post&scope=openid&state={STATE}&nonce={PKCE}&client_id=desktop&prompt=select_account&code_challenge={PKCE}&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}%2Fcompanion%2Fcallback")
}

#[test]
fn authorize_only_enrolled_https_form_post_with_matching_native_proof() {
    let good = link(PORT);
    assert_eq!(
        authorization_url(&good, PORT, STATE, PKCE)
            .unwrap()
            .as_str(),
        good
    );
    for bad in [
        link(PORT + 1),
        good.replacen("https:", "http:", 1),
        good.replace("id.example.test", "127.0.0.1"),
        good.replace("id.example.test", "user@id.example.test"),
        good.replace("example.test", "example.test:8080"),
        good.replace(STATE, PKCE),
        good.replace(PKCE, STATE),
        good.replace("form_post", "query"),
        good.replace("S256", "plain"),
        good.replace("scope=openid", "scope=openid+email"),
        good.replace("nonce=", "other="),
        good.replace("response_type=code", "response_type=token"),
        format!("{good}&client_id=2"),
        format!("{good}#extra"),
        format!("{good}&client_secret=redacted"),
        format!("{good}\""),
    ] {
        assert!(authorization_url(&bad, PORT, STATE, PKCE).is_err());
    }
}

fn callback(body: &str) -> String {
    format!("POST /companion/callback HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{body}",body.len())
}

fn read(data: &str) -> Option<Received> {
    read_form(&mut Cursor::new(data.as_bytes()), PORT, STATE)
}
#[test]
fn strict_local_callback_no_query_duplicate_state_or_provider_diagnostics() {
    let body = format!("state={STATE}&code=abc%2B123%3D&session_state=ok");
    let good = callback(&body);
    assert!(matches!(read(&good),Some(Received::Code(c)) if c=="abc+123="));
    assert!(matches!(
        read(&callback(&format!(
            "state={STATE}&error=denied&error_description=no"
        ))),
        Some(Received::Denied)
    ));
    for invalid in [
        good.replace(STATE, PKCE),
        good.replace("POST", "GET"),
        good.replace("callback ", "callback?code=x "),
        good.replace("127.0.0.1", "localhost"),
        good.replace(&PORT.to_string(), "9090"),
        good.replace("Host:", "Host: bad\r\nHost:"),
        good.replace("Length:", "Length: 0\r\nContent-Length:"),
        good.replace("Host:", "Transfer-Encoding: chunked\r\nHost:"),
        good.replace("application/x-www-form-urlencoded", "text/plain"),
        good[..good.len() - 1].into(),
        callback(&format!("{body}&code=two")),
        callback(&format!("{body}&state={STATE}")),
        callback(&format!("{body}&error=no")),
        callback(&format!("state={STATE}&code=%0a")),
        callback(&format!("state={STATE}&code={}", "Q".repeat(4097))),
        callback(&format!("state={STATE}&code=%zz")),
        callback("code=lost"),
        callback(&format!("state={STATE}&code=")),
        format!(
            "POST /companion/callback HTTP/1.1\r\nX: {}",
            "A".repeat(16385)
        ),
    ] {
        assert!(read(&invalid).is_none());
    }
}
#[test]
fn accepts_one_matching_post_ignores_wrong_state_and_can_cancel() {
    let _guard = BROWSER.lock().unwrap();
    let attempt = Attempt::begin(Uuid::new_v4()).unwrap();
    let (listener, port) = listener().unwrap();
    let server = std::thread::spawn(move || {
        wait_for_callback(
            listener,
            port,
            STATE,
            &attempt,
            Instant::now() + Duration::from_secs(5),
        )
    });
    for state in [PKCE, STATE] {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        s.write_all(
            callback(&format!("state={state}&code=back"))
                .replace(&PORT.to_string(), &port.to_string())
                .as_bytes(),
        )
        .unwrap();
        let mut reply = String::new();
        s.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with(if state == STATE {
            "HTTP/1.1 200"
        } else {
            "HTTP/1.1 400"
        }));
        assert!(reply.contains("Cache-Control: no-store"));
        assert!(!reply.contains(STATE));
        assert!(!reply.contains("code=back"));
    }
    assert_eq!(server.join().unwrap().unwrap(), "back");
    let id = Uuid::new_v4();
    let another = Attempt::begin(id).unwrap();
    assert!(!cancel(Uuid::new_v4()));
    assert!(another.active());
    assert!(cancel(id));
    assert!(!another.active());
}

static BROWSER: Mutex<()> = Mutex::new(());

#[test]
fn native_exchange_binds_browser_proof_to_both_bootstrap_calls_and_keeps_tokens_out_of_webview() {
    use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
    let _owner = crate::employee::FIXTURE_OWNER.lock().unwrap();
    let _guard = BROWSER.lock().unwrap();
    let instance = Uuid::new_v4();
    let sid = "S-1-5-21-100-201-310-409";
    let proof = std::sync::Arc::new(Mutex::new(String::new()));
    let (port, server) = crate::test_server::serve(4, move |mut socket, request| {
        let (headers, prefix) = request.split_once("\r\n\r\n").unwrap();
        let len = headers
            .lines()
            .filter_map(|l| l.split_once(':'))
            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .unwrap()
            .1
            .trim()
            .parse::<usize>()
            .unwrap();
        let mut bytes = prefix.as_bytes().to_vec();
        bytes.resize(len, 0);
        socket.read_exact(&mut bytes[prefix.len()..]).unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let header = headers.to_ascii_lowercase();
        assert!(!header.contains("x-pcmrp-command-id"));
        if !request.starts_with("POST /employee/auth/sign-out ") {
            assert!(!header.contains("x-companion-session"));
        }
        let out=match request.split(' ').nth(1).unwrap(){
            "/employee/auth/company-policy"=>{
                assert_eq!(body,json!({}));
                json!({"contract":"companion-v1","provider":"Example Company","mode":"required_mfa","not_for_browser":"discard"})
            }
            "/employee/auth/company-start"=>{
                let challenge=body["code_challenge"].as_str().unwrap();
                assert!(valid_token(challenge));
                let url=link(body["redirect_port"].as_u64().unwrap() as u16)
                    .replace(&format!("code_challenge={PKCE}"),&format!("code_challenge={challenge}"))
                    .replace("prompt=select_account","prompt=login&max_age=0&acr_values=employee");
                *proof.lock().unwrap()=challenge.to_owned();
                json!({"contract":"companion-v1","authorization_url":url,"state":STATE,"expires_in":180})
            }
            "/employee/auth/company-finish"=>{
                assert_eq!(body["state"],STATE);
                assert_eq!(body["code"],"example-auth-code");
                let verifier=body["code_verifier"].as_str().unwrap();
                assert!(valid_token(verifier));
                assert_eq!(URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),*proof.lock().unwrap());
                json!({"contract":"companion-v1","status":"signed_in","session_token":"C".repeat(43),"context":{"actor_sid":sid,"instance_id":instance}})
            }
            "/employee/auth/sign-out"=>{
               assert!(header.contains(&format!("x-companion-session: {}","c".repeat(43))));
               json!({"status":"signed_out"})
            }
            _=>panic!("unexpected route"),
        }.to_string();
        write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",out.len()).unwrap();
    });
    let client = Client::employee_fixture(port, instance);
    let policy = client
        .employee_account(json!({"action":"company-policy"}))
        .unwrap();
    assert_eq!(
        policy,
        json!({"mode":"required_mfa","provider":"Example Company"})
    );
    let result = sign_in_using(&client, Uuid::new_v4(), |url| {
        let redirect = url
            .query_pairs()
            .find(|(key, _)| key == "redirect_uri")
            .unwrap()
            .1;
        let port = Url::parse(&redirect).unwrap().port().unwrap();
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.write_all(
            callback(&format!("state={STATE}&code=example-auth-code"))
                .replace(&PORT.to_string(), &port.to_string())
                .as_bytes(),
        )
        .unwrap();
        s.shutdown(std::net::Shutdown::Write).unwrap();
        Ok(())
    })
    .unwrap();
    assert_eq!(
        result,
        json!({"status":"signed_in","context":{"actor_sid":sid,"instance_id":instance}})
    );
    assert!(matches!(
        super::super::saved(instance).unwrap(),
        Some(super::super::Saved::SignedOut)
    ));
    assert_eq!(
        client.employee_account(json!({"action":"status"})).unwrap(),
        json!({"status":"company"})
    );
    for path in [
        "/auth/company-start",
        "/auth/company-policy",
        "/auth/company-finish",
    ] {
        assert!(super::super::route(Some(instance), path)
            .unwrap()
            .token
            .is_none());
    }
    assert!(client
        .employee_account(
            json!({"action":"change-password","current_password":"sample","new_password":"sample"})
        )
        .is_err());
    assert_eq!(
        client
            .employee_account(json!({"action":"sign-out"}))
            .unwrap(),
        json!({"status":"signed_out"})
    );
    assert!(token(instance).unwrap().is_none());
    assert!(
        super::super::route(Some(instance), "/events")
            .unwrap()
            .employee
    );
    let name = super::super::target(instance);
    // SAFETY: this credential belongs only to the new synthetic instance created above.
    let deleted = unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) };
    assert_ne!(deleted, 0);
    server.join().unwrap();
}

#[test]
fn company_identity_does_not_accept_other_structures_or_aliases() {
    for sid in ["S-1-5-21-1-3-4-1001", "S-1-5-21-0-0-1-45"] {
        assert!(company_sid(sid))
    }
    for sid in [
        "",
        "S-1-5-18",
        "S-1-5-21-01-2-3-4",
        "S-1-5-21-1-2-3-4-5",
        "S-1-5-21-0-0-1-4294967296",
        "S-1-5-21-1-2-3-X",
    ] {
        assert!(!company_sid(sid))
    }
}
